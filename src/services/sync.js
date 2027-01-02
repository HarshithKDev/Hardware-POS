import { supabase } from '../supabaseClient';
import { formatINR } from '../utils';
import { 
  saveInventoryBatch, 
  getOfflineQueue, 
  deleteOfflineTransaction,
  setSyncStatus,
  getSyncStatus,
  markTransactionFailed,
  deleteOrphanedInventory,
  getLocalInventoryCount,
  deleteInventoryItemByBarcode,
  markTransactionSubmitting,
  requeueTransaction,
  isLocalCatalogPartial,
  clearLocalCatalogPartial,
} from './db';
import { finalizeBillMetadata, getPendingBillPatchCount, flushPendingBillPatches, buildScrewRow } from './billFinalize';
import { beginCriticalWork } from './busyGuard';
import { routeReceivedStockToStore } from './atomicStock';
import { processSaleAtomic, saleArgsFromPayload } from './posRpc';
import { POS_EVENT } from './posEvents';
import { readStoredSession } from './authSession';
import { forgetLive, trackLive } from './liveConnection';
import { forgetStockFigures } from './stockFigures';
import { fetchAllRows } from './fetchAll';
import { uploadPendingExpenses } from './expenses';

/**
 * Nothing to sync without a signed-in login on this device. A copy of the app left open after
 * its sign-in ended used to keep asking the database every minute as a signed-out visitor,
 * which the database refuses (logged as errors: "permission denied", "invalid column for filter").
 */
const hasSignedInLogin = () => {
  const key = supabase?.auth?.storageKey;
  if (!key) return true; // no real client (tests): don't block
  return Boolean(readStoredSession(key));
};

const PAGE_SIZE = 500;
const BATCH_CHUNK_SIZE = 200;
const CLOCK_SKEW_BUFFER_MS = 30000; // 30-second safety margin for clock drift / query execution overlap

/**
 * Syncs inventory to the local IndexedDB using an intelligent Delta/Incremental approach.
 * If local DB is populated and last_sync is recorded, it only downloads products modified
 * since the last sync (updated_at > last_sync_time - 30s), reducing network egress by >95%.
 *
 * @param {string} userRole - 'owner' or 'worker'
 * @param {object} options - { forceFull: boolean }
 */
const FULL_SYNC_INTERVAL_MS = 6 * 60 * 60 * 1000; // safety net: full refresh every 6 hours

// Only one inventory sync runs at a time. Calls made while one is running are merged into a
// single follow-up run (previously every realtime event started its own parallel sync).
let activeSync = null;
let queuedSync = null;

export const syncInventoryToLocal = (userRole = 'worker', options = {}) => {
  if (!activeSync) {
    activeSync = runInventorySync(userRole, options).finally(() => { activeSync = null; });
    return activeSync;
  }
  if (!queuedSync) {
    const q = { userRole, forceFull: Boolean(options.forceFull) };
    q.promise = activeSync.catch(() => {}).then(() => {
      queuedSync = null;
      return syncInventoryToLocal(q.userRole, { forceFull: q.forceFull });
    });
    queuedSync = q;
  } else {
    queuedSync.userRole = userRole;
    if (options.forceFull) queuedSync.forceFull = true;
  }
  return queuedSync.promise;
};

// Debounced sync for bursty triggers (realtime DB events, peer-terminal broadcasts).
// Waits for a burst to settle, but never longer than 3 s after its first change.
let debouncedSyncTimer = null;
let debouncedSyncSince = 0;
const MAX_SYNC_WAIT_MS = 3000;
export const requestInventorySync = (userRole, delayMs = 1000) => {
  const now = Date.now();
  if (debouncedSyncTimer) clearTimeout(debouncedSyncTimer);
  else debouncedSyncSince = now;
  debouncedSyncTimer = setTimeout(async () => {
    debouncedSyncTimer = null;
    try {
      await syncInventoryToLocal(userRole || currentRole);
    } catch (e) {
      console.warn('[Sync] Debounced sync warning:', e?.message);
    }
  }, Math.max(0, Math.min(delayMs, debouncedSyncSince + MAX_SYNC_WAIT_MS - now)));
};

const runInventorySync = async (userRole = 'worker', options = {}) => {
  if (!hasSignedInLogin()) return;
  const { forceFull = false } = options;
  // Use the time the sync STARTED as the next watermark: anything changed while a long
  // (full) sync was downloading is then picked up by the next delta sync.
  const syncStartedAt = new Date().toISOString();
  const currentShopId = localStorage.getItem('shop_id');
  const isOwner = userRole === 'owner';
  const tableName = isOwner ? 'product_master' : 'product_master_public';
  const syncKey = `inventory_sync_${currentShopId || 'global'}_${userRole}`;

  try {
    // (No separate connectivity ping: the change check below fails the same way when offline,
    // so the ping only doubled the requests every device made each minute.)
    // Check previous sync status and local inventory count
    const prevStatus = await getSyncStatus(syncKey);
    const localCount = await getLocalInventoryCount(currentShopId);

    // Force one full sync if owner previously synced from public views (missing cost_price/purchase_cost)
    const needsCostBackfill = isOwner && prevStatus?.synced_with_cost !== true;

    // Delta sync is activated when:
    // - Not forced to perform a full sync
    // - Owner has already synced full cost fields (or worker role)
    // - A valid previous last_sync timestamp exists
    // - Local IndexedDB already contains products
    const fullSyncDue = !prevStatus?.last_full_sync
      || (Date.now() - Date.parse(prevStatus.last_full_sync)) > FULL_SYNC_INTERVAL_MS;
    // A catalog filled with only the quick first page (cold start) must be completed by a full sync
    const catalogPartial = isLocalCatalogPartial();
    const isDelta = !forceFull && !needsCostBackfill && !fullSyncDue && !catalogPartial && Boolean(prevStatus?.last_sync) && localCount > 0;

    await setSyncStatus(syncKey, { 
      status: 'syncing', 
      last_sync: prevStatus?.last_sync || null,
      last_full_sync: prevStatus?.last_full_sync || null,
      mode: isDelta ? 'delta' : 'full',
      synced_with_cost: Boolean(prevStatus?.synced_with_cost)
    });

    let usedCostTables = false;
    if (isDelta) {
      try {
        const res = await performDeltaSync({
          tableName,
          userRole,
          currentShopId,
          lastSync: prevStatus.last_sync
        });
        usedCostTables = Boolean(res?.usedCostTables);
      } catch (deltaErr) {
        // Fallback to full sync if updated_at column doesn't exist yet (PostgreSQL error 42703)
        if (deltaErr.code === '42703' || deltaErr.message?.includes('updated_at')) {
          console.warn('[Sync] Database updated_at column not available yet. Falling back to full sync.');
          const res = await performFullSync({ tableName, userRole, currentShopId });
          usedCostTables = Boolean(res?.usedCostTables);
        } else {
          throw deltaErr;
        }
      }
    } else {
      const res = await performFullSync({ tableName, userRole, currentShopId });
      usedCostTables = Boolean(res?.usedCostTables);
    }

    if (!isDelta) clearLocalCatalogPartial();

    const completedAt = new Date().toISOString();
    await setSyncStatus(syncKey, { 
      status: 'idle', 
      last_sync: syncStartedAt,
      last_full_sync: isDelta ? (prevStatus?.last_full_sync || null) : syncStartedAt,
      last_mode: isDelta ? 'delta' : 'full',
      synced_with_cost: isOwner ? (usedCostTables || Boolean(prevStatus?.synced_with_cost)) : false,
      error: null 
    });

    // A staff sync writes the catalog WITHOUT cost prices into this device's shared local
    // database. Make the owner's next sync on this device a full one so costs come back.
    if (!isOwner) {
      try {
        const ownerKey = `inventory_sync_${currentShopId || 'global'}_owner`;
        const ownerStatus = await getSyncStatus(ownerKey);
        if (ownerStatus?.synced_with_cost) {
          await setSyncStatus(ownerKey, { ...ownerStatus, synced_with_cost: false });
        }
      } catch (e) {
        console.warn('[Sync] Could not flag owner cost refresh:', e?.message);
      }
    }

    window.dispatchEvent(new CustomEvent('inventory_sync_complete', { 
      detail: { mode: isDelta ? 'delta' : 'full', timestamp: completedAt } 
    }));

    console.log(`[Sync] Inventory successfully synced (${isDelta ? 'Delta' : 'Full'} mode).`);
  } catch (err) {
    console.error('Failed to sync inventory to local DB:', err.message);
    const prevStatus = await getSyncStatus(syncKey);
    await setSyncStatus(syncKey, { 
      status: 'error', 
      error: err.message, 
      last_sync: prevStatus?.last_sync || null,
      last_full_sync: prevStatus?.last_full_sync || null,
      synced_with_cost: Boolean(prevStatus?.synced_with_cost)
    });
  }
};

/**
 * Fetches active batches for barcodes, using full inventory_batches for owners
 * (preserving purchase_cost) and falling back to inventory_batches_public if restricted.
 */
async function fetchBatchesForBarcodes({ barcodes, currentShopId, allowCost }) {
  const allBatches = [];
  let usedCostTable = allowCost;

  for (let i = 0; i < barcodes.length; i += BATCH_CHUNK_SIZE) {
    const slice = barcodes.slice(i, i + BATCH_CHUNK_SIZE);
    const batchTable = usedCostTable ? 'inventory_batches' : 'inventory_batches_public';
    const readBatches = (table) => fetchAllRows(() => {
      let q = supabase.from(table).select('*').in('barcode', slice).eq('is_active', true);
      if (currentShopId) q = q.eq('shop_id', currentShopId);
      return q.order('batch_id');
    });
    let { data: batches, error: batchError } = await readBatches(batchTable);

    if (batchTable === 'inventory_batches' && (batchError || !batches || batches.length === 0)) {
      const pubRes = await readBatches('inventory_batches_public');
      if (!pubRes.error && pubRes.data && pubRes.data.length > 0) {
        batches = pubRes.data;
        batchError = null;
        usedCostTable = false;
      }
    }

    if (batchError) throw batchError;
    if (batches) allBatches.push(...batches);
  }

  return { batches: allBatches, usedCostTable };
}

/**
 * Downloads only products modified since `lastSync` and merges them into IndexedDB.
 */
async function performDeltaSync({ tableName, userRole, currentShopId, lastSync }) {
  const lastSyncDate = new Date(lastSync);
  const effectiveTimestamp = new Date(Math.max(0, lastSyncDate.getTime() - CLOCK_SKEW_BUFFER_MS)).toISOString();

  let effectiveTable = tableName;
  // Everything changed since the buffered previous sync, in pages: one answer holds at most
  // 1,000 products, and a bulk edit can change more than that
  const readChanged = (table) => fetchAllRows(() => {
    let q = supabase.from(table).select('*');
    if (currentShopId) q = q.eq('shop_id', currentShopId);
    return q.gt('updated_at', effectiveTimestamp).order('barcode');
  });

  let { data: changedProducts, error: prodError } = await readChanged(effectiveTable);

  // Fall back to the public view only if the owner table could not be read. (It also retried
  // whenever nothing had changed - nearly every minute - doubling the owner's requests.)
  if (prodError && effectiveTable === 'product_master') {
    const fallbackRes = await readChanged('product_master_public');
    if (!fallbackRes.error && fallbackRes.data && fallbackRes.data.length > 0) {
      effectiveTable = 'product_master_public';
      changedProducts = fallbackRes.data;
      prodError = null;
    }
  }

  if (prodError) throw prodError;

  if (!changedProducts || changedProducts.length === 0) {
    console.log('[Delta Sync] Everything is up to date (0 products modified). 0 KB transferred.');
    return { usedCostTables: effectiveTable === 'product_master' };
  }

  console.log(`[Delta Sync] Fetched ${changedProducts.length} updated product(s) since ${effectiveTimestamp}.`);

  const activeProducts = [];
  const deactivatedBarcodes = [];

  changedProducts.forEach(p => {
    if (p.is_active === false) {
      deactivatedBarcodes.push(p.barcode);
      if (userRole === 'owner') {
        // Owner preserves deactivated items locally for Recycle Bin management
        activeProducts.push(p);
      }
    } else {
      activeProducts.push(p);
    }
  });

  // For non-owners, remove deactivated items from local IndexedDB
  if (userRole !== 'owner' && deactivatedBarcodes.length > 0) {
    for (const barcode of deactivatedBarcodes) {
      await deleteInventoryItemByBarcode(barcode, currentShopId);
    }
  }

  let usedCostTables = effectiveTable === 'product_master';

  // Fetch batches only for active modified products
  if (activeProducts.length > 0) {
    const barcodes = activeProducts.map(p => p.barcode);
    const { batches: allBatches, usedCostTable } = await fetchBatchesForBarcodes({
      barcodes,
      currentShopId,
      allowCost: effectiveTable === 'product_master'
    });
    usedCostTables = usedCostTables && usedCostTable;

    const batchesByBarcode = {};
    allBatches.forEach(b => {
      if (b.is_active === false) return;
      if (!batchesByBarcode[b.barcode]) batchesByBarcode[b.barcode] = [];
      batchesByBarcode[b.barcode].push(b);
    });

    const mergedProducts = activeProducts.map(p => ({
      ...p,
      batches: batchesByBarcode[p.barcode] || []
    }));

    // Upsert into local IndexedDB without deleting the rest of the catalog
    await saveInventoryBatch(mergedProducts);
  }

  return { usedCostTables };
}

/**
 * Downloads the complete catalog in paginated chunks and prunes orphaned items.
 */
async function performFullSync({ tableName, userRole, currentShopId }) {
  console.log('[Full Sync] Downloading full product catalog...');
  let effectiveTable = tableName;
  let offset = 0;
  let hasMore = true;
  const syncedBarcodes = new Set();
  let usedCostTables = effectiveTable === 'product_master';

  while (hasMore) {
    let prodQuery = supabase.from(effectiveTable).select('*');
    if (userRole !== 'owner') {
      prodQuery = prodQuery.eq('is_active', true);
    }
    if (currentShopId) {
      prodQuery = prodQuery.eq('shop_id', currentShopId);
    }
    let { data: products, error: prodError } = await prodQuery.order('barcode').range(offset, offset + PAGE_SIZE - 1);
    
    // Fallback to public view if raw table is restricted by RLS
    if ((!products || products.length === 0 || prodError) && effectiveTable === 'product_master' && offset === 0) {
      let pubQuery = supabase.from('product_master_public').select('*');
      if (currentShopId) {
        pubQuery = pubQuery.eq('shop_id', currentShopId);
      }
      const pubRes = await pubQuery.order('barcode').range(offset, offset + PAGE_SIZE - 1);
      if (!pubRes.error && pubRes.data && pubRes.data.length > 0) {
        effectiveTable = 'product_master_public';
        usedCostTables = false;
        products = pubRes.data;
        prodError = null;
      }
    }
    if (prodError) throw prodError;

    if (products && products.length > 0) {
      const barcodes = products.map(p => p.barcode);
      const { batches, usedCostTable } = await fetchBatchesForBarcodes({
        barcodes,
        currentShopId,
        allowCost: effectiveTable === 'product_master'
      });
      if (!usedCostTable) {
        usedCostTables = false;
      }

      const batchesByBarcode = {};
      if (batches) {
        batches.forEach(b => {
          if (b.is_active === false) return;
          if (!batchesByBarcode[b.barcode]) batchesByBarcode[b.barcode] = [];
          batchesByBarcode[b.barcode].push(b);
        });
      }

      const mergedProducts = products.map(p => ({
        ...p,
        batches: batchesByBarcode[p.barcode] || []
      }));

      await saveInventoryBatch(mergedProducts);
      mergedProducts.forEach(item => syncedBarcodes.add(item.barcode));

      offset += PAGE_SIZE;
      if (products.length < PAGE_SIZE) {
        hasMore = false;
      }
    } else {
      hasMore = false;
    }
  }

  // Cleanup items that were deleted or deactivated remotely (ONLY in Full Sync!)
  if (syncedBarcodes.size > 0) {
    await deleteOrphanedInventory(syncedBarcodes);
  }
  console.log(`[Full Sync] Completed successfully. Synced ${syncedBarcodes.size} items.`);
  return { usedCostTables };
}

// Only one flush may run at a time. Without this, startup + 60s interval + focus +
// "online" events could all flush the same queued sale concurrently → duplicate bills.
let flushInFlight = null;
const FLUSH_LOCK_NAME = 'hardware-pos-offline-queue-flush';

const MAX_AUTO_RETRIES = 5;

const UNCERTAIN_SYNC_MESSAGE =
  'Sync was interrupted while sending this sale, so it may already be recorded. ' +
  'Check the Sales ledger for this sale before pressing Retry, otherwise it could be billed twice.';

export const flushOfflineQueue = (userRole = 'worker') => {
  if (flushInFlight) return flushInFlight;
  // Queued sales wait (they are not marked failed) until someone is signed in again
  if (!hasSignedInLogin()) return Promise.resolve();
  flushInFlight = (async () => {
    const endCriticalWork = beginCriticalWork(); // holds back app auto-update reloads
    try {
      // Cross-tab lock: if another tab/window of the POS is already flushing, skip this round.
      let reachable = true;
      if (typeof navigator !== 'undefined' && navigator.locks?.request) {
        await navigator.locks.request(FLUSH_LOCK_NAME, { ifAvailable: true }, async (lock) => {
          if (!lock) return; // another tab is flushing right now
          reachable = await flushOfflineQueueUnlocked();
        });
      } else {
        reachable = await flushOfflineQueueUnlocked();
      }
      if (!reachable) return; // Offline, skip inventory sync (same as before)
      await uploadPendingExpenses(localStorage.getItem('shop_id'));
      // Trigger consolidated delta sync after flushing queue
      await syncInventoryToLocal(userRole);
    } catch (err) {
      console.error('Failed to flush offline queue:', err);
    } finally {
      endCriticalWork();
      flushInFlight = null;
    }
  })();
  return flushInFlight;
};

// A sale that fails to sync used to be visible only on the device that made it. Also
// record it in the shop's audit log so the owner sees it from any device. Best effort.
async function reportFailedSync(tx, message) {
  try {
    const itemCount = Array.isArray(tx.p_items) ? tx.p_items.length : 0;
    const amount = Number(tx.p_cash_amount || 0) + Number(tx.p_upi_amount || 0);
    await supabase.from('audit_logs').insert([{
      shop_id: tx.shop_id || localStorage.getItem('shop_id'),
      action_type: 'SYNC_FAILED',
      barcode: 'SYNC', // audit_logs.barcode is NOT NULL
      item_name: `Offline ${String(tx.p_action || 'SALE').toLowerCase()} (${itemCount} item${itemCount === 1 ? '' : 's'}${amount > 0 ? `, Rs.${formatINR(amount, 2)}` : ''})`,
      changes: `Queued ${tx.queued_at || ''} on another device could not be synced: ${message}. Check Failed Syncs on that device.`,
      performed_by: tx.p_cashier_name || 'System'
    }]);
  } catch (e) {
    console.warn('[Sync] Could not record failed sync in audit log:', e?.message);
  }
}

async function flushOfflineQueueUnlocked() {
  const currentShopId = localStorage.getItem('shop_id');
  // Runs every minute on every device: nothing waiting to be sent, nothing to ask the server
  const queue = (await getOfflineQueue(currentShopId)) || [];
  const waiting = queue.some(t => !t.status || t.status === 'pending' || t.status === 'submitting');
  if (!waiting && getPendingBillPatchCount() === 0) return true;

  const tableName = 'product_master_public';
  let pingQuery = supabase.from(tableName).select('barcode');
  if (currentShopId) {
    pingQuery = pingQuery.eq('shop_id', currentShopId);
  }
  const { error: pingError } = await pingQuery.limit(1);
  if (pingError) return false; // Offline, abort flush

  // Retry any bill payment-details updates that failed earlier
  try {
    await flushPendingBillPatches();
  } catch (e) {
    console.warn('[Sync] Pending bill patch flush warning:', e?.message);
  }

  // A sale left in "submitting" means a previous flush was cut off mid-request
  // (tab closed, crash, reload). If it carries a checkout reference, the database can
  // tell whether it was already saved, so it is safe to resend through the one-call
  // function. Without a reference (or before the database update) it goes to Failed
  // Syncs for a person to check, as before.
  const interrupted = [];
  for (const tx of queue.filter(t => t.status === 'submitting')) {
    if (tx.client_ref) {
      interrupted.push({ ...tx, _interrupted: true });
    } else {
      await markTransactionFailed(tx.id, UNCERTAIN_SYNC_MESSAGE);
      await reportFailedSync(tx, 'sync was interrupted; may already be recorded');
    }
  }

  const pending = [...interrupted, ...queue.filter(tx => !tx.status || tx.status === 'pending')];
  if (pending.length === 0) return true;

  console.log(`Attempting to flush ${pending.length} offline transactions...`);
  window.dispatchEvent(new CustomEvent('queue_sync_start', { detail: { count: pending.length } }));

  try {
    for (const tx of pending) {
      // Claim it; if its state changed since we read the queue, skip it.
      // (interrupted sales are already 'submitting' and we hold the flush lock)
      if (!tx._interrupted) {
        const claimed = await markTransactionSubmitting(tx.id);
        if (!claimed) continue;
      }

      let saved = false;       // the server has this sale
      let usedOldPath = false; // sent through the older functions, which cannot spot a repeat
      try {
        let usedAtomic = false;
        let triedAtomic = false;
        let rpcResult = null;
        if (tx.client_ref) {
          // One call: stock, bill, payment, customer, screws, showroom status, receipt
          // location. A sale already saved under this reference is not saved again.
          const atomic = await processSaleAtomic(saleArgsFromPayload(tx));
          if (!atomic.unavailable) {
            triedAtomic = true;
            rpcResult = { data: atomic.data, error: atomic.error };
            usedAtomic = !atomic.error;
          } else if (tx._interrupted) {
            await markTransactionFailed(tx.id, UNCERTAIN_SYNC_MESSAGE);
            await reportFailedSync(tx, 'sync was interrupted; may already be recorded');
            continue;
          }
        }

        if (!rpcResult) {
          usedOldPath = true;
          const rpcPayload = {
            p_action: tx.p_action,
            p_location: tx.p_location,
            p_cashier_name: tx.p_cashier_name,
            p_items: tx.p_items
          };
          // Use process_pos_transaction_unsafe matching WorkerTerminal checkout, with graceful fallback
          rpcResult = await supabase.rpc('process_pos_transaction_unsafe', rpcPayload);
          if (rpcResult.error && rpcResult.error.message?.includes('process_pos_transaction_unsafe') && rpcResult.error.message?.includes('does not exist')) {
            rpcResult = await supabase.rpc('process_pos_transaction', rpcPayload);
          }
        }

        const { data, error } = rpcResult;

        if (error) {
          console.error(`Failed to sync transaction ${tx.id}:`, error);
          const isNetwork = /fetch|network|timeout/i.test(error.message || '');
          if (isNetwork && triedAtomic) {
            // Safe to retry: the database recognises this sale's reference
            await requeueTransaction(tx.id);
            continue;
          }
          await markTransactionFailed(tx.id, isNetwork ? `${UNCERTAIN_SYNC_MESSAGE} (${error.message})` : error.message);
          await reportFailedSync(tx, error.message);
          continue;
        }

        // The sale is recorded on the server: remove it from the queue FIRST so nothing can resend it.
        saved = true;
        await deleteOfflineTransaction(tx.id);
        console.log(`Successfully synced offline transaction ${tx.id}`);

        // The one-call function already saved payment details, screws, showroom status and
        // put warehouse-disabled receipts into the store: nothing more to do.
        if (usedAtomic) continue;
        // Receipts queued while the warehouse was disabled (location 'Store') must end up in
        // store stock, exactly like a live receipt does.
        if (tx.p_action === 'RECEIVE' && tx.p_location === 'Store') {
          try {
            await routeReceivedStockToStore({
              shopId: tx.shop_id || currentShopId,
              entries: (tx.p_items || []).map(i => ({
                barcode: i.barcode,
                batch_id: i.batch_id,
                qty: Number(i.actual_quantity)
              }))
            });
          } catch (routeErr) {
            console.warn('Auto-route of synced receipt to store failed:', routeErr);
          }
        }

        // Persist payment breakdown, customer data, and showroom status to the created bill
        if (data?.bill_id) {
          const shopId = tx.shop_id || currentShopId || localStorage.getItem('shop_id');
          const updatePayload = {
            payment_method: tx.p_payment_method,
            cash_amount: tx.p_cash_amount,
            upi_amount: tx.p_upi_amount
          };
          if (shopId) {
            updatePayload.shop_id = shopId;
          }
          if (tx.p_customer_name || tx.p_customer_phone) {
            updatePayload.customer_name = tx.p_customer_name;
            updatePayload.customer_phone = tx.p_customer_phone;
          }
          if (tx.p_payment_method === 'SHOWROOM') {
            updatePayload.status = 'showroom_pending';
          }
          // Receipts with the warehouse disabled use location 'Store'; re-tag so they aren't sales
          if (tx.p_action === 'RECEIVE' && tx.p_location === 'Store') {
            updatePayload.location = 'Warehouse-Inbound';
          }

          const screwRow = buildScrewRow(data.bill_id, shopId, tx.screw_item);

          const res = await finalizeBillMetadata({ billId: data.bill_id, updatePayload, screwRow });
          if (!res.ok) {
            console.warn(`Payment details for synced bill ${data.bill_id} queued for retry:`, res.error);
          }
        }
      } catch (e) {
        console.error('Exception while flushing transaction:', e);
        if (saved) continue; // only a follow-up step failed; the sale itself is recorded
        const attempts = (Number(tx.attempts) || 0) + 1;
        if (tx.client_ref && !usedOldPath && attempts < MAX_AUTO_RETRIES) {
          // The database recognises this sale's reference, so sending it again is safe
          await requeueTransaction(tx.id, attempts);
          continue;
        }
        await markTransactionFailed(tx.id, `${UNCERTAIN_SYNC_MESSAGE} (${e.message || 'Unknown exception'})`);
        await reportFailedSync(tx, e.message || 'Unknown exception');
      }
    }
  } finally {
    window.dispatchEvent(new CustomEvent('queue_sync_end'));
  }
  return true;
}

let syncInterval = null;
let currentRole = 'worker';
let realtimeSyncChannel = null;
let posEventsChannel = null;

export const reconcileDeletedItems = async (userRole = 'owner') => {
  try {
    const currentShopId = localStorage.getItem('shop_id');
    const tableName = 'product_master_public';
    // Everything missing from this list is deleted from the device, so it must be the COMPLETE
    // list: one request returns at most 1,000 products, and a failed page means "don't delete".
    const { data: remoteRows, error: bcErr } = await fetchAllRows(() => {
      let bcQuery = supabase.from(tableName).select('barcode');
      if (currentShopId) bcQuery = bcQuery.eq('shop_id', currentShopId);
      if (userRole !== 'owner') bcQuery = bcQuery.eq('is_active', true);
      return bcQuery.order('barcode');
    });
    if (!bcErr && remoteRows && remoteRows.length > 0) {
      const remoteBarcodeSet = new Set(remoteRows.map(r => String(r.barcode)));
      await deleteOrphanedInventory(remoteBarcodeSet);
      return true;
    }
  } catch (e) {
    console.warn('[Sync] Reconcile deleted items note:', e?.message);
  }
  return false;
};

export const startRealtimeSync = (userRole = 'worker') => {
  if (typeof window === 'undefined' || !supabase) return;
  if (realtimeSyncChannel || posEventsChannel) return;
  if (!hasSignedInLogin()) return;

  const currentShopId = localStorage.getItem('shop_id');

  const onCatalogChange = async ({ kind, op, ref }) => {
    if (kind === 'product' && op === 'DELETE' && ref) {
      forgetStockFigures(); // a deleted item is not in the list of changed ones
      await deleteInventoryItemByBarcode(ref, currentShopId);
      await reconcileDeletedItems(userRole);
      window.dispatchEvent(new CustomEvent('inventory_sync_complete', { detail: { event: 'DELETE', barcode: ref } }));
    } else {
      requestInventorySync(userRole);
    }
  };

  if (currentShopId) {
    // One live subscription per device for everything that changes stock or sales: the
    // database writes a small, cost-free "something changed" row to pos_events for this shop
    // whenever a product, batch or bill changes. (Each device used to watch product_master and
    // inventory_batches for every shop as well, and pos_events twice; the database checked
    // every sale against all of those subscriptions.)
    posEventsChannel = supabase.channel(`pos_events_${currentShopId}`)
      .on(
        'postgres_changes',
        { event: 'INSERT', schema: 'public', table: 'pos_events', filter: `shop_id=eq.${currentShopId}` },
        async (payload) => {
          const ev = payload.new || {};
          window.dispatchEvent(new CustomEvent(POS_EVENT, { detail: ev }));
          if (ev.kind === 'product' || ev.kind === 'batch') await onCatalogChange(ev);
        }
      )
      .subscribe(trackLive('pos_events'));
    return;
  }

  // No shop registered on this device yet: watch the catalog tables directly
  realtimeSyncChannel = supabase.channel('pos_catalog_rt_global')
    .on('postgres_changes', { event: '*', schema: 'public', table: 'product_master' },
      (payload) => onCatalogChange({ kind: 'product', op: payload.eventType, ref: payload.old?.barcode }))
    .on('postgres_changes', { event: '*', schema: 'public', table: 'inventory_batches' },
      () => requestInventorySync(userRole))
    .subscribe();
};

export const stopRealtimeSync = () => {
  if (realtimeSyncChannel) {
    supabase.removeChannel(realtimeSyncChannel);
    realtimeSyncChannel = null;
  }
  if (posEventsChannel) {
    supabase.removeChannel(posEventsChannel);
    forgetLive('pos_events');
    posEventsChannel = null;
  }
};

let lastFocusSyncTime = 0;
const handleVisibilityOrFocusSync = () => {
  if (typeof document === 'undefined' || typeof navigator === 'undefined') return;
  const now = Date.now();
  // Throttle to at most once every 15 seconds to prevent spamming
  if (now - lastFocusSyncTime < 15000) return;
  if (document.visibilityState === 'visible' && navigator.onLine) {
    lastFocusSyncTime = now;
    console.log('[BackgroundSync] Tab visible/focused, running delta sync...');
    syncInventoryToLocal(currentRole).catch(e => console.warn('[BackgroundSync] Visibility sync warning:', e?.message));
    flushOfflineQueue(currentRole).catch(e => console.warn('[BackgroundSync] Offline queue flush warning:', e?.message));
  }
};

const handleOnlineSync = () => {
  console.log('[BackgroundSync] Network is back online. Flushing queue and running delta sync...');
  flushOfflineQueue(currentRole).catch(e => console.warn('[BackgroundSync] Online queue flush warning:', e?.message));
  syncInventoryToLocal(currentRole).catch(e => console.warn('[BackgroundSync] Online delta sync warning:', e?.message));
};

export const startBackgroundSync = (userRole = 'worker') => {
  currentRole = userRole;
  // Initial sync (will be delta if already cached, full if initial launch)
  syncInventoryToLocal(userRole)
    .then(() => flushOfflineQueue(userRole))
    .catch(e => console.warn('[BackgroundSync] Initial sync warning:', e?.message));

  startRealtimeSync(userRole);

  if (typeof window !== 'undefined') {
    window.addEventListener('online', handleOnlineSync);
    window.addEventListener('focus', handleVisibilityOrFocusSync);
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', handleVisibilityOrFocusSync);
    }
  }

  // Setup periodic polling every 60 seconds to ensure local DB stays 100% in sync with Supabase
  if (!syncInterval) {
    syncInterval = setInterval(() => {
      if (typeof navigator !== 'undefined' && navigator.onLine) {
        syncInventoryToLocal(currentRole).catch(e => console.warn('[BackgroundSync] Periodic sync warning:', e?.message));
        flushOfflineQueue(currentRole).catch(e => console.warn('[BackgroundSync] Periodic queue flush warning:', e?.message));
      }
    }, 60 * 1000);
  }
};

export const stopBackgroundSync = () => {
  if (syncInterval) {
    clearInterval(syncInterval);
    syncInterval = null;
  }
  stopRealtimeSync();
  if (typeof window !== 'undefined') {
    window.removeEventListener('online', handleOnlineSync);
    window.removeEventListener('focus', handleVisibilityOrFocusSync);
    if (typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', handleVisibilityOrFocusSync);
    }
  }
};
