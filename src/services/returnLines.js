// The "Screws" line rebuilt for a very old bill (its screws charge was only in the bill total).
// It is not a saved bill line, so it is refunded only by returning the whole bill.
export const isRebuiltScrews = (item) => String(item?.id || '').startsWith('screw-legacy-');
export const fullQty = (item) => Number(item.billable_quantity || item.actual_quantity || item.quantity);

export const isItemCuttable = (item) => {
  return Boolean(
    item?.is_cuttable === true ||
    item?.instance_barcode ||
    (item?.cut_length !== null && item?.cut_length !== undefined && Number(item?.cut_length) > 0)
  );
};
