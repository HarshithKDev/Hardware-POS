/**
 * The active batches of a product with what is left of each in one place (store or
 * warehouse) and each batch's MRP, oldest batch first.
 * @param {object} item  product with `inventory_batches` (server) or `batches` (this device)
 * @param {'stock_store'|'stock_warehouse'} field
 */
export function stockBatches(item, field) {
  const batches = (item?.inventory_batches || item?.batches || []).filter(b => b && b.is_active !== false);
  return batches
    .map((b, i) => {
      const no = Number(b.batch_number) || i + 1;
      return {
        key: b.batch_id || b.id || `${no}-${i}`,
        no,
        label: `${item.barcode}-${String(no).padStart(2, '0')}`,
        qty: Number(b[field] || 0),
        mrp: Number(b.selling_price ?? item.price ?? 0),
      };
    })
    .sort((a, b) => a.no - b.no);
}

/** Products kept in more than one batch (they get the "N batches" hint and the phone list). */
export const hasBatchBreakdown = (item, field) => stockBatches(item, field).length > 1;

/** Products with at least one batch get the hover card (a single batch still shows its MRP). */
export const hasBatchCard = (item, field) => stockBatches(item, field).length > 0;

/**
 * Tidies a product read from this device. Its stock is the sum of its active batches: that is what
 * is sold from and received into, and the product's own total can be out of date. Extra spaces
 * around its name are dropped (they also put the item at the wrong place in A–Z order).
 */
export function tidyProduct(item) {
  if (!item) return item;
  const active = (item.batches || []).filter(b => b && b.is_active !== false);
  if (active.length > 0) {
    for (const field of ['stock_store', 'stock_warehouse']) {
      if (active.some(b => b[field] === undefined)) continue; // not loaded
      item[field] = Math.round(active.reduce((sum, b) => sum + (Number(b[field]) || 0), 0) * 10000) / 10000;
    }
  }
  if (typeof item.name === 'string') item.name = cleanName(item.name);
  return item;
}

/** A name as it is saved and shown: no spaces at the ends, single spaces inside. */
export const cleanName = (name) => String(name || '').trim().replace(/\s+/g, ' ');
