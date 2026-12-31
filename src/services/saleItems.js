// What each sale contained, for the Sales list: read for the whole page of bills at once.
import { unitText } from '../utils';
import { readRows } from './secureRead';
import { withLegacyScrews, isScrewLine } from './legacyScrews';
import { looseGrams } from './looseItems';
import { weighedBarcodes, findLooseBarcodes } from './billReceipt';

const BILLS_PER_READ = 100; // bill ids go in the request address, which has a size limit
const ROWS_PER_READ = 1000; // the database returns at most this many rows at a time

async function readLines(billIds, shopId, owner) {
  const rows = [];
  for (let from = 0; ; from += ROWS_PER_READ) {
    const { data, error } = await readRows('bill_items', (q) => {
      let query = q.select('*').in('bill_id', billIds);
      if (shopId) query = query.eq('shop_id', shopId);
      return query.order('id').range(from, from + ROWS_PER_READ - 1);
    }, { owner });
    if (error) throw error;
    rows.push(...(data || []));
    if (!data || data.length < ROWS_PER_READ) return rows;
  }
}

/** { [billId]: lines } for these bills. A bill without lines gets an empty list. */
export async function fetchSaleItems(bills, { shopId, owner, legacyScrews = true } = {}) {
  const ids = bills.map(b => b.id);
  const parts = [];
  for (let i = 0; i < ids.length; i += BILLS_PER_READ) parts.push(ids.slice(i, i + BILLS_PER_READ));
  const rows = (await Promise.all(parts.map(part => readLines(part, shopId, owner)))).flat();
  const loose = new Set(await findLooseBarcodes(weighedBarcodes(rows)));

  const byBill = Object.fromEntries(ids.map(id => [id, []]));
  rows.forEach((row) => byBill[row.bill_id]?.push({ ...row, is_loose_item: loose.has(row.barcode) }));
  bills.forEach((bill) => {
    // Very old bills: their screws charge was only in the total
    if (legacyScrews && byBill[bill.id].length > 0) byBill[bill.id] = withLegacyScrews(bill, byBill[bill.id]);
  });
  return byBill;
}

const lineQty = (line) => Number(line.billable_quantity || line.quantity || 1);

/** "× 2" for pieces, "× 2.5 KG" for other units, "250 g" for loose items sold by weight. */
export function saleQuantity(line) {
  const quantity = Math.round(lineQty(line) * 1000) / 1000;
  const grams = looseGrams({ ...line, quantity });
  if (grams !== null) return `${grams} g`;
  const unit = String(line.unit || '').trim().toUpperCase();
  return /^(PCS?|PIECES?|NOS?|SET|)$/.test(unit) ? `× ${quantity}` : `× ${quantity} ${unitText(unit)}`;
}

/**
 * The items of one sale as [{ key, name, quantity }]: the same product on several lines counts
 * once, what was searched for comes first, then the highest amounts, with screws last.
 */
export function summariseSale(lines = [], searchText = '') {
  const products = new Map();
  lines.forEach((line) => {
    const name = line.name || (isScrewLine(line) ? 'Screws' : 'Item');
    const key = `${line.barcode || ''}|${name}|${line.unit || ''}`;
    const amount = lineQty(line) * Number(line.price_at_sale || 0);
    const seen = products.get(key);
    if (seen) {
      seen.line = { ...seen.line, billable_quantity: lineQty(seen.line) + lineQty(line) };
      seen.amount += amount;
    } else {
      products.set(key, { key, name, line, amount });
    }
  });
  const wanted = searchText.trim().toLowerCase();
  const rank = (p) => (wanted && p.name.toLowerCase().includes(wanted) ? 0 : isScrewLine(p.line) ? 2 : 1);
  return [...products.values()]
    .sort((a, b) => rank(a) - rank(b) || b.amount - a.amount)
    .map(({ key, name, line }) => ({ key, name, quantity: saleQuantity(line) }));
}
