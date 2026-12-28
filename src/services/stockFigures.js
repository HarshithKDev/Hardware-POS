import { supabase } from '../supabaseClient';

/**
 * Every active product with its batches and costs, for the Overview's stock figures.
 *
 * The whole catalog is downloaded once; after that only the products that changed since are
 * (the database stamps updated_at on a product whenever it or one of its batches changes), so
 * the figures can follow every sale without downloading everything each time. A complete download
 * is repeated every 15 minutes, and on a swipe down to refresh.
 */

const PAGE_SIZE = 1000;
const FULL_EVERY_MS = 15 * 60 * 1000;
// Look back a little: a change saved slowly carries the time it started, not when it finished
const OVERLAP_MS = 60 * 1000;
const GIVE_UP_MS = 20 * 1000;

const COLUMNS = 'barcode, name, category, sub_category, unit, price, cost_price, is_cuttable, is_active, updated_at, stock_warehouse, stock_store, min_quantity_warehouse, min_quantity_store, inventory_batches(batch_id, batch_number, selling_price, stock_warehouse, stock_store, purchase_cost, is_active)';

let snapshot = null; // { shopId, rows: Map(barcode -> product), fullAt, newest }
let running = Promise.resolve();

/** The next read downloads everything again. */
export function forgetStockFigures() {
  snapshot = null;
}

async function readPages(shopId, since) {
  const rows = [];
  for (let from = 0; ; from += PAGE_SIZE) {
    let q = supabase.from('product_master').select(COLUMNS);
    // Changes include items that were just made inactive, so those can be taken out
    q = since ? q.gte('updated_at', since) : q.eq('is_active', true);
    if (shopId) q = q.eq('shop_id', shopId);
    q = q.order('barcode').range(from, from + PAGE_SIZE - 1);
    if (typeof q.abortSignal === 'function' && typeof AbortSignal?.timeout === 'function') q = q.abortSignal(AbortSignal.timeout(GIVE_UP_MS));
    const { data, error } = await q;
    if (error) throw error;
    rows.push(...(data || []));
    if (!data || data.length < PAGE_SIZE) return rows;
  }
}

const newestOf = (rows, start) => rows.reduce((max, r) => Math.max(max, Date.parse(r.updated_at) || 0), start);

async function read(shopId) {
  const now = Date.now();
  if (snapshot && snapshot.shopId === shopId && snapshot.newest && now - snapshot.fullAt < FULL_EVERY_MS) {
    const current = snapshot;
    const changed = await readPages(shopId, new Date(current.newest - OVERLAP_MS).toISOString());
    changed.forEach(r => {
      if (r.is_active === false) current.rows.delete(r.barcode);
      else current.rows.set(r.barcode, r);
    });
    current.newest = newestOf(changed, current.newest);
    return current;
  }
  const rows = await readPages(shopId, null);
  snapshot = { shopId, rows: new Map(rows.map(r => [r.barcode, r])), fullAt: now, newest: newestOf(rows, 0) };
  return snapshot;
}

/** Copies, so the caller can add its own fields. Reads run one after another. */
export function readStockFigures(shopId) {
  const result = running.then(() => read(shopId));
  running = result.catch(() => {});
  return result.then(s => [...s.rows.values()].map(r => ({ ...r })));
}
