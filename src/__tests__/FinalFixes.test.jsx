import { render, screen, fireEvent, waitFor, within, act } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { AppProvider, useApp } from '../AppContext';
import { createFakeSupabase } from './helpers/fakeSupabase';

const h = vi.hoisted(() => ({ db: null }));
vi.mock('../supabaseClient', () => ({
  supabase: new Proxy({}, { get: (_t, key) => h.db[key] }),
  provisioningClient: {},
  openedFromPasswordLink: false,
}));
const local = vi.hoisted(() => ({ items: {} }));
vi.mock('../services/db', async (orig) => ({
  ...(await orig()),
  getFailedTransactions: async () => [],
  getInventoryByQuery: async () => ({ items: [] }),
  getInventoryItemByBarcode: async (bc) => structuredClone(local.items[bc] || null),
}));
const camera = vi.hoisted(() => ({ decode: null }));
vi.mock('html5-qrcode', () => ({
  Html5Qrcode: class {
    start(_cam, _cfg, onDecoded) { camera.decode = onDecoded; return Promise.resolve(); }
    getState() { return 2; }
    stop() { return Promise.resolve(); }
    clear() {}
  },
  Html5QrcodeSupportedFormats: { CODE_128: 1, EAN_13: 2, UPC_A: 3 },
}));

import { returnPoints } from '../services/salesAnalytics';
import { ilikeAny, orValue } from '../utils';
import { uploadPendingExpenses, readPendingExpenses, writePendingExpenses } from '../services/expenses';
import ErrorBoundary from '../ErrorBoundary';
import OwnerStats from '../OwnerStats';
import OwnerExpenses from '../OwnerExpenses';
import OwnerSettings from '../OwnerSettings';
import OwnerStaff from '../OwnerStaff';
import WorkerScanner from '../WorkerScanner';

const SHOP = 'shop-1';
const renderWith = (ui) => render(
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    <AppProvider>{ui}</AppProvider>
  </QueryClientProvider>
);
const at = (daysAgo, hour = 0) => { const d = new Date(); d.setDate(d.getDate() - daysAgo); d.setHours(hour, 1, 0, 0); return d.toISOString(); };

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  localStorage.setItem('shop_id', SHOP);
  local.items = {};
  h.db = createFakeSupabase({});
});

describe('returns count on the day they were given', () => {
  const adjust = { rev: 100, profit: 40, screws: 0, listed: 110, cash: 100, upi: 0, sold_at: at(3, 10) };

  it('puts the amount back on the day of the sale and takes it off the day of the return', () => {
    const [sale, refund] = returnPoints([{ id: 'r1', created_at: at(0), adjust }]);
    expect(sale).toMatchObject({ t: new Date(adjust.sold_at).getTime(), rev: 100, profit: 40, cash: 100 });
    expect(refund).toMatchObject({ rev: -100, profit: -40, cash: -100, upi: 0 });
  });

  it('leaves same-day returns and returns recorded before the update alone', () => {
    expect(returnPoints([{ id: 'r1', created_at: at(3, 18), adjust }, { id: 'r2', created_at: at(0), adjust: null }])).toEqual([]);
  });

  it("today's Overview shows sales minus today's refund for an old bill", async () => {
    h.db = createFakeSupabase({
      bills: [{ id: 'b1', shop_id: SHOP, location: 'Store', status: 'completed', created_at: at(0), total_amount: 500, payment_method: 'CASH', cash_amount: 500, upi_amount: 0 }],
      bill_items: [{ id: 1, bill_id: 'b1', shop_id: SHOP, barcode: '1', name: 'Lock', quantity: 5, billable_quantity: 5, price_at_sale: 100, cost_allocated: 300, profit: 200, system_price: 100 }],
      return_adjustments: [{ id: 'r1', created_at: at(0), adjust }],
      expenses: [], workers: [], product_master: [],
    });
    renderWith(<OwnerStats isActive />);
    const amountOf = (label) => screen.getByText(label, { selector: 'dt' }).parentElement;
    await waitFor(() => expect(amountOf('Cash received')).toHaveTextContent('₹400.00'), { timeout: 5000 });
  });
});

describe('searching for text with commas and brackets', () => {
  it('is wrapped so the database reads it as text', () => {
    expect(ilikeAny(['name', 'barcode'], 'Lock')).toBe('name.ilike.%Lock%,barcode.ilike.%Lock%');
    expect(ilikeAny(['name'], 'Pipe (1", blue)')).toBe('name.ilike."%Pipe (1\\", blue)%"');
    expect(orValue('a,b')).toBe('"a,b"');
  });
});

describe('expenses saved while offline', () => {
  it('are uploaded in the background and written to the audit log once', async () => {
    writePendingExpenses(SHOP, [{ id: 'e1', shop_id: SHOP, amount: 50, reason: 'Tea', created_at: at(0), recorded_by: 'Raju' }]);
    expect(await Promise.all([uploadPendingExpenses(SHOP), uploadPendingExpenses(SHOP)])).toEqual([1, 1]);
    expect(readPendingExpenses(SHOP)).toEqual([]);
    expect(h.db.writes.map(w => w.table)).toEqual(['expenses', 'audit_logs']);
    expect(h.db.writes[1].payload[0]).toMatchObject({ action_type: 'EXPENSE', performed_by: 'Raju' });
  });
});

describe('editing an expense', () => {
  it('fills the form, saves the change and logs old and new', async () => {
    h.db = createFakeSupabase({ expenses: [{ id: 'e1', shop_id: SHOP, amount: 50, reason: 'Tea', category: 'Other', payment_mode: 'CASH', worker_name: 'General Shop', created_at: at(0) }], workers: [] });
    renderWith(<OwnerExpenses isOwner />);
    fireEvent.click((await screen.findAllByRole('button', { name: /^Edit .*Tea/ }))[0]);
    const dialog = await screen.findByRole('dialog');
    const amount = within(dialog).getByDisplayValue('50');
    fireEvent.change(amount, { target: { value: '75' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save Changes' }));
    await waitFor(() => expect(h.db.writes.find(w => w.table === 'expenses' && w.op === 'update')?.payload).toMatchObject({ amount: 75, reason: 'Tea' }));
    // The day was not touched, so the time of the expense is not either
    expect(h.db.writes[0].payload.created_at).toBeUndefined();
  });
});

describe('shop settings', () => {
  const settings = { id: SHOP, shop_name: 'My Shop', owner_name: 'Me', admin_email: 'o@example.com', phone: '1', disable_warehouse: false };
  beforeEach(() => localStorage.setItem('cached_shop_settings', JSON.stringify(settings)));

  it('a switch goes back when it could not be saved', async () => {
    const from = h.db.from;
    h.db.from = (t) => (t === 'shop_settings'
      ? { update: () => ({ eq: () => Promise.resolve({ error: { message: 'Failed to fetch' } }) }) }
      : from(t));
    function Load() {
      const { setShopSettings } = useApp();
      return <button onClick={() => setShopSettings(settings)}>load</button>;
    }
    renderWith(<><Load /><OwnerSettings /></>);
    fireEvent.click(screen.getByText('load'));
    const toggle = screen.getByLabelText(/No separate warehouse/);
    fireEvent.click(toggle);
    expect(toggle).toBeChecked();
    await waitFor(() => expect(toggle).not.toBeChecked());
    expect(h.db.writes).toEqual([]); // nothing logged as changed
  });
});
describe('editing a staff member', () => {
  it('changes the password through the database function and the account type in the list', async () => {
    h.db = createFakeSupabase({ workers: [{ id: 'w1', shop_id: SHOP, name: 'Raju', password: 'SECURED_IN_AUTH:BILLABLE' }] });
    const rpc = vi.fn().mockResolvedValue({ data: { success: true }, error: null });
    h.db.rpc = rpc;
    renderWith(<OwnerStaff />);
    fireEvent.click((await screen.findAllByRole('button', { name: 'Edit Raju' }))[0]);
    fireEvent.change(screen.getByLabelText('New Password'), { target: { value: 'secret9' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(rpc).toHaveBeenCalledWith('pos_set_worker_password', { p_worker_id: 'w1', p_password: 'secret9' }));
    await waitFor(() => expect(h.db.writes.some(w => w.table === 'audit_logs')).toBe(true));
    // the password itself is never written to the log or the staff list
    expect(JSON.stringify(h.db.writes)).not.toContain('secret9');
  });
});

describe('a page that crashes', () => {
  it('shows a message in its place, is logged once, and clears on another page', async () => {
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => {});
    const Bad = () => { throw new Error('boom'); };
    const { rerender } = render(<div>menu<ErrorBoundary page="sales" resetKey="sales"><Bad /></ErrorBoundary></div>);
    expect(screen.getByText('This page stopped working')).toBeInTheDocument();
    expect(screen.getByText('menu')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Try Again' }));
    await waitFor(() => expect(h.db.writes.filter(w => w.table === 'audit_logs')).toHaveLength(1));
    rerender(<div>menu<ErrorBoundary page="staff" resetKey="staff"><p>fine</p></ErrorBoundary></div>);
    expect(screen.getByText('fine')).toBeInTheDocument();
    quiet.mockRestore();
  });
});

describe('Floor Scanner', () => {
  it('adds a label held in view once, shows the batch price, and keeps the list', async () => {
    local.items['1001'] = { barcode: '1001', name: 'Hinge', unit: 'PCS', price: 100, stock_store: 9, batches: [{ batch_id: 'b2', batch_number: 2, stock_store: 9, selling_price: 140, msp: 90 }] };
    const { unmount } = renderWith(<WorkerScanner cashierName="Raju" />);
    fireEvent.click(screen.getByRole('button', { name: /Start Scanning/ }));
    await waitFor(() => expect(camera.decode).toBeTruthy());
    await act(async () => { await camera.decode('1001-02'); });
    await new Promise(r => setTimeout(r, 450));
    await act(async () => { await camera.decode('1001-02'); });
    expect(screen.getByRole('spinbutton')).toHaveValue(1);
    expect(screen.getByText(/MRP: ₹140/)).toBeInTheDocument();
    unmount();
    renderWith(<WorkerScanner cashierName="Raju" />);
    expect(screen.getByText('Hinge')).toBeInTheDocument();
  });
});
