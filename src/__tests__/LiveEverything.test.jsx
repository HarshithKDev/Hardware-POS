// Changes made on another device reach this one within seconds: stock figures read only what
// changed, a dead connection is replaced, and shop settings follow without a restart.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook, act, waitFor } from '@testing-library/react';

const db = vi.hoisted(() => ({ rows: [], asked: [], settings: null, fail: false, realtime: {} }));
vi.mock('../supabaseClient', () => ({
  supabase: {
    realtime: db.realtime,
    from: (table) => {
      const ask = { table };
      const q = {
        select: () => q, order: () => q,
        eq: (k, v) => { ask[k] = v; return q; },
        gte: (k, v) => { ask.since = v; return q; },
        range: async () => {
          db.asked.push(ask);
          if (db.fail) return { data: null, error: { message: 'offline' } };
          const data = db.rows.filter(r => (ask.since ? r.updated_at >= ask.since : r.is_active));
          return { data: data.map(r => ({ ...r })), error: null };
        },
        maybeSingle: async () => (db.fail ? { data: null, error: { message: 'offline' } } : { data: db.settings, error: null }),
      };
      return q;
    },
  },
}));
vi.mock('../services/sync', () => ({ requestInventorySync: vi.fn() }));

import { readStockFigures, forgetStockFigures } from '../services/stockFigures';
import { checkLiveConnection } from '../services/liveConnection';
import { useLiveShopSettings } from '../hooks/useLiveShopSettings';
import { SETTINGS_CHANGED_EVENT } from '../services/liveRefresh';

describe('stock figures', () => {
  const at = (minute) => `2026-01-01T10:${String(minute).padStart(2, '0')}:00.000Z`;
  beforeEach(() => {
    forgetStockFigures();
    db.asked = []; db.fail = false;
    db.rows = [
      { barcode: '1', stock_store: 5, is_active: true, updated_at: at(1) },
      { barcode: '2', stock_store: 8, is_active: true, updated_at: at(5) },
      { barcode: '3', stock_store: 2, is_active: true, updated_at: at(30) },
    ];
  });

  it('after the first download, only changed items are read; removed ones drop out', async () => {
    expect(await readStockFigures('shop')).toHaveLength(3);
    Object.assign(db.rows[0], { stock_store: 4, updated_at: at(31) });
    Object.assign(db.rows[1], { is_active: false, updated_at: at(32) });
    db.rows.push({ barcode: '4', stock_store: 9, is_active: true, updated_at: at(33) });

    const now = await readStockFigures('shop');
    expect(db.asked.map(a => Boolean(a.since))).toEqual([false, true]);
    expect(now.map(r => [r.barcode, r.stock_store])).toEqual([['1', 4], ['3', 2], ['4', 9]]);
  });

  it('a failed read reports the failure and the next one still gets everything', async () => {
    await readStockFigures('shop');
    Object.assign(db.rows[0], { stock_store: 1, updated_at: at(40) });
    db.fail = true;
    await expect(readStockFigures('shop')).rejects.toBeTruthy();
    db.fail = false;
    expect((await readStockFigures('shop'))[0].stock_store).toBe(1);
  });

  it('another shop, or a deleted item, downloads everything again', async () => {
    await readStockFigures('shop');
    await readStockFigures('other');
    forgetStockFigures();
    await readStockFigures('other');
    expect(db.asked.map(a => Boolean(a.since))).toEqual([false, false, false]);
  });
});

describe('a connection that looks open but is dead', () => {
  let onclose;
  beforeEach(() => {
    vi.useFakeTimers();
    onclose = vi.fn();
    Object.assign(db.realtime, {
      pendingHeartbeatRef: null,
      isConnected: () => true,
      sendHeartbeat: vi.fn(() => { db.realtime.pendingHeartbeatRef = '7'; }),
      conn: { onclose, onmessage: vi.fn(), close: vi.fn() },
    });
  });
  afterEach(() => vi.useRealTimers());

  it('is replaced when the server does not answer', () => {
    checkLiveConnection();
    vi.advanceTimersByTime(5000);
    expect(db.realtime.conn.close).toHaveBeenCalledTimes(1);
    // reported as closed at once (the library reconnects on that), and not a second time later
    expect(onclose).toHaveBeenCalledTimes(1);
    expect(db.realtime.conn.onclose).toBeNull();
  });

  it('is left alone when it does', () => {
    checkLiveConnection();
    db.realtime.pendingHeartbeatRef = null; // answered
    vi.advanceTimersByTime(5000);
    expect(db.realtime.conn.close).not.toHaveBeenCalled();
  });
});

describe('shop settings changed on another device', () => {
  const start = (settings, userRole = 'owner') => {
    const setShopSettings = vi.fn();
    const setCashierName = vi.fn();
    renderHook(() => useLiveShopSettings({ enabled: true, shopSettings: settings, setShopSettings, userRole, setCashierName }));
    return { setShopSettings, setCashierName };
  };
  const changed = () => act(async () => { window.dispatchEvent(new CustomEvent(SETTINGS_CHANGED_EVENT)); });
  beforeEach(() => { db.fail = false; localStorage.clear(); });

  it('are used at once, keeping what only this device knows', async () => {
    db.settings = { id: 's', shop_name: 'New name', owner_name: 'Owner', disable_warehouse: true };
    const { setShopSettings, setCashierName } = start({ id: 's', shop_name: 'Old', owner_name: 'Owner', sound_enabled: false });
    await changed();
    await waitFor(() => expect(setShopSettings).toHaveBeenCalledWith({ ...db.settings, sound_enabled: false }));
    expect(setCashierName).toHaveBeenCalledWith('Owner');
    expect(JSON.parse(localStorage.getItem('cached_shop_settings')).shop_name).toBe('New name');
  });

  it('do nothing when nothing changed or the load failed, and never rename staff', async () => {
    db.settings = { id: 's', shop_name: 'Same' };
    const same = start({ id: 's', shop_name: 'Same' });
    await changed();
    expect(same.setShopSettings).not.toHaveBeenCalled();
    db.fail = true; db.settings = { id: 's', shop_name: 'Other' };
    await changed();
    expect(same.setShopSettings).not.toHaveBeenCalled();
    db.fail = false; db.settings = { id: 's', shop_name: 'Other', owner_name: 'Boss' };
    const staff = start({ id: 's', shop_name: 'Same' }, 'Raju');
    await changed();
    expect(staff.setShopSettings).toHaveBeenCalled();
    expect(staff.setCashierName).not.toHaveBeenCalled();
  });
});
