/**
 * Price and stock shown beside an item in the search box at the counter.
 *  - prices: lowest and highest selling price of the batches that can be sold (or of all
 *    batches when none is in stock);
 *  - stock: at the billing counter what is in the store, on the stock screens what is in the
 *    warehouse. Without a separate warehouse everything counts as the store.
 */
export function productSummary(item, { activeTab = 'checkout', isWarehouseDisabled = false } = {}) {
  const batches = (item?.batches || []).filter(b => b.is_active !== false);
  const sources = batches.length > 0 ? batches : [item || {}];
  const store = (s) => Number(s.stock_store || 0) + (isWarehouseDisabled ? Number(s.stock_warehouse || 0) : 0);
  const warehouse = (s) => (isWarehouseDisabled ? 0 : Number(s.stock_warehouse || 0));
  const sum = (fn) => Math.round(sources.reduce((t, s) => t + fn(s), 0) * 100) / 100;
  const usesWarehouse = activeTab !== 'checkout' && !isWarehouseDisabled;
  const here = usesWarehouse ? warehouse : store;

  const inStock = sources.filter(s => here(s) > 0);
  const prices = (inStock.length > 0 ? inStock : sources)
    .map(s => Number(s.selling_price ?? item?.price ?? 0))
    .filter(p => p > 0);
  return {
    minPrice: prices.length ? Math.min(...prices) : null,
    maxPrice: prices.length ? Math.max(...prices) : null,
    stock: sum(here),
    place: usesWarehouse ? 'warehouse' : 'store',
    // Worth saying only when the store is empty: the item can be brought over
    inWarehouse: usesWarehouse ? 0 : sum(warehouse),
  };
}
