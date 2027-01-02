import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup } from '@testing-library/react';

const h = vi.hoisted(() => ({ rows: [], reads: [], loose: [] }));
vi.mock('../services/secureRead', () => ({
  readRows: vi.fn(async (table, build) => {
    const call = { table };
    const q = {
      select: () => q, eq: () => q, order: () => q,
      in: (_c, ids) => { call.ids = ids; return q; },
      range: (from, to) => { call.from = from; call.to = to; return q; },
    };
    build(q);
    h.reads.push(call);
    return { data: h.rows.filter(r => call.ids.includes(r.bill_id)).slice(call.from, call.to + 1), error: h.error || null };
  }),
}));
vi.mock('../services/db', () => ({
  getInventoryItemByBarcode: vi.fn(async (barcode) => ({ barcode, is_loose_item: h.loose.includes(barcode) })),
}));

import { fetchSaleItems, summariseSale, saleQuantity } from '../services/saleItems';
import SaleContents from '../components/ledger/SaleContents';

const line = (over) => ({ id: over.name, bill_id: 'b1', barcode: over.name, unit: 'PCS', quantity: 1, price_at_sale: 10, ...over });

beforeEach(() => { h.rows = []; h.reads = []; h.loose = []; h.error = null; });
afterEach(cleanup);

describe('reading the items of the listed sales', () => {
  it('reads many bills together, and every line past the 1,000-row limit', async () => {
    const bills = Array.from({ length: 150 }, (_, i) => ({ id: `b${i}`, total_amount: 10 }));
    h.rows = Array.from({ length: 1500 }, (_, i) => line({ name: `Item ${i}`, bill_id: 'b1', price_at_sale: 0 }));
    const items = await fetchSaleItems(bills, { shopId: 's' });
    expect(items.b1.filter(l => l.name !== 'Screws')).toHaveLength(1500);
    expect(items.b149).toEqual([]);
    expect(h.reads).toHaveLength(3); // two groups of bills, one of them with a second page
  });
  it('reports a failed read', async () => {
    h.error = { message: 'down' };
    await expect(fetchSaleItems([{ id: 'b1' }])).rejects.toEqual({ message: 'down' });
  });
  it('knows loose items, which are shown in grams', async () => {
    h.loose = ['Nails'];
    h.rows = [line({ name: 'Nails', unit: 'KG', quantity: 0.25, price_at_sale: 80 }), line({ name: 'Cement', unit: 'KG', quantity: 2 })];
    const items = await fetchSaleItems([{ id: 'b1', total_amount: 40 }]);
    expect(items.b1.map(saleQuantity)).toEqual(['250 g', '× 2 kg']);
  });
});

describe('summary of a sale', () => {
  const lines = [
    line({ name: 'Screws', barcode: 'SCREWS', price_at_sale: 900 }),
    line({ name: 'Hinge', id: 'x1', quantity: 2 }),
    line({ name: 'Hinge', id: 'x2', quantity: 3 }),
    line({ name: 'Fevicol', price_at_sale: 200 }),
    line({ name: 'Tower Bolt', price_at_sale: 5 }),
  ];
  const text = (search) => summariseSale(lines, search).map(i => `${i.name} ${i.quantity}`);
  it('joins the same product, puts the highest amounts first and screws last', () => {
    expect(text()).toEqual(['Fevicol × 1', 'Hinge × 5', 'Tower Bolt × 1', 'Hardware × 1']);
  });
  it('puts the item searched for first', () => {
    expect(text('tower')[0]).toBe('Tower Bolt × 1');
  });
});

describe('a sale in the list', () => {
  const lines = ['A', 'B', 'C', 'D'].map((name, i) => line({ name, price_at_sale: 100 - i }));
  it('shows the customer, two items and how many more', () => {
    render(<SaleContents bill={{ customer_name: 'Ramesh', customer_phone: '9800000010' }} lines={lines} />);
    ['Ramesh', '9800000010', 'A', 'B', '+2 more'].forEach(t => expect(screen.getByText(t)).toBeInTheDocument());
    expect(screen.queryByText('C')).toBeNull();
  });
  it('says so when the items could not be read, and keeps the customer', () => {
    render(<SaleContents bill={{ customer_name: 'Ramesh' }} failed />);
    expect(screen.getByText('Ramesh')).toBeInTheDocument();
    expect(screen.getByText(/Items didn’t load/)).toBeInTheDocument();
  });
  it('shows a placeholder while loading', () => {
    render(<SaleContents bill={{}} isLoading />);
    expect(screen.getByRole('status', { name: 'Loading items' })).toBeInTheDocument();
  });
});
