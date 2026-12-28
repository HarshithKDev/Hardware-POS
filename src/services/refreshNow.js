import { syncNow } from './sync';
import { forgetStockFigures } from './stockFigures';
import { EXPENSES_CHANGED_EVENT, SETTINGS_CHANGED_EVENT } from './liveRefresh';

const GIVE_UP_MS = 15 * 1000;

// Screens where a swipe down refreshes. Left out on purpose: the ones where something is being
// entered (Checkout, Receive Stock, Move to Store, Add Items, Shop Settings) or scanned.
const OWNER_TABS = ['dashboard', 'categories', 'warehouse', 'sales', 'returns', 'showroom', 'staff', 'expenses', 'audit'];
const STAFF_TABS = ['dashboard', 'sales', 'returns', 'expenses', 'screw-boxes', 'print-barcode'];

export function canSwipeRefresh({ pathname, search = '' }) {
  const [, area, tab] = pathname.split('/');
  if (area === 'terminal') return STAFF_TABS.includes(tab);
  if (area !== 'owner' || !OWNER_TABS.includes(tab)) return false;
  // The inventory page also holds Receive Stock and Move to Store
  return tab !== 'warehouse' || !['receive', 'transfer'].includes(new URLSearchParams(search).get('wsub'));
}

/**
 * Gets the latest figures and stock for what is on screen, without reloading the app, and sends
 * any sales still waiting on this device.
 * Resolves to 'done', 'offline' or 'failed'.
 */
export async function refreshNow(queryClient) {
  if (!navigator.onLine) return 'offline';
  let timer;
  const tooLong = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('Refresh took too long')), GIVE_UP_MS); });
  try {
    forgetStockFigures();
    // These two load outside the shared cache
    window.dispatchEvent(new CustomEvent(EXPENSES_CHANGED_EVENT));
    window.dispatchEvent(new CustomEvent(SETTINGS_CHANGED_EVENT));
    await Promise.race([
      Promise.all([syncNow(), queryClient.invalidateQueries(undefined, { throwOnError: true })]),
      tooLong,
    ]);
    return 'done';
  } catch (e) {
    console.warn('[Refresh]', e?.message);
    return navigator.onLine ? 'failed' : 'offline';
  } finally {
    clearTimeout(timer);
  }
}
