// Loose items (nails, wire...) are stocked and priced per kg but sold in grams, and receipts show
// them that way. Used by the on-screen receipt and by direct thermal printing, so both agree.

const LOOSE_KG_UNITS = ['KG', 'KGS', 'GRAMS', 'GRAM', 'G', 'GM'];

/** The line is in a unit loose items are weighed in. */
export const isWeighed = (item) => LOOSE_KG_UNITS.includes(String(item?.unit || '').toUpperCase());

/** Grams sold on a loose line, or null when the line is not a loose item sold by weight. */
export const looseGrams = (item) => {
  if (!item?.is_loose_item || !isWeighed(item)) return null;
  return item.grams !== undefined ? item.grams : Math.round(Number(item.quantity) * 1000);
};

/** Price per gram from a price per kg: 80 -> "0.08", 85 -> "0.085". */
export const formatGramRate = (ratePerKg) => {
  const perGram = Number(ratePerKg || 0) / 1000;
  const threeDec = perGram.toFixed(3);
  return threeDec.endsWith('0') ? perGram.toFixed(2) : threeDec;
};

/** A loose item sold by weight: stocked in kg, typed in grams at the counter. */
export const isLooseByWeight = (item) => Boolean(item?.is_loose_item && isWeighed(item));
