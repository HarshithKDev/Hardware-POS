import { describe, it, expect, vi, afterEach } from 'vitest';
import { useState } from 'react';
import { render, screen, fireEvent, cleanup, waitFor, act } from '@testing-library/react';

const state = vi.hoisted(() => ({ rows: [{ customer_name: 'Lakshmi Constructions' }], asked: [] }));
vi.mock('../services/secureRead', () => ({
  readRows: vi.fn(async (table, build) => {
    const q = {};
    ['select', 'not', 'neq', 'eq', 'order'].forEach(m => { q[m] = () => q; });
    q.ilike = (col, v) => { state.asked.push(v); return q; };
    q.limit = async () => ({ data: state.rows, error: null });
    return build(q);
  }),
  isOwnerSession: () => false,
}));
const escpos = vi.hoisted(() => ({ print: vi.fn(async () => ({ success: true })) }));
vi.mock('../services/escpos', () => ({
  getThermalPrinterStatus: () => ({ isConnected: true }), isDirectEscPosSupported: () => true, printDirectEscPos: escpos.print,
}));

import { billToReceipt } from '../services/billReceipt';
import { productSummary } from '../services/productSummary';
import { phoneKey } from '../services/customers';
import { compareWithPreviousDay, previousDay } from '../services/salesAnalytics';
import { PrintPreviewModal } from '../AppModals';
import CheckoutModal from '../components/terminal/CheckoutModal';
import SaleSummary from '../components/terminal/SaleSummary';

afterEach(() => { cleanup(); vi.clearAllMocks(); state.asked = []; });

describe('printing an old bill again', () => {
  const bill = { id: 'abc-1', bill_no: 1040, total_amount: 500, payment_method: 'SPLIT', cash_amount: 200, upi_amount: 300, created_at: '2026-12-20T10:00:00Z', customer_name: 'Ramesh' };
  it('keeps the charged prices, the total and the round off', () => {
    const r = billToReceipt(bill, [
      { barcode: '1', name: 'Hinge', unit: 'PCS', billable_quantity: 3, quantity: 3, price_at_sale: 166.67, system_price: 180 },
      { barcode: 'SCREWS', name: 'Screws (FREE)', quantity: 1, price_at_sale: 0 },
    ]);
    expect(r).toMatchObject({ type: 'checkout', id: '1040', total: 500, roundOff: -0.01, cashAmount: 200, upiAmount: 300, customerName: 'Ramesh' });
    expect(r.items[0]).toMatchObject({ quantity: 3, finalRate: 166.67, mrp: 180 });
    expect(r.items[1]).toMatchObject({ is_screw: true, is_free: true, lineTotal: 0 });
  });
});

describe('price and stock in the search list', () => {
  const item = { price: 85, batches: [{ selling_price: 85, stock_store: 0, stock_warehouse: 40 }, { selling_price: 90, stock_store: 5, stock_warehouse: 2 }] };
  it('at the counter: prices of what is in the store', () => {
    expect(productSummary(item)).toEqual({ minPrice: 90, maxPrice: 90, stock: 5, place: 'store', inWarehouse: 42 });
  });
  it('on stock screens: the warehouse; without a warehouse everything is the store', () => {
    expect(productSummary(item, { activeTab: 'transfer' })).toMatchObject({ minPrice: 85, maxPrice: 90, stock: 42, place: 'warehouse' });
    expect(productSummary(item, { isWarehouseDisabled: true })).toMatchObject({ stock: 47, place: 'store', inWarehouse: 0 });
  });
  it('works without batches', () => {
    expect(productSummary({ price: 10, stock_store: 0 })).toMatchObject({ minPrice: 10, stock: 0 });
  });
});

describe('up or down from yesterday', () => {
  const p = (t, rev) => ({ t: new Date(t).getTime(), rev, profit: rev / 10 });
  const points = [p('2026-12-20T10:00:00', 100), p('2026-12-20T18:00:00', 900), p('2026-12-21T09:00:00', 150)];
  it('compares today with yesterday up to the same time', () => {
    const c = compareWithPreviousDay(points, { kind: 'day', day: '2026-12-21', isToday: true }, new Date('2026-12-21T12:00:00'));
    expect(c.rev).toEqual({ current: 150, previous: 100 });
    expect(c.profit).toEqual({ current: 15, previous: 10 });
  });
  it('compares a past day with the whole day before, and leaves ranges alone', () => {
    expect(compareWithPreviousDay(points, { kind: 'day', day: '2026-12-21', isToday: false }).rev.previous).toBe(1000);
    expect(compareWithPreviousDay(points, { kind: 'range' })).toBeNull();
    expect(previousDay('2026-03-01')).toBe('2026-02-28');
  });
});

describe('regular customer', () => {
  function Host({ name = '' }) {
    const [m, setM] = useState({ paymentMethod: 'CASH', negotiatedTotal: '100', cashGiven: '', customerName: name, customerPhone: '' });
    return <CheckoutModal isOpen onClose={() => {}} checkoutModal={m} setCheckoutModal={setM} activeTotal={100} cartTotal={100} minPossibleTotal={50} />;
  }
  const phone = () => screen.getByLabelText(/Customer Phone/);
  const name = () => screen.getByLabelText(/Customer Name/);
  it('reads the number whatever way it is typed', () => {
    expect(phoneKey('+91 98765-43210')).toBe('9876543210');
    expect(phoneKey('98765')).toBe('');
  });
  it('fills in the name, and takes it away when the number changes', async () => {
    render(<Host />);
    fireEvent.change(phone(), { target: { value: '9876543210' } });
    await waitFor(() => expect(name().value).toBe('Lakshmi Constructions'));
    expect(state.asked).toEqual(['%9876543210']);
    fireEvent.change(phone(), { target: { value: '987654321' } });
    await waitFor(() => expect(name().value).toBe(''));
  });
  it('never replaces a name the cashier typed', async () => {
    render(<Host name="Suresh" />);
    fireEvent.change(phone(), { target: { value: '9876543210' } });
    await act(() => new Promise(r => setTimeout(r, 300)));
    expect(name().value).toBe('Suresh');
  });
});

describe('after a sale', () => {
  const receipt = { type: 'checkout', id: '1041', total: 3152, paymentMethod: 'CASH', changeDue: 348, items: [] };
  const open = (props) => {
    const onClose = vi.fn();
    render(<PrintPreviewModal isOpen onClose={onClose} lastReceipt={receipt} {...props}><p>the receipt</p></PrintPreviewModal>);
    return onClose;
  };
  it('shows the change; the receipt opens on request; Enter prints, then starts the next sale', async () => {
    const onClose = open({ summary: <SaleSummary receipt={receipt} />, doneLabel: 'New Sale', stayAfterPrint: true });
    expect(screen.getByText('₹348.00')).toBeTruthy();
    expect(screen.queryByText('the receipt')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'View receipt' }));
    expect(screen.getByText('the receipt')).toBeTruthy();
    fireEvent.keyDown(window, { key: 'Enter' });
    await waitFor(() => expect(screen.getByText(/Press Enter for a new sale/)).toBeTruthy());
    expect(escpos.print.mock.calls[0][2].openDrawer).toBe(true);
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.keyDown(window, { key: 'Enter' });
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(escpos.print).toHaveBeenCalledTimes(1);
  });
  it('does not print when a barcode scanner sends Enter', () => {
    open({});
    fireEvent.keyDown(window, { key: '7' });
    fireEvent.keyDown(window, { key: 'Enter' });
    expect(escpos.print).not.toHaveBeenCalled();
  });
  it('printing an old bill leaves the cash drawer shut', async () => {
    open({ openDrawer: false });
    fireEvent.click(screen.getByRole('button', { name: /Print Receipt/ }));
    await waitFor(() => expect(escpos.print).toHaveBeenCalled());
    expect(escpos.print.mock.calls[0][2].openDrawer).toBe(false);
  });
});
