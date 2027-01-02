// Very old bills recorded a screws charge in the bill total but not as a bill line. Those bills
// get a "Screws" line rebuilt from the gap between the total and the lines.
//
// A negotiated total is spread over the items with each price rounded to paise, so the lines can
// also fall a few paise short of the total. That gap is rounding, not screws: it must never turn
// into a "Screws ₹0.01" line.

export const isScrewLine = (it) => it?.barcode === 'SCREWS' || it?.name === 'Screws' || Boolean(it?.is_screw);

// The shop calls this charge "Hardware". It is still saved as "Screws" / barcode SCREWS, because
// the database writes that and older bills have it, so only the words on screen and paper change.
// Real items with "Screws" in their name are never touched.
const isHardwareCharge = (it) => it?.barcode === 'SCREWS' || Boolean(it?.is_screw)
  || (!it?.barcode && /^Screws( \(FREE\))?$/.test(it?.name || it?.item_name || ''));

/** The name to show for a bill line. */
export function lineName(it, fallback = 'Item') {
  if (!isHardwareCharge(it)) return it?.name || it?.item_name || fallback;
  const free = it.is_free || Number(it.free_amount) > 0 || /\(FREE\)$/.test(it.name || it.item_name || '');
  return free ? 'Hardware (FREE)' : 'Hardware';
}

/** The code to show for a bill line. */
export const lineCode = (barcode) => (barcode === 'SCREWS' ? 'HARDWARE' : barcode);

/** An audit log entry with the charge called Hardware, in its name, code and text. */
export function withHardwareWords(log) {
  const charge = log.barcode === 'SCREWS';
  let changes = log.changes;
  if (typeof changes === 'string') {
    changes = changes.replace(/free screws ₹/g, 'free hardware ₹');
    if (charge) changes = changes.replace(/\bof Screws\b/g, 'of Hardware');
    if (log.action_type === 'CART CLEARED') changes = changes.replace(/(— |, )Screws( \(FREE\))? ×/g, '$1Hardware$2 ×');
  }
  return { ...log, changes, barcode: lineCode(log.barcode), item_name: charge ? lineName(log) : log.item_name };
}

/** True when a search for this text should also find the hardware charge (saved as "Screws"). */
export const searchesHardware = (text) => {
  const t = String(text || '').trim().toLowerCase();
  return t.length >= 3 && 'hardware'.startsWith(t);
};

/** Rupees of unrecorded screws on an old bill, or 0. */
export function legacyScrewAmount(bill, lines = []) {
  const totalCents = Math.round(Number(bill?.total_amount || 0) * 100);
  if (!(totalCents > 0) || lines.some(isScrewLine)) return 0;
  let linesCents = 0;
  let units = 0;
  lines.forEach((it) => {
    const qty = Number(it.billable_quantity || it.quantity || 1);
    linesCents += Math.round(Number(it.price_at_sale || 0) * qty * 100);
    units += Math.abs(qty);
  });
  // Each unit price is rounded to the nearest paisa: at most half a paisa per unit
  const roundingCents = Math.ceil(units * 0.5) + 1;
  const gapCents = totalCents - linesCents;
  return gapCents > roundingCents ? gapCents / 100 : 0;
}

/** The bill's lines, plus a rebuilt "Screws" line when an old bill needs one. */
export function withLegacyScrews(bill, lines = [], extra = {}) {
  const amount = legacyScrewAmount(bill, lines);
  if (!amount) return lines;
  return [...lines, {
    id: `screw-legacy-${bill.id}`,
    bill_id: bill.id,
    barcode: 'SCREWS',
    name: 'Screws',
    quantity: 1,
    billable_quantity: 1,
    actual_quantity: 1,
    price_at_sale: amount,
    system_price: amount,
    selling_price: amount,
    profit: amount,
    cost_allocated: 0,
    unit: 'SET',
    is_screw: true,
    ...extra,
  }];
}
