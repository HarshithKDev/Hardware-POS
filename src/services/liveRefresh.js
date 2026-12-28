import { supabase } from '../supabaseClient';
import { POS_EVENT } from './posEvents';
import { readStoredSession } from './authSession';
import { requestInventorySync } from './sync';
import { checkLiveConnection, forgetLive, isLiveDown, setReconnectListener, trackLive } from './liveConnection';

// When any device changes something (sale, return, dispatch, stock, item, category, staff,
// shop settings, expense), refresh the screens that show it on every other open device within
// a few seconds, instead of waiting for their cached data to expire.

const BILL_QUERY_KEYS = [
  'bills', 'billAvailableDates', 'bill_items',
  'dashboard-stats', 'dashboard-sales-stats',
  'sales-trend', 'owner-reports', 'stats', 'lowStockCounts',
  'showroom-sales', 'showroom-sales-total', 'showroom_bill_items', 'dayClosing',
];
const AUDIT_QUERY_KEYS = ['unifiedAuditLogs', 'auditAvailableDates'];
const EXPENSE_QUERY_KEYS = ['dashboard-stats', 'dashboard-sales-stats', 'stats', 'dayClosing'];
const CATEGORY_QUERY_KEYS = ['categories', 'subcategories', 'workerCategories', 'workerSubcategories'];
const STAFF_QUERY_KEYS = ['staff', 'workerStillExists', 'workerPermissions'];
// Read after this device's copy of the catalog has been updated
const CATALOG_QUERY_KEYS = [
  'inventory', 'inventory_item', 'product_master', 'workerInventory',
  'lowStockCounts', 'lowStockModal', 'loose_barcodes', 'nextBarcode',
];
const STOCK_FIGURES_KEY = 'dashboard-inventory-stats';

export const EXPENSES_CHANGED_EVENT = 'pos_expenses_changed';
export const SETTINGS_CHANGED_EVENT = 'pos_settings_changed';
export const STAFF_CHANGED_EVENT = 'pos_staff_changed';
/** Something may have been missed (phone was locked, internet was away): load again. */
export const CATCH_UP_EVENT = 'pos_catch_up';

const send = (name) => window.dispatchEvent(new CustomEvent(name));

let channel = null;
let channelName = null;
let timers = {};
let cleanup = [];

// Runs once a burst of changes settles, but never later than MAX_WAIT_MS after the first one
// (a busy counter could otherwise keep pushing the refresh back).
const SETTLE_MS = 800;
const MAX_WAIT_MS = 3000;
const debounce = (key, fn) => {
  const now = Date.now();
  const first = timers[key]?.first ?? now;
  clearTimeout(timers[key]?.id);
  const wait = Math.max(0, Math.min(SETTLE_MS, first + MAX_WAIT_MS - now));
  timers[key] = { first, id: setTimeout(() => { delete timers[key]; fn(); }, wait) };
};

// Stock figures on the Overview cover the whole catalog. Only the changed items are downloaded
// (services/stockFigures.js), and at most once in this time however many sales come in.
export const INVENTORY_REFRESH_MS = 4 * 1000;
let lastInventoryRefresh = 0;
const refreshInventoryStats = (invalidate) => {
  if (timers.inventory) return; // a refresh is already on its way
  const wait = Math.max(SETTLE_MS, lastInventoryRefresh + INVENTORY_REFRESH_MS - Date.now());
  timers.inventory = {
    id: setTimeout(() => {
      delete timers.inventory;
      lastInventoryRefresh = Date.now();
      invalidate([STOCK_FIGURES_KEY]);
    }, wait),
  };
};

// Without a working live connection the screens on show are refreshed this often instead
export const FALLBACK_REFRESH_MS = 15 * 1000;
const CATCH_UP_GAP_MS = 3000;

export function startLiveRefresh(queryClient, shopId) {
  if (channel || !supabase?.channel || !shopId) return;
  // Signed-out copies of the app must not subscribe: the database refuses and logs an error
  if (supabase.auth?.storageKey && !readStoredSession(supabase.auth.storageKey)) return;
  const invalidate = (keys) => keys.forEach(k => queryClient.invalidateQueries({ queryKey: [k] }));
  const filter = `shop_id=eq.${shopId}`;
  const listen = (target, name, fn) => {
    target.addEventListener(name, fn);
    cleanup.push(() => target.removeEventListener(name, fn));
  };

  // Sales, returns, dispatches and stock arrive through the shop's single "something changed"
  // subscription (started by the background sync), not separate ones on those tables
  listen(window, POS_EVENT, (e) => {
    const kind = e?.detail?.kind;
    if (kind === 'bill') debounce('bills', () => invalidate([...BILL_QUERY_KEYS, ...AUDIT_QUERY_KEYS]));
    if (kind === 'bill' || kind === 'product' || kind === 'batch') refreshInventoryStats(invalidate);
  });

  // This device's copy of the catalog now has the change: show it
  listen(window, 'inventory_sync_complete', () => debounce('catalog', () => invalidate(CATALOG_QUERY_KEYS)));

  // Staff, category and shop settings changes have no signal of their own, but each one writes a
  // line to the audit log, which does
  const onAuditLine = (line) => {
    debounce('audit', () => invalidate(AUDIT_QUERY_KEYS));
    if (line?.barcode === 'CATEGORY' || line?.barcode === 'SUB-CATEGORY') {
      debounce('categories', () => invalidate(CATEGORY_QUERY_KEYS));
    } else if (line?.barcode === 'STAFF') {
      debounce('staff', () => { invalidate(STAFF_QUERY_KEYS); send(STAFF_CHANGED_EVENT); });
    } else if (line?.action_type === 'SETTINGS') {
      debounce('settings', () => send(SETTINGS_CHANGED_EVENT));
    }
  };

  channelName = `pos_live_${shopId}`;
  channel = supabase
    .channel(channelName)
    .on('postgres_changes', { event: '*', schema: 'public', table: 'audit_logs', filter },
      (payload) => onAuditLine(payload?.new))
    .on('postgres_changes', { event: '*', schema: 'public', table: 'expenses', filter },
      () => debounce('expenses', () => { invalidate(EXPENSE_QUERY_KEYS); send(EXPENSES_CHANGED_EVENT); }))
    .subscribe(trackLive(channelName));

  // Everything that may have been missed. Only what is on screen loads now; the rest loads
  // when it is opened.
  let lastCatchUp = 0;
  const catchUp = () => {
    if (!navigator.onLine || document.visibilityState === 'hidden') return;
    const wait = lastCatchUp + CATCH_UP_GAP_MS - Date.now();
    if (wait > 0) {
      if (!timers.catchUp) timers.catchUp = { id: setTimeout(() => { delete timers.catchUp; catchUp(); }, wait) };
      return;
    }
    lastCatchUp = Date.now();
    requestInventorySync(undefined, 300);
    queryClient.invalidateQueries({ predicate: (q) => q.queryKey[0] !== STOCK_FIGURES_KEY });
    refreshInventoryStats(invalidate);
    [EXPENSES_CHANGED_EVENT, STAFF_CHANGED_EVENT, SETTINGS_CHANGED_EVENT, CATCH_UP_EVENT].forEach(send);
  };

  setReconnectListener(catchUp);
  cleanup.push(() => setReconnectListener(null));
  listen(window, 'online', catchUp);
  listen(document, 'visibilitychange', () => {
    if (document.visibilityState !== 'visible') return;
    catchUp();
    checkLiveConnection();
  });
  const fallback = setInterval(() => { if (isLiveDown()) catchUp(); }, FALLBACK_REFRESH_MS);
  cleanup.push(() => clearInterval(fallback));
}

export function stopLiveRefresh() {
  Object.values(timers).forEach(t => clearTimeout(t.id));
  timers = {};
  lastInventoryRefresh = 0;
  cleanup.forEach(fn => fn());
  cleanup = [];
  if (channel) {
    try { supabase.removeChannel(channel); } catch (e) { /* ignore */ }
    forgetLive(channelName);
    channel = null;
  }
}
