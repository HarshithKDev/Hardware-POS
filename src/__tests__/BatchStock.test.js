import { describe, it, expect } from 'vitest';
import { stockBatches, hasBatchBreakdown, hasBatchCard } from '../services/batchStock';

const item = {
  barcode: '1306', price: 450, unit: 'PCS',
  inventory_batches: [
    { batch_id: 'b2', batch_number: 2, selling_price: 480, stock_store: 1, stock_warehouse: 0, is_active: true },
    { batch_id: 'b1', batch_number: 1, selling_price: null, stock_store: 1, stock_warehouse: 3, is_active: true },
    { batch_id: 'b3', batch_number: 3, selling_price: 500, stock_store: 9, is_active: false },
  ],
};

describe('stockBatches (low stock batch breakdown)', () => {
  it('lists active batches oldest first with their quantity and MRP', () => {
    expect(stockBatches(item, 'stock_store').map(({ label, qty, mrp }) => ({ label, qty, mrp }))).toEqual([
      { label: '#1306-01', qty: 1, mrp: 450 }, // no batch MRP: the product price
      { label: '#1306-02', qty: 1, mrp: 480 },
    ]);
    expect(stockBatches(item, 'stock_warehouse').map(r => r.qty)).toEqual([3, 0]);
  });

  it('only offers a breakdown for products in more than one batch', () => {
    expect(hasBatchBreakdown(item, 'stock_store')).toBe(true);
    expect(hasBatchBreakdown({ ...item, inventory_batches: [item.inventory_batches[0]] }, 'stock_store')).toBe(false);
    expect(hasBatchBreakdown({ barcode: 'x', stock_store: 2 }, 'stock_store')).toBe(false);
  });

  it('gives every product with a batch a hover card, even a single batch', () => {
    expect(hasBatchCard({ ...item, inventory_batches: [item.inventory_batches[0]] }, 'stock_store')).toBe(true);
    expect(hasBatchCard({ barcode: 'x', stock_store: 2 }, 'stock_store')).toBe(false);
  });
});
