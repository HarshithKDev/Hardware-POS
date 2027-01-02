import { markLocalCatalogPartial } from './db';

// Items, carts, unsent sales and expenses are stored per shop. These few keys are not (some
// are from old versions), so they are dropped when a device opens a different shop.
const SHARED_LOCAL_KEYS = [
  'owner_name', 'disable_warehouse',
  ...['checkout', 'receive', 'transfer'].flatMap(tab => [`pos_cart_${tab}`, `pos_cart_sessions_${tab}`, `pos_held_carts_${tab}`]),
];
const LAST_SHOP_KEY = 'pos_last_shop_id';

/** Call when a shop is opened on this device. Does nothing if it is the same shop as before. */
export function forgetPreviousShop(shopId) {
  try {
    if (localStorage.getItem(LAST_SHOP_KEY) !== String(shopId)) {
      SHARED_LOCAL_KEYS.forEach(key => localStorage.removeItem(key));
      sessionStorage.removeItem('owner_inv_synced');
      markLocalCatalogPartial(); // the first sync downloads this shop's full item list
    }
    localStorage.setItem(LAST_SHOP_KEY, String(shopId));
  } catch { /* storage unavailable */ }
}
