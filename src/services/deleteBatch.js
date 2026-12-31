import { supabase } from '../supabaseClient';
import { getPerformedBy } from '../utils';
import { getInventoryItemByBarcode, saveInventoryBatch } from './db';

/** The product's cached copy without one batch (used for this device's copy and the screen). */
export const withoutBatch = (item, batchId) => (item ? {
  ...item,
  batches: (item.batches || []).filter(b => b.batch_id !== batchId && b.is_active !== false),
} : item);

/**
 * Deletes one batch of a product, records how much stock went with it, and updates this
 * device's copy. Throws when the database refuses.
 */
export async function deleteBatch({ item, batch, batchId, shopId, unit }) {
  const mine = (q) => (shopId ? q.eq('shop_id', shopId) : q);

  let deleted = false;
  try {
    const { error } = await mine(supabase.from('inventory_batches').delete().eq('batch_id', batchId));
    deleted = !error;
  } catch (e) {
    console.warn('Batch could not be removed, hiding it instead', e);
  }
  if (!deleted) {
    // Still referenced elsewhere: hide it, and leave no stock on a batch nobody can see
    const { error } = await mine(supabase
      .from('inventory_batches')
      .update({ is_active: false, stock_store: 0, stock_warehouse: 0 })
      .eq('batch_id', batchId));
    if (error) throw error;
  }

  // Other devices pick the change up through the product's updated_at
  if (item?.barcode) {
    try {
      await mine(supabase.from('product_master').update({ updated_at: new Date().toISOString() }).eq('barcode', item.barcode));
    } catch { /* the next full sync catches it */ }
  }

  const removed = Number(batch?.stock_store || 0) + Number(batch?.stock_warehouse || 0);
  try {
    await supabase.from('audit_logs').insert([{
      shop_id: shopId,
      action_type: 'DELETE',
      barcode: item?.barcode || 'Unknown',
      item_name: item?.name || 'Unknown Item',
      changes: `Deleted Batch #${batch?.batch_number || 1}${removed > 0 ? ` (removed ${removed} ${unit || item?.unit || 'PCS'} stock)` : ''}`,
      performed_by: getPerformedBy(),
    }]);
  } catch (e) {
    console.error('Failed to log batch deletion', e);
  }

  try {
    const localItem = item?.barcode ? await getInventoryItemByBarcode(item.barcode) : null;
    if (localItem?.batches) await saveInventoryBatch([withoutBatch(localItem, batchId)]);
  } catch (e) {
    console.error('Failed to update this device after deleting a batch', e);
  }
}
