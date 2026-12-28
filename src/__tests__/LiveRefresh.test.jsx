import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const handlers = {};
let status = null; // tells the app how its live subscription is doing
const channelObj = {
  on: vi.fn((type, opts, cb) => { handlers[opts.table] = { opts, cb }; return channelObj; }),
  subscribe: vi.fn((cb) => { status = cb; return channelObj; }),
};
vi.mock('../supabaseClient', () => ({
  supabase: { channel: vi.fn(() => channelObj), removeChannel: vi.fn() },
}));

const { requestInventorySync } = vi.hoisted(() => ({ requestInventorySync: vi.fn() }));
vi.mock('../services/sync', () => ({ requestInventorySync }));

import {
  startLiveRefresh, stopLiveRefresh, INVENTORY_REFRESH_MS, FALLBACK_REFRESH_MS,
  EXPENSES_CHANGED_EVENT, SETTINGS_CHANGED_EVENT, STAFF_CHANGED_EVENT,
} from '../services/liveRefresh';
import { POS_EVENT } from '../services/posEvents';

// A sale/return/dispatch arrives as the shop's "bill changed" signal
const billChanged = () => window.dispatchEvent(new CustomEvent(POS_EVENT, { detail: { kind: 'bill', op: 'UPDATE' } }));

describe('Live refresh of sales / dashboard / expenses across devices', () => {
  let queryClient;
  beforeEach(() => {
    vi.useFakeTimers();
    queryClient = { invalidateQueries: vi.fn() };
    requestInventorySync.mockClear();
    startLiveRefresh(queryClient, 'shop-1');
  });
  afterEach(() => {
    stopLiveRefresh();
    vi.useRealTimers();
  });

  it('listens only to this shop, and not to the bills table separately', () => {
    expect(handlers.audit_logs.opts.filter).toBe('shop_id=eq.shop-1');
    expect(handlers.expenses.opts.filter).toBe('shop_id=eq.shop-1');
    expect(handlers.bills).toBeUndefined();
  });

  const refreshed = () => queryClient.invalidateQueries.mock.calls.map(c => c[0].queryKey?.[0]).filter(Boolean);
  const heard = (name) => {
    const fn = vi.fn();
    window.addEventListener(name, fn);
    return { fn, stop: () => window.removeEventListener(name, fn) };
  };

  it('a stock-only change refreshes the stock figures, not the sales screens', () => {
    window.dispatchEvent(new CustomEvent(POS_EVENT, { detail: { kind: 'batch', op: 'UPDATE' } }));
    vi.advanceTimersByTime(70000);
    expect(refreshed()).toEqual(['dashboard-inventory-stats']);
  });

  it('when this device has the changed items, every stock list shows them', () => {
    window.dispatchEvent(new CustomEvent('inventory_sync_complete'));
    vi.advanceTimersByTime(1000);
    expect(refreshed()).toEqual(expect.arrayContaining(['inventory', 'inventory_item', 'workerInventory', 'lowStockCounts', 'lowStockModal']));
  });

  it('category, staff and shop settings changes arrive through their audit line', () => {
    const staff = heard(STAFF_CHANGED_EVENT);
    const settings = heard(SETTINGS_CHANGED_EVENT);
    handlers.audit_logs.cb({ new: { action_type: 'SALE', barcode: '1001' } });
    vi.advanceTimersByTime(1000);
    expect(refreshed()).toEqual(['unifiedAuditLogs', 'auditAvailableDates']);

    handlers.audit_logs.cb({ new: { action_type: 'CREATE', barcode: 'SUB-CATEGORY' } });
    handlers.audit_logs.cb({ new: { action_type: 'DELETE', barcode: 'STAFF' } });
    handlers.audit_logs.cb({ new: { action_type: 'SETTINGS', barcode: '---' } });
    vi.advanceTimersByTime(1000);
    expect(refreshed()).toEqual(expect.arrayContaining(['categories', 'subcategories', 'workerCategories', 'workerSubcategories', 'staff', 'workerStillExists', 'workerPermissions']));
    expect(staff.fn).toHaveBeenCalledTimes(1);
    expect(settings.fn).toHaveBeenCalledTimes(1);
    staff.stop(); settings.stop();
  });

  it('non-stop changes cannot keep pushing the refresh back', () => {
    for (let i = 0; i < 10; i++) { billChanged(); vi.advanceTimersByTime(500); }
    expect(refreshed()).toContain('bills');
  });

  it('back from a locked phone, everything on screen is loaded again', () => {
    const expenses = heard(EXPENSES_CHANGED_EVENT);
    document.dispatchEvent(new Event('visibilitychange'));
    expect(requestInventorySync).toHaveBeenCalledTimes(1);
    expect(expenses.fn).toHaveBeenCalledTimes(1);
    const { predicate } = queryClient.invalidateQueries.mock.calls[0][0];
    expect(predicate({ queryKey: ['bills', 'shop-1'] })).toBe(true);
    // the heavy stock figures keep their own limit
    expect(predicate({ queryKey: ['dashboard-inventory-stats'] })).toBe(false);
    expenses.stop();
  });

  it('live connection down: refreshes regularly, catches up when it is back, then stops', () => {
    status('SUBSCRIBED');
    expect(requestInventorySync).not.toHaveBeenCalled();
    status('CHANNEL_ERROR');
    vi.advanceTimersByTime(FALLBACK_REFRESH_MS + 100);
    expect(requestInventorySync).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(5000);
    status('SUBSCRIBED');
    expect(requestInventorySync).toHaveBeenCalledTimes(2);
    vi.advanceTimersByTime(FALLBACK_REFRESH_MS * 4);
    expect(requestInventorySync).toHaveBeenCalledTimes(2);
  });

  it('a new bill refreshes the ledger, dashboard and showroom once (debounced)', () => {
    billChanged(); billChanged(); billChanged();
    expect(queryClient.invalidateQueries).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1300);
    const keys = queryClient.invalidateQueries.mock.calls.map(c => c[0].queryKey[0]);
    expect(keys).toEqual(expect.arrayContaining(['bills', 'dashboard-sales-stats', 'showroom-sales', 'unifiedAuditLogs']));
    expect(keys.filter(k => k === 'bills')).toHaveLength(1);
  });

  it('stock figures (capital, low stock, dead stock) refresh within seconds, at most once every few seconds', () => {
    const stockRefreshes = () => queryClient.invalidateQueries.mock.calls.filter(c => c[0].queryKey[0] === 'dashboard-inventory-stats').length;
    billChanged();
    vi.advanceTimersByTime(1300);
    expect(stockRefreshes()).toBe(1); // first sale: soon

    // a burst of sales: one more refresh, once the few seconds are over
    for (let i = 0; i < 5; i++) { billChanged(); vi.advanceTimersByTime(100); }
    expect(stockRefreshes()).toBe(1);
    vi.advanceTimersByTime(INVENTORY_REFRESH_MS);
    expect(stockRefreshes()).toBe(2);
  });

  it('an expense change tells the Expenses screen to reload', () => {
    const listener = vi.fn();
    window.addEventListener(EXPENSES_CHANGED_EVENT, listener);
    handlers.expenses.cb({});
    vi.advanceTimersByTime(1300);
    expect(listener).toHaveBeenCalledTimes(1);
    window.removeEventListener(EXPENSES_CHANGED_EVENT, listener);
  });
});
