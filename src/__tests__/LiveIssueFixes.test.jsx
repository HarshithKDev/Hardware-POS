import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const state = vi.hoisted(() => ({ calls: [], answer: null, rpc: [], rpcAnswer: null, queue: [] }));
vi.mock('../supabaseClient', () => ({
  supabase: {
    from: vi.fn((name) => {
      state.calls.push(name);
      const b = { select: () => b, eq: () => b, then: (res, rej) => Promise.resolve(state.answer(name)).then(res, rej) };
      return b;
    }),
    rpc: vi.fn(async (name, args) => { state.rpc.push({ name, args }); return state.rpcAnswer; }),
  },
}));
const showAlert = vi.fn();
vi.mock('../AppContext', () => ({ useApp: () => ({ showAlert }) }));

vi.mock('../services/db', async (orig) => ({ ...(await orig()), getOfflineQueue: vi.fn(async () => state.queue) }));

import { readRows } from '../services/secureRead';
import { tidyProduct, cleanName } from '../services/batchStock';
import { flushOfflineQueue } from '../services/sync';
import ShowroomDetailsView from '../ShowroomDetailsView';

beforeEach(() => { state.calls.length = 0; state.rpc.length = 0; showAlert.mockClear(); });

describe('staff reads', () => {
  it('an unknown column does not send staff to the owner-only table, now or later', async () => {
    state.answer = (name) => (name === 'bills_public'
      ? { data: null, error: { code: '42703', message: 'column bills_public.bill_no does not exist' } }
      : { data: [], error: null });
    const res = await readRows('bills', (q) => q.select('*'), { owner: false });
    expect(res.error.code).toBe('42703');
    await readRows('bills', (q) => q.select('*'), { owner: false });
    expect(state.calls).toEqual(['bills_public', 'bills_public']);
  });
});

it('the minute check asks the server nothing while nothing waits to be sent', async () => {
  localStorage.setItem('shop_id', 's');
  state.answer = () => ({ data: [], error: null });
  await flushOfflineQueue('worker');
  expect(state.calls).toEqual([]);
  // ... and does ask as soon as a sale is waiting
  state.queue = [{ id: 1, status: 'pending', p_items: [] }];
  state.answer = () => ({ data: null, error: { message: 'Failed to fetch' } });
  await flushOfflineQueue('worker');
  state.queue = [];
  expect(state.calls).toContain('product_master_public');
});

describe('products read from this device', () => {
  it('count their stock from the active batches and lose extra spaces', () => {
    const item = tidyProduct({ name: '  4" PD  Handles ', stock_store: 200, stock_warehouse: 0, batches: [
      { stock_store: 60, stock_warehouse: 0 }, { stock_store: 40, stock_warehouse: 0 }, { stock_store: 9, stock_warehouse: 0, is_active: false },
    ] });
    expect(item).toMatchObject({ name: '4" PD Handles', stock_store: 100, stock_warehouse: 0 });
  });
  it('keep their own total when there are no batches', () => {
    expect(tidyProduct({ name: 'A', stock_store: 7, batches: [] }).stock_store).toBe(7);
    expect(cleanName(' a   b ')).toBe('a b');
  });
});

describe('showroom stock comes back to the store', () => {
  const bill = { id: '90b0d5a6-0000-4000-8000-000000000001', shop_id: 's', status: 'showroom_pending', payment_method: 'SHOWROOM', total_amount: 500, created_at: '2027-01-02T10:00:00Z' };
  const items = [
    { id: 'l1', barcode: '1', name: 'Hinge', quantity: 4, price_at_sale: 100, unit: 'PCS' },
    { id: 'l2', barcode: '2', name: 'Pipe', quantity: 2, price_at_sale: 50, unit: 'FT', cut_length: 2 },
  ];
  const show = (b = bill) => {
    const onChanged = vi.fn();
    state.answer = () => ({ data: items, error: null });
    render(<QueryClientProvider client={new QueryClient()}><ShowroomDetailsView bill={b} cachedItems={items} onBack={() => {}} onChanged={onChanged} /></QueryClientProvider>);
    return onChanged;
  };

  it('everything, cut lengths included', async () => {
    state.rpcAnswer = { data: { success: true, new_total: null }, error: null };
    const onChanged = show();
    fireEvent.click(screen.getByRole('button', { name: 'Return to Store' }));
    expect(screen.queryByText(/refund/i)).toBeNull();
    fireEvent.click(screen.getByText('Select All'));
    fireEvent.click(screen.getAllByRole('button', { name: 'Return to Store' }).at(-1));
    await waitFor(() => expect(onChanged).toHaveBeenCalled());
    expect(state.rpc[0]).toMatchObject({ name: 'pos_return_items', args: { p_bill_id: bill.id, p_void_all: true,
      p_items: [{ bill_item_id: 'l1', quantity: 4 }, { bill_item_id: 'l2', quantity: 2 }] } });
    expect(onChanged.mock.calls[0][0]).toMatchObject({ status: 'voided', total_amount: 500 });
    expect(await screen.findByText('RETURNED')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Return to Store' })).toBeNull();
  });

  it('only one of the items keeps the entry open with its new value', async () => {
    state.rpcAnswer = { data: { success: true, new_total: 400 }, error: null };
    const onChanged = show();
    fireEvent.click(screen.getByRole('button', { name: 'Return to Store' }));
    fireEvent.change(screen.getByLabelText('Quantity of Hinge to return'), { target: { value: '1' } });
    fireEvent.click(screen.getAllByRole('button', { name: 'Return to Store' }).at(-1));
    await waitFor(() => expect(onChanged).toHaveBeenCalled());
    expect(state.rpc[0].args).toMatchObject({ p_void_all: false, p_items: [{ bill_item_id: 'l1', quantity: 1 }] });
    expect(onChanged.mock.calls[0][0]).toMatchObject({ status: 'showroom_pending', total_amount: 400 });
  });

  it('a refused return changes nothing and says why', async () => {
    state.rpcAnswer = { data: null, error: { message: 'Bill not found.' } };
    const onChanged = show();
    fireEvent.click(screen.getByRole('button', { name: 'Return to Store' }));
    fireEvent.click(screen.getByText('Select All'));
    fireEvent.click(screen.getAllByRole('button', { name: 'Return to Store' }).at(-1));
    await waitFor(() => expect(showAlert).toHaveBeenCalledWith('Bill not found.', "Couldn't return to store"));
    expect(onChanged).not.toHaveBeenCalled();
  });
});
