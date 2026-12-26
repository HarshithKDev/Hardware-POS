// Turns a saved bill and its lines into what ReceiptTemplate and the thermal printer expect,
// so an old bill can be printed again.
import { billLabel } from '../utils';
import { getInventoryItemByBarcode } from './db';
import { isScrewLine } from './legacyScrews';

/** Units a loose item is weighed in; receipts show these in grams. */
export const LOOSE_KG_UNITS = ['KG', 'KGS', 'GRAMS', 'GRAM', 'G', 'GM'];
const isWeighed = (line) => LOOSE_KG_UNITS.includes(String(line?.unit || '').toUpperCase());

/** Barcodes on a bill that may be loose items (only the item itself says so, not the bill). */
export const weighedBarcodes = (lines = []) =>
  [...new Set(lines.filter(l => l.barcode && isWeighed(l)).map(l => l.barcode))];

/** Which of these barcodes are loose items. One that can't be looked up counts as not loose (shown in kg). */
export async function findLooseBarcodes(barcodes) {
  const found = await Promise.all(barcodes.map(async (barcode) => {
    try {
      return (await getInventoryItemByBarcode(barcode))?.is_loose_item ? barcode : null;
    } catch {
      return null;
    }
  }));
  return found.filter(Boolean);
}

export function billToReceipt(bill, lines = [], looseBarcodes = []) {
  const items = lines.map((it) => {
    const isScrew = isScrewLine(it) || it.barcode === 'SCREWS';
    const quantity = Number(it.billable_quantity || it.quantity || 1);
    const finalRate = Number(it.price_at_sale || 0);
    return {
      barcode: it.barcode,
      name: it.name || (isScrew ? 'Screws' : 'Item'),
      unit: it.unit,
      quantity,
      finalRate,
      mrp: Number(it.selling_price || it.system_price || finalRate),
      lineTotal: finalRate * quantity,
      is_loose_item: isWeighed(it) && looseBarcodes.includes(it.barcode),
      is_screw: isScrew,
      is_free: isScrew && finalRate === 0,
    };
  });
  const total = Math.round(Number(bill.total_amount || 0) * 100) / 100;
  const linesTotal = Math.round(items.reduce((sum, i) => sum + i.lineTotal, 0) * 100) / 100;
  const roundOff = Math.round((total - linesTotal) * 100) / 100;
  return {
    type: 'checkout',
    id: billLabel(bill),
    items,
    total,
    roundOff: Math.abs(roundOff) >= 0.01 ? roundOff : 0,
    date: bill.created_at,
    paymentMethod: bill.payment_method || 'CASH',
    cashAmount: Number(bill.cash_amount || 0),
    upiAmount: Number(bill.upi_amount || 0),
    customerName: bill.customer_name || null,
    customerPhone: bill.customer_phone || null,
  };
}
