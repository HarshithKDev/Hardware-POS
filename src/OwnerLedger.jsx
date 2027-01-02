import { useState, useEffect, useRef, useMemo, useCallback } from 'react';
import { localToUtcIso, formatINR, billLabel, offlineReceiptRef, billIdFilter, unitText } from './utils';
import { getPerformedBy } from './utils';
import { supabase } from './supabaseClient';
import { casUpdateRow } from './services/atomicStock';
import { beginCriticalWork } from './services/busyGuard';
import { returnItemsAtomic } from './services/posRpc';
import { EmptyState, LoadFailed } from './SharedUI';
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import { useApp } from './AppContext';
import { formatDateTime, escapeIlike, ilikeAny, formatDayHeader, useSessionState } from './utils';
import { SALES_PER_PAGE } from './constants';
import { Search, Undo2, X, Phone, Calendar, ChevronLeft, ChevronRight } from 'lucide-react';
import BillDetailsView from './BillDetailsView';
import { getInventoryItemByBarcode } from './services/db';
import { readRows } from './services/secureRead';
import { withLegacyScrews, lineName, searchesHardware } from './services/legacyScrews';
import { useDayStepper } from './hooks/useDayStepper';
import { useActiveDays, ACTIVE_DAYS_STEP } from './hooks/useActiveDays';
import PageTitleReset from './components/PageTitleReset';
import { activatableRow } from './hooks/rowActivation';
import LedgerDayBar from './components/ledger/LedgerDayBar';
import { usePhoneLayout } from './hooks/useMediaQuery';
import SaleContents from './components/ledger/SaleContents';
import { fetchSaleItems } from './services/saleItems';
import { useListPlace } from './hooks/useListPlace';
import DayClosingModal from './components/reports/DayClosingModal';

// Day closing report: hidden for now at the owner's request. Set to true to bring the button back.
const SHOW_DAY_CLOSING = false;
import { Badge, Button, buttonClass, DateField, useSort, SortTh, SortControl, TableSkeleton, Modal, PaymentBadge } from './components/ui';

// Click-to-sort columns for the sales list (sorting happens on the loaded day/page only)
const LEDGER_SORT = {
  date: (b) => new Date(b.created_at).getTime() || 0,
  customer: { get: (b) => b.customer_name || b.customer_phone || '', textual: true },
  cashier: { get: (b) => b.cashier_name || '', textual: true },
  payment: { get: (b) => b.payment_method || '', textual: true },
  total: (b) => Number(b.total_amount) || 0,
};
const LEDGER_SORT_OPTIONS = [
  { key: 'date', label: 'Date & time' },
  { key: 'total', label: 'Total' },
  { key: 'customer', label: 'Customer', textual: true },
  { key: 'cashier', label: 'Cashier', textual: true },
  { key: 'payment', label: 'Payment', textual: true },
];


// Searching by bill number is switched on once bills loaded from the database include
// the bill_no column (after the bill-number SQL update); before that the query would fail.
// Most bills an item-name search adds (their ids go in the request address, which has a size limit)
const MAX_ITEM_SEARCH_BILLS = 150;

let billNoSearchEnabled = false;
// Same for the sale reference (client_ref) that offline receipt numbers are made from
let clientRefSearchEnabled = false;
const noteBillNoColumn = (rows) => {
  const has = (col) => (rows || []).some(r => r && Object.prototype.hasOwnProperty.call(r, col));
  if (!billNoSearchEnabled && has('bill_no')) billNoSearchEnabled = true;
  if (!clientRefSearchEnabled && has('client_ref')) clientRefSearchEnabled = true;
};

// The "Screws" line rebuilt for a very old bill (its screws charge was only in the bill total).
// It is not a saved bill line, so it is refunded only by returning the whole bill.
const isRebuiltScrews = (item) => String(item?.id || '').startsWith('screw-legacy-');
const fullQty = (item) => Number(item.billable_quantity || item.actual_quantity || item.quantity);

const isItemCuttable = (item) => {
  return Boolean(
    item?.is_cuttable === true ||
    item?.instance_barcode ||
    (item?.cut_length !== null && item?.cut_length !== undefined && Number(item?.cut_length) > 0)
  );
};

const enrichBillItems = async (rawItems) => {
  if (!rawItems || rawItems.length === 0) return [];
  const barcodes = [...new Set(rawItems.map(i => i.barcode).filter(Boolean))];
  const productMap = {};
  if (barcodes.length > 0) {
    try {
      const { data: prodData } = await readRows('product_master', (q) => q
        .select('barcode, is_cuttable')
        .in('barcode', barcodes));
      if (prodData) {
        prodData.forEach(p => {
          productMap[p.barcode] = p.is_cuttable;
        });
      }
    } catch (pErr) {
      console.warn("Could not fetch product_master for returns:", pErr);
    }
  }

  return Promise.all(rawItems.map(async (it) => {
    let isCut = Boolean(
      it.is_cuttable ||
      productMap[it.barcode] ||
      it.instance_barcode ||
      (it.cut_length !== null && it.cut_length !== undefined && Number(it.cut_length) > 0)
    );

    if (!isCut && it.barcode && productMap[it.barcode] === undefined) {
      try {
        const localProd = await getInventoryItemByBarcode(it.barcode);
        if (localProd?.is_cuttable) isCut = true;
      } catch (e) {
        // Ignore local lookup failure
      }
    }

    return {
      ...it,
      is_cuttable: isCut
    };
  }));
};

export default function OwnerLedger({ isActive }) {
  const { showAlert, userRole, shopSettings } = useApp();
  const [isClosingOpen, setIsClosingOpen] = useState(false);
  const isOwner = userRole === 'owner';
  const queryClient = useQueryClient();
  const isPhone = usePhoneLayout();
  const shopId = localStorage.getItem('shop_id');

  const [salesPage, setSalesPage] = useSessionState(`pos_ledger_sales_page_${shopId}`, 0);
  const [datePageIndex, setDatePageIndex] = useSessionState(`pos_ledger_date_idx_${shopId}`, 0);
  const [customDate, setCustomDate] = useSessionState(`pos_ledger_custom_date_${shopId}`, '');

  // Customer search & suggestions
  const [searchQuery, setSearchQuery] = useSessionState(`pos_ledger_search_${shopId}`, '');
  const [customers, setCustomers] = useState([]);
  const [showCustomerDropdown, setShowCustomerDropdown] = useState(false);
  const searchContainerRef = useRef(null);

  const [selectedBill, setSelectedBill] = useSessionState(`pos_ledger_selected_${shopId}`, null);
  // Back from a bill returns to the same row, not to the top of the list
  const { listRef, remember } = useListPlace(Boolean(selectedBill));
  const openBill = (bill) => {
    remember();
    setSelectedBill(bill);
  };
  const [billItemsCache, setBillItemsCache] = useState({});
  const [, setIsLoadingItems] = useState(false);
  // Not kept across a page reload: it holds a copy of the bill's lines, which another counter may
  // have changed meanwhile. (Older versions saved it; that saved copy is dropped here.)
  const [returnModalState, setReturnModalState] = useState(() => {
    try { window.sessionStorage.removeItem(`pos_ledger_return_modal_${shopId}`); } catch { /* storage unavailable */ }
    return null;
  });

  const handleResetLedger = () => {
    setSearchQuery('');
    setSalesPage(0);
    setDatePageIndex(0);
    setCustomDate('');
    setSelectedBill(null);
    setReturnModalState(null);
    setShowCustomerDropdown(false);
    try {
      window.sessionStorage.removeItem(`pos_ledger_sales_page_${shopId}`);
      window.sessionStorage.removeItem(`pos_ledger_date_idx_${shopId}`);
      window.sessionStorage.removeItem(`pos_ledger_custom_date_${shopId}`);
      window.sessionStorage.removeItem(`pos_ledger_search_${shopId}`);
      window.sessionStorage.removeItem(`pos_ledger_selected_${shopId}`);
      window.sessionStorage.removeItem(`pos_ledger_return_modal_${shopId}`);
    } catch (e) {}
  };

  // Query distinct dates with store sales for day-by-day pagination
  // Days with sales, newest first. Loads further back automatically as you step to older days
  // (a single request would stop after the latest 1,000 bills).
  const { dates: availableDates, hasMore: hasOlderDays, loadMore: loadOlderDays } = useActiveDays(
    ['billAvailableDates', shopId, isActive],
    (beforeIso) => readRows('bills', (q) => {
      let query = q
        .select('created_at')
        .eq('location', 'Store')
        .neq('status', 'showroom_pending')
        .neq('status', 'showroom')
        .neq('payment_method', 'SHOWROOM')
        .order('created_at', { ascending: false })
        .limit(ACTIVE_DAYS_STEP);
      if (beforeIso) query = query.lt('created_at', beforeIso);
      if (shopId) query = query.eq('shop_id', shopId);
      return query;
    }, { owner: isOwner }),
    { enabled: isActive, currentIndex: datePageIndex, daysKind: 'sales' }
  );

  const isSearching = Boolean(searchQuery.trim());

  // Active day: custom selected date, or date at current page index, or latest available date
  const currentDay = useMemo(() => {
    if (customDate) return customDate;
    if (availableDates && availableDates.length > 0) {
      return availableDates[Math.min(datePageIndex, availableDates.length - 1)];
    }
    return new Date().toLocaleDateString('en-CA');
  }, [customDate, availableDates, datePageIndex]);

  // Fetch recent customer records for quick search suggestions (phone prioritized)
  useEffect(() => {
    async function fetchRecentCustomers() {
      try {
        const shopId = localStorage.getItem('shop_id');
        const { data, error } = await readRows('bills', (q) => {
          let query = q.select('customer_name, customer_phone').eq('location', 'Store');
          if (shopId) query = query.eq('shop_id', shopId);
          return query.order('created_at', { ascending: false }).limit(300);
        });

        if (data && !error) {
          const map = new Map();
          const list = [];
          for (const row of data) {
            const phone = (row.customer_phone || '').trim();
            const name = (row.customer_name || '').trim();
            if (!phone && !name) continue;
            const key = `${phone}:::${name.toLowerCase()}`;
            if (!map.has(key)) {
              map.set(key, true);
              list.push({ phone, name });
            }
          }
          setCustomers(list);
        }
      } catch (err) {
        console.error('Error fetching recent customers:', err);
      }
    }
    fetchRecentCustomers();
  }, []);

  // Close suggestions when clicking outside
  useEffect(() => {
    function handleClickOutside(e) {
      if (searchContainerRef.current && !searchContainerRef.current.contains(e.target)) {
        setShowCustomerDropdown(false);
      }
    }
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  // Filter suggestions prioritizing phone numbers, then customer names
  const filteredSuggestions = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return customers.slice(0, 8);
    return customers.filter(c => 
      (c.phone && c.phone.includes(q)) || 
      (c.name && c.name.toLowerCase().includes(q))
    ).slice(0, 8);
  }, [customers, searchQuery]);

  const fetchBills = useCallback(async () => {
    // Searching by item: find the bills that have a line whose product name matches
    // ("laxmi" -> every sale with a Laxmi item), then include them in the bills search below.
    let itemBillIds = [];
    const itemText = isSearching ? searchQuery.trim().replace(/^#/, '').replace(/[,()]/g, '') : '';
    if (itemText.length >= 2) {
      const { data: itemRows, error: itemErr } = await readRows('bill_items', (q) => {
        let iq = q.select('bill_id');
        iq = searchesHardware(itemText)
          ? iq.or(`${ilikeAny(['name'], itemText)},barcode.eq.SCREWS`)
          : iq.ilike('name', `%${escapeIlike(itemText)}%`);
        if (shopId) iq = iq.eq('shop_id', shopId);
        return iq.order('id', { ascending: false }).limit(2000);
      }, { owner: isOwner });
      if (itemErr) {
        // Item search is extra: if it fails, still search customers and bill numbers
        console.warn('[Sales search] Item name search failed:', itemErr.message);
      } else {
        itemBillIds = [...new Set((itemRows || []).map(r => r.bill_id).filter(Boolean))].slice(0, MAX_ITEM_SEARCH_BILLS);
      }
    }

    const build = (q) => {
      let query = q
        .select('*')
        .eq('location', 'Store') // Only Sales
        .neq('status', 'showroom_pending')
        .neq('status', 'showroom')
        .neq('payment_method', 'SHOWROOM'); // Showroom records are in their own section
      if (shopId) {
        query = query.eq('shop_id', shopId);
      }

      if (isSearching) {
        // GLOBAL SEARCH: Search all available data across all time
        const typed = searchQuery.trim().replace(/^#/, '');
        const raw = typed.replace(/[,()]/g, '');
        if (raw) {
          // A receipt printed offline ("OFFL-7F3A2B") finds the bill it became
          const offlineRef = clientRefSearchEnabled ? offlineReceiptRef(raw) : null;
          // Bill ids are UUIDs: they are matched by range, never with ilike (that fails the whole search)
          const idFilter = billIdFilter(raw);
          query = query.or([
            ilikeAny(['customer_phone', 'customer_name'], typed),
            idFilter,
            billNoSearchEnabled && /^\d{1,12}$/.test(raw) ? `bill_no.eq.${raw}` : null,
            offlineRef ? `client_ref.ilike.${offlineRef}%` : null,
            itemBillIds.length ? `id.in.(${itemBillIds.join(',')})` : null,
          ].filter(Boolean).join(','));
        }
        const from = salesPage * SALES_PER_PAGE;
        query = query
          .order('created_at', { ascending: false })
          .range(from, from + SALES_PER_PAGE - 1);
      } else {
        // DAY-BY-DAY MODE: Load records strictly of currentDay
        const start = localToUtcIso(`${currentDay}T00:00:00`);
        const end = localToUtcIso(`${currentDay}T23:59:59.999`);
        query = query
          .gte('created_at', start)
          .lte('created_at', end)
          .order('created_at', { ascending: false });
      }
      return query;
    };
    const { data, error } = await readRows('bills', build, { owner: isOwner });
    if (error) throw error;
    noteBillNoColumn(data);
    
    // Stock receipts are now tagged 'Warehouse-Inbound' when saved (and old ones are fixed by the
    // SQL migration), so the ledger no longer writes to the database while loading.
    const rawBills = data || [];

    return rawBills.filter(b => b.payment_method || Number(b.total_amount) > 0 || b.status === 'voided');
  }, [shopId, isSearching, salesPage, searchQuery, currentDay, isOwner]);

  const { data: bills = [], isLoading: isLoadingBills, isError: billsFailed, refetch: refetchBills } = useQuery({
    queryKey: ['bills', shopId, isSearching, salesPage, searchQuery, currentDay, isActive],
    queryFn: fetchBills,
    enabled: isActive,
    staleTime: 1000 * 60 * 2,
  });
  // What each listed sale contained. Named 'bill_items' so a sale or return on any counter refreshes it.
  const { data: saleItems, isFetching: isLoadingSaleItems, isError: saleItemsFailed } = useQuery({
    queryKey: ['bill_items', 'sales-list', shopId, bills.map(b => b.id)],
    queryFn: () => fetchSaleItems(bills, { shopId, owner: isOwner }),
    enabled: isActive && bills.length > 0,
    placeholderData: keepPreviousData,
    staleTime: 1000 * 60 * 2,
  });
  const saleContents = (bill, centred) => (
    <SaleContents bill={bill} lines={saleItems?.[bill.id]} isLoading={isLoadingSaleItems} failed={saleItemsFailed} searchText={searchQuery} centred={centred} />
  );
  const daySales = useMemo(() => {
    const kept = bills.filter(b => b.status !== 'voided');
    return { count: kept.length, total: kept.reduce((sum, b) => sum + (Number(b.total_amount) || 0), 0) };
  }, [bills]);
  const { sorted: sortedBills, sort: billSort, toggleSort: toggleBillSort, setSort: setBillSort } = useSort(bills, LEDGER_SORT);

  // Moving between days: laptops under the list, phones above it
  const pickDay = (e) => {
    const selected = e.target.value;
    if (!selected) return;
    const idx = availableDates.indexOf(selected);
    if (idx >= 0) {
      setDatePageIndex(idx);
      setCustomDate('');
    } else {
      setCustomDate(selected);
    }
  };
  const { hasOlder: hasOlderDay, hasNewer: hasNewerDay, goOlder: goToOlderDay, goNewer: goToNewerDay } = useDayStepper({
    currentDay,
    dates: availableDates,
    hasMore: hasOlderDays,
    loadMore: loadOlderDays,
    goTo: (index) => { setCustomDate(''); setDatePageIndex(index); },
  });

  const handleOpenReturnModal = async (bill) => {
    if (bill.status === 'voided') {
      showAlert('This bill has already been fully returned.', 'Already returned');
      return;
    }

    // Another counter may have returned some of it meanwhile, so the saved copy is only for offline
    let items = navigator.onLine ? null : billItemsCache[bill.id];
    if (!items) {
      try {
        setIsLoadingItems(true);
        const shopId = bill.shop_id || localStorage.getItem('shop_id');
        const { data, error } = await readRows('bill_items', (q) => {
          let biQuery = q.select('*').eq('bill_id', bill.id);
          if (shopId) biQuery = biQuery.eq('shop_id', shopId);
          return biQuery;
        });
        if (error) throw error;
        let rawItems = data || [];
        // Very old bills: their screws charge was only in the total (never a rounding gap)
        rawItems = withLegacyScrews(bill, rawItems);
        items = await enrichBillItems(rawItems);
        setBillItemsCache(prev => ({ ...prev, [bill.id]: items }));
      } catch (err) {
        showAlert(`Failed to load items: ${err.message}`, "Couldn't load bill items");
        return;
      } finally {
        setIsLoadingItems(false);
      }
    }

    if (items.length === 0) {
      showAlert('No items found for this bill.', 'No items on this bill');
      return;
    }

    setReturnModalState({ bill, items });
  };

  const executeReturnItems = async (itemsToReturn, isAll, bill) => {
    const endCriticalWork = beginCriticalWork(); // holds back app auto-update reloads
    try {
      if (itemsToReturn.length === 0) return;

      const shopId = localStorage.getItem('shop_id');
      const performedBy = getPerformedBy();

      let updatedBillTotal = Number(bill.total_amount);

      const stockRestoreFailures = [];

      // One database call does the whole return (stock back, bill lines, total, Cash/UPI,
      // return record, audit log) all-or-nothing. Before the database update it isn't
      // available and the step-by-step path below is used instead.
      let atomicDone = false;
      // A rebuilt screws line is not a saved line: voiding the bill refunds it with the rest
      const realLines = itemsToReturn.filter(i => !isRebuiltScrews(i));
      if (!isAll && realLines.length < itemsToReturn.length) {
        throw new Error('The hardware charge on this old bill can only be refunded by returning the whole bill.');
      }
      const allRealLines = realLines.every(i => /^[0-9a-f-]{36}$/i.test(String(i.id)));
      if (allRealLines) {
        const res = await returnItemsAtomic({
          billId: bill.id,
          items: realLines.map(i => ({ bill_item_id: i.id, quantity: Number(i.returnQuantity) })),
          voidAll: isAll,
          performedBy
        });
        if (!res.unavailable) {
          if (res.error) throw res.error;
          atomicDone = true;
          if (isAll) updatedBillTotal = 0;
          else if (res.data?.new_total !== undefined && res.data?.new_total !== null) updatedBillTotal = Number(res.data.new_total);
        }
      }

      if (!atomicDone) {
        if (isAll) {
          // Mark entire bill as voided
          updatedBillTotal = 0;
          let billUpdateQuery = supabase
            .from('bills')
            .update({ status: 'voided' })
            .eq('id', bill.id);
          if (shopId) {
            billUpdateQuery = billUpdateQuery.eq('shop_id', shopId);
          }
          const { error: billError } = await billUpdateQuery;
          if (billError) throw billError;
        } else {
          // Calculate partial refund
          const refundAmount = itemsToReturn.reduce((sum, item) => sum + (Number(item.price_at_sale) * item.returnQuantity), 0);
          updatedBillTotal = Math.max(0, Number(bill.total_amount) - refundAmount);
          const newStatus = updatedBillTotal <= 0.001 ? 'voided' : bill.status;
          const billUpdatePayload = { total_amount: updatedBillTotal, status: newStatus };
          // Keep the payment split consistent with the reduced total (refund comes out of cash first)
          const round2 = (n) => Math.round(n * 100) / 100;
          if (bill.payment_method === 'CASH') {
            billUpdatePayload.cash_amount = round2(updatedBillTotal);
          } else if (bill.payment_method === 'UPI') {
            billUpdatePayload.upi_amount = round2(updatedBillTotal);
          } else if (bill.payment_method === 'SPLIT') {
            const prevCash = Number(bill.cash_amount || 0);
            const prevUpi = Number(bill.upi_amount || 0);
            const cashRefund = Math.min(prevCash, refundAmount);
            billUpdatePayload.cash_amount = round2(prevCash - cashRefund);
            billUpdatePayload.upi_amount = round2(Math.max(0, prevUpi - (refundAmount - cashRefund)));
          }
          let billUpdateQuery = supabase.from('bills').update(billUpdatePayload).eq('id', bill.id);
          if (shopId) {
            billUpdateQuery = billUpdateQuery.eq('shop_id', shopId);
          }
          const { error: billError } = await billUpdateQuery;
          if (billError) throw billError;
        }

        // Restore stock for selected items directly to inventory_batches
        for (const item of itemsToReturn) {
          const qtyToRestore = item.returnQuantity;
          let targetBatchId = item.batch_id;
          if (!targetBatchId) {
             let bQuery = supabase.from('inventory_batches').select('batch_id').eq('barcode', item.barcode);
             if (shopId) {
               bQuery = bQuery.eq('shop_id', shopId);
             }
             const { data: batches } = await bQuery.limit(1);
             if (batches && batches.length > 0) targetBatchId = batches[0].batch_id;
          }
        
          if (targetBatchId) {
            // Atomic increment (compare-and-swap) so a sale on a counter at the same moment isn't lost
            try {
              await casUpdateRow({
                table: 'inventory_batches',
                match: { batch_id: targetBatchId, shop_id: shopId },
                columns: ['stock_store'],
                compute: (cur) => ({
                  update: { stock_store: Number(cur.stock_store || 0) + Number(qtyToRestore) }
                })
              });
            } catch (stockErr) {
              // Keep processing the remaining items (same as before), but report it instead of failing silently
              console.error(`Stock restore failed for ${lineName(item)}:`, stockErr);
              stockRestoreFailures.push(`${lineName(item)} (${qtyToRestore} ${item.unit || ''})`.trim());
            }
          }

          await supabase.from('audit_logs').insert([{
            shop_id: shopId,
            item_name: item.name,
            barcode: item.barcode,
            action_type: isAll ? 'VOID' : 'RETURN',
            changes: isAll 
              ? `Restored ${qtyToRestore} ${item.unit} (Bill #${billLabel(bill)})` 
              : `Returned ${qtyToRestore} ${item.unit} of ${lineName(item)} from Bill #${billLabel(bill)}`,
            performed_by: performedBy
          }]);

          if (!isAll && !String(item.id).startsWith('screw-legacy-')) {
            const currentQty = Number(item.billable_quantity || item.quantity);
            if (qtyToRestore >= currentQty) {
              // Delete individual returned item from bill_items
              let delItem = supabase.from('bill_items').delete().eq('id', item.id);
              if (shopId) {
                delItem = delItem.eq('shop_id', shopId);
              }
              const { error: delError } = await delItem;
              if (delError) throw new Error(`The refund and stock were saved, but ${lineName(item)} could not be removed from the bill (${delError.message}). Open the bill and check it before trying again.`);
            } else {
              // Update quantity for partial return
              const newQty = currentQty - qtyToRestore;
              const oldActual = Number(item.actual_quantity || item.quantity);
              const actQty = oldActual - qtyToRestore;
              const lineUpdate = { quantity: newQty, billable_quantity: newQty, actual_quantity: actQty };
              // The line's cost and profit shrink with it, or the dashboard keeps the returned profit
              if (item.cost_allocated !== undefined && item.cost_allocated !== null && oldActual > 0) {
                lineUpdate.cost_allocated = Number(item.cost_allocated) * Math.max(0, actQty) / oldActual;
              }
              if (item.profit !== undefined && item.profit !== null) {
                lineUpdate.profit = Number(item.price_at_sale || 0) * newQty - Number(lineUpdate.cost_allocated ?? item.cost_allocated ?? 0);
              }
              let updateItem = supabase.from('bill_items').update(lineUpdate).eq('id', item.id);
              if (shopId) {
                updateItem = updateItem.eq('shop_id', shopId);
              }
              const { error: updError } = await updateItem;
              if (updError) throw new Error(`The refund and stock were saved, but the quantity of ${lineName(item)} on the bill could not be updated (${updError.message}). Open the bill and check it before trying again.`);
            }
          }
        }
      
      }

      if (stockRestoreFailures.length > 0) {
        showAlert(`Return recorded, but stock could not be added back for: ${stockRestoreFailures.join(', ')}. Please adjust these items' stock manually.`, "Partial Stock Restore");
      } else {
        showAlert(`${isAll ? 'Full bill' : 'Selected items'} returned.`, "Success");
      }
      queryClient.invalidateQueries({ queryKey: ['bills'] });
      queryClient.invalidateQueries({ queryKey: ['bill_items'] });
      queryClient.invalidateQueries({ queryKey: ['inventory'] });
      queryClient.invalidateQueries({ queryKey: ['dashboard-stats'] });
      
      if (!isAll) {
         // re-fetch bill items to update cache correctly for partial qtys
         const { data: updatedItems } = await readRows('bill_items', (q) => {
           let refetchItems = q.select('*').eq('bill_id', bill.id);
           if (shopId) refetchItems = refetchItems.eq('shop_id', shopId);
           return refetchItems;
         });
         const enrichedUpdated = await enrichBillItems(updatedItems || []);
         setBillItemsCache(prev => ({
           ...prev,
           [bill.id]: enrichedUpdated
         }));
         if (selectedBill && selectedBill.id === bill.id) {
           setSelectedBill(prev => prev ? { ...prev, total_amount: updatedBillTotal } : null);
         }
      } else {
         setBillItemsCache(prev => {
           const next = { ...prev };
           delete next[bill.id];
           return next;
         });
         if (selectedBill && selectedBill.id === bill.id) {
           setSelectedBill(prev => prev ? { ...prev, status: 'voided', total_amount: 0 } : null);
         }
      }
      setReturnModalState(null);
    } catch (e) {
      console.error(e);
      showAlert(e.message, "Return Failed");
    } finally {
      endCriticalWork();
    }
  };

  if (selectedBill) {
    return (
      <div key="details" className="h-full flex flex-col relative w-full page-scroll max-md:overflow-y-auto">
        <BillDetailsView
          bill={selectedBill}
          onBack={() => setSelectedBill(null)}
          onProcessReturn={(bill) => handleOpenReturnModal(bill)}
          cachedItems={billItemsCache[selectedBill.id]}
          showProfit={isOwner}
        />
        {returnModalState && (
          <ReturnItemsModal 
            isOpen={true}
            onClose={() => setReturnModalState(null)}
            bill={returnModalState.bill}
            items={returnModalState.items}
            onReturnItems={executeReturnItems}
          />
        )}
      </div>
    );
  }

  return (
    <div ref={listRef} className="h-full flex flex-col relative w-full page-scroll max-md:overflow-y-auto">
      <div className="flex flex-wrap justify-between items-end gap-3 mb-4">
        <PageTitleReset
          title="Sales & Returns"
          onReset={handleResetLedger}
          canReset={isSearching || datePageIndex > 0 || Boolean(customDate)}
          tooltip="Reset customer search and date filters to default"
        />
        {isOwner && SHOW_DAY_CLOSING && (
          <Button
            variant="primary"
            onClick={() => setIsClosingOpen(true)}
            title={`End-of-day summary for ${formatDayHeader(currentDay)}`}
          >
            <Calendar className="w-4 h-4" />
            <span>Day closing</span>
          </Button>
        )}
      </div>
      {isOwner && SHOW_DAY_CLOSING && (
        <DayClosingModal
          isOpen={isClosingOpen}
          onClose={() => setIsClosingOpen(false)}
          day={currentDay}
          shopId={shopId}
          shopName={shopSettings?.shop_name}
        />
      )}

      <div className="flex flex-col flex-1 min-h-0">
        <div className="flex flex-col lg:flex-row justify-between items-stretch lg:items-center gap-2 md:gap-3 mb-3 md:mb-4 md:pb-3 md:border-b border-b-[var(--border-light)]">
          {/* Customer Search Bar with Phone prioritized */}
          <div className="relative w-full lg:w-96" ref={searchContainerRef}>
            <div className="relative flex items-center">
              <Search className="w-4 h-4 absolute left-3.5 text-[var(--text-secondary)] pointer-events-none shrink-0 z-10" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => {
                  setSearchQuery(e.target.value);
                  setSalesPage(0);
                  setShowCustomerDropdown(true);
                }}
                onFocus={() => setShowCustomerDropdown(true)}
                placeholder="Search customer, phone, item or bill #..."
                aria-label="Search sales by phone, name or bill number"
                className="w-full h-10 text-sm rounded-lg focus:outline-none shadow-sm transition-all"
                style={{
                  paddingLeft: '2.5rem',
                  paddingRight: '2.5rem',
                  border: '1px solid var(--border-medium)',
                  backgroundColor: 'var(--bg-input)',
                  color: 'var(--text-input)'
                }}
              />
              {searchQuery && (
                <button
                  type="button"
                  onClick={() => {
                    setSearchQuery('');
                    setSalesPage(0);
                  }}
                  className="absolute right-2.5 p-1 rounded-full hover:bg-[var(--bg-hover)] text-[var(--text-secondary)] z-10"
                  title="Clear search"
                >
                  <X className="w-4 h-4" />
                </button>
              )}
            </div>

            {/* Customer suggestion dropdown (Phone number shown first in bold) */}
            {showCustomerDropdown && filteredSuggestions.length > 0 && (
              <div
                className="absolute top-full left-0 right-0 mt-1 rounded-lg shadow-xl z-50 overflow-hidden border border-[var(--border-medium)] bg-[var(--bg-secondary)] py-1 max-h-64 overflow-y-auto"
              >
                <div className="px-3.5 py-1.5 text-2xs font-semibold text-[var(--text-tertiary)] border-b border-[var(--border-light)]">
                  Customer Suggestions (Phone / Name)
                </div>
                {filteredSuggestions.map((cust, idx) => (
                  <button
                    key={idx}
                    type="button"
                    onClick={() => {
                      setSearchQuery(cust.phone || cust.name);
                      setShowCustomerDropdown(false);
                      setSalesPage(0);
                    }}
                    className="w-full text-left px-3.5 py-2.5 text-sm flex items-center justify-between hover:bg-[var(--bg-hover)] transition-colors border-b border-[var(--border-light)] last:border-none"
                  >
                    <div className="flex items-center gap-2">
                      <Phone className="w-3.5 h-3.5 text-[var(--color-accent)] shrink-0" />
                      <span className="font-bold text-[var(--text-primary)]">
                        {cust.phone || 'No Phone'}
                      </span>
                      {cust.name && (
                        <span className="text-xs text-[var(--text-secondary)]">
                          • {cust.name}
                        </span>
                      )}
                    </div>
                    <span className="text-2xs text-[var(--color-accent)] font-semibold uppercase">Filter</span>
                  </button>
                ))}
              </div>
            )}
          </div>

          {/* Day Navigation / Jump & Export */}
          <div className="flex flex-wrap items-center gap-2">
            {!isSearching && isPhone ? (
              <LedgerDayBar
                day={currentDay}
                onPick={pickDay}
                onNewer={goToNewerDay}
                onOlder={goToOlderDay}
                hasNewer={hasNewerDay}
                hasOlder={hasOlderDay}
                count={daySales.count}
                total={daySales.total}
                status={billsFailed && bills.length === 0 ? 'Not loaded' : isLoadingBills ? 'Loading…' : ''}
              />
            ) : !isSearching ? (
              <>
                <span className="text-xs font-semibold uppercase whitespace-nowrap text-[var(--text-secondary)]">Date:</span>
                <DateField
                  value={currentDay}
                  max={new Date().toLocaleDateString('en-CA')}
                  onChange={pickDay}
                  aria-label="Date filter"
                  title="Jump to date"
                />
                {(datePageIndex > 0 || customDate) && (
                  <button
                    type="button"
                    onClick={() => {
                      setCustomDate('');
                      setDatePageIndex(0);
                    }}
                    className={buttonClass({ variant: 'secondary', size: 'md', className: 'h-9' })}
                    title="Return to latest active day"
                  >
                    Latest Day
                  </button>
                )}
              </>
            ) : (
              <div className="flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-semibold bg-[var(--color-accent-bg)] text-[var(--color-accent)]">
                <span>Searching all dates across all history</span>
              </div>
            )}
            {/* Phones: no column headers to tap, so the order is picked here */}
            {bills.length > 1 && (
              <SortControl
                className="md:hidden w-full"
                options={LEDGER_SORT_OPTIONS}
                sort={billSort}
                onChange={setBillSort}
                defaultLabel="Newest first"
              />
            )}
          </div>
        </div>

        {/* Ledger Table */}
        <div data-list-scroll className="flex-1 overflow-x-hidden overflow-y-auto max-md:flex-[1_0_auto] max-md:overflow-clip md:shadow-sm min-h-[260px] md:min-h-[400px] md:rounded-lg md:border border-[var(--border-light)] mb-4 bg-transparent">
          <div className="w-full max-w-full h-full">
            <table className={`block md:table w-full md:table-fixed text-left md:text-center border-collapse ${(isLoadingBills && bills.length === 0 || bills.length === 0) ? 'h-full' : ''}`}>
            <colgroup className="hidden md:table-column-group">
              <col className="w-[15%] xl:w-[17%]" />
              <col className="w-[28%] xl:w-[32%]" />
              <col className="w-[13%]" />
              <col className="w-[15.5%] xl:w-[13%]" />
              <col className="w-[14%] xl:w-[13%]" />
              <col className="w-[14.5%] xl:w-[12%]" />
            </colgroup>
            <thead className="hidden md:table-header-group sticky top-0 z-20 glass-header" style={{ borderBottom: '1px solid var(--border-medium)', backgroundColor: 'var(--bg-tertiary)' }}>
              <tr className="text-2xs font-semibold uppercase tracking-wider" style={{ color: 'var(--text-secondary)' }}>
                <SortTh label="Date & Time" sortKey="date" sort={billSort} onSort={toggleBillSort} className="h-10 px-1.5 xl:px-3 text-center" style={{ borderRight: '1px solid var(--border-medium)' }} />
                <SortTh label="Customer & Items" sortKey="customer" sort={billSort} onSort={toggleBillSort} className="h-10 px-1.5 xl:px-3 text-center" style={{ borderRight: '1px solid var(--border-medium)' }} />
                <SortTh label="Cashier" sortKey="cashier" sort={billSort} onSort={toggleBillSort} className="h-10 px-1.5 xl:px-3 text-center" style={{ borderRight: '1px solid var(--border-medium)' }} />
                <SortTh label="Payment" sortKey="payment" sort={billSort} onSort={toggleBillSort} className="h-10 px-1.5 xl:px-3 text-center" style={{ borderRight: '1px solid var(--border-medium)' }} />
                <SortTh label="Total (₹)" sortKey="total" sort={billSort} onSort={toggleBillSort} className="h-10 px-1.5 xl:px-3 text-center" style={{ borderRight: '1px solid var(--border-medium)' }} />
                <th className="h-10 px-1.5 xl:px-3 text-center">Action</th>
              </tr>
            </thead>
            <tbody className="block tablet:grid tablet:grid-cols-2 tablet:gap-2.5 tablet:[&>tr:only-child]:col-span-2 md:table-row-group">
              {isLoadingBills && bills.length === 0 ? (
                <tr className="block md:table-row border-none" style={{ borderBottom: 'none' }}><td colSpan="6" className="block md:table-cell p-0 border-none" style={{ borderBottom: 'none' }}><TableSkeleton rows={8} cols={6} label="Loading sales…" /></td></tr>
              ) : billsFailed && bills.length === 0 ? (
                <tr className="block md:table-row border-none" style={{ borderBottom: 'none' }}><td colSpan="6" className="block md:table-cell h-[300px] p-0 border-none" style={{ borderBottom: 'none' }}><LoadFailed what="the sales" onRetry={() => refetchBills()} /></td></tr>
              ) : bills.length === 0 ? (
                <tr className="block md:table-row border-none" style={{ borderBottom: 'none' }}><td colSpan="6" className="block md:table-cell h-[300px] p-0 border-none" style={{ borderBottom: 'none' }}><EmptyState message="No sales found for this period." /></td></tr>
              ) : sortedBills.map(bill => (
                <tr
                  key={bill.id}
                  onClick={() => openBill(bill)}
                  {...activatableRow(() => openBill(bill), `Open bill ${billLabel(bill)}, ${formatDateTime(bill.created_at).full}`)}
                  className="cursor-pointer premium-hover block md:table-row bg-[var(--bg-secondary)] md:bg-transparent rounded-lg md:rounded-none border md:border-b md:border-t-0 md:border-l-0 md:border-r-0 border-[var(--border-medium)] md:border-[var(--border-medium)] mb-3 tablet:mb-0 md:mb-0 relative md:static transition-colors"
                  style={{
                    borderBottom: '1px solid var(--border-medium)',
                  }}
                >
                  {/* Mobile Row Card */}
                  <td className="md:hidden block p-4 border-none">
                    <div className="flex justify-between items-center gap-2">
                      <div className="text-xs font-semibold text-[var(--text-secondary)] min-w-0">{isSearching ? formatDateTime(bill.created_at).full : formatDateTime(bill.created_at).timePart}</div>
                      <span className={`shrink-0 text-base font-bold tabular-nums ${bill.status === 'voided' ? 'line-through text-[var(--text-tertiary)]' : 'text-[var(--text-primary)]'}`}>₹{formatINR(Number(bill.total_amount), 2)}</span>
                    </div>
                    <div className="mt-2">{saleContents(bill, false)}</div>
                    {/* How it was paid is always at the left edge, so it lines up from card to card */}
                    <div className="flex justify-between items-center gap-2 pt-2 border-t border-[var(--border-light)] mt-2.5">
                      <div className="flex items-center gap-2 min-w-0">
                        <PaymentBadge method={bill.payment_method} className="shrink-0" />
                        <span className="truncate text-xs font-medium capitalize text-[var(--text-secondary)]" title={`Cashier: ${bill.cashier_name || ''}`}><span className="sr-only">Cashier: </span>{bill.cashier_name}</span>
                      </div>
                      <div className="flex items-center gap-2 shrink-0">
                        {bill.status === 'voided' ? (
                          <Badge tone="error">RETURNED</Badge>
                        ) : (
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              handleOpenReturnModal(bill);
                            }}
                            className={buttonClass({ variant: 'secondary', size: 'sm', className: 'gap-1' })}
                          >
                            <Undo2 className="w-3.5 h-3.5" />
                            <span>Return</span>
                          </button>
                        )}
                      </div>
                    </div>
                  </td>

                  {/* Desktop Table Cells - Center Aligned */}
                  <td className="hidden md:table-cell py-4 px-1.5 xl:px-3 text-sm text-center" style={{ borderRight: '1px solid var(--border-medium)', color: 'var(--text-primary)' }}>
                    {/* The time drops to a second line on narrow laptops */}
                    <span className="font-semibold text-xs text-[var(--text-primary)] xl:whitespace-nowrap">
                      {formatDateTime(bill.created_at).datePart}, <span className="whitespace-nowrap">{formatDateTime(bill.created_at).timePart}</span>
                    </span>
                  </td>

                  <td className="hidden md:table-cell py-4 px-1.5 xl:px-3 text-sm text-center" style={{ borderRight: '1px solid var(--border-medium)' }}>
                    {saleContents(bill, true)}
                  </td>

                  <td className="hidden md:table-cell py-4 px-1.5 xl:px-3 text-sm text-center capitalize" style={{ borderRight: '1px solid var(--border-medium)', color: 'var(--text-secondary)' }}>
                    <span className="font-medium">{bill.cashier_name}</span>
                  </td>

                  <td className="hidden md:table-cell py-4 px-1.5 xl:px-3 text-center" style={{ borderRight: '1px solid var(--border-medium)' }}>
                    {bill.payment_method ? (
                      <PaymentBadge method={bill.payment_method} className="max-xl:px-1! max-xl:gap-1!" />
                    ) : (
                      <span className="text-xs text-[var(--text-tertiary)]">--</span>
                    )}
                  </td>

                  <td className="hidden md:table-cell py-4 px-1.5 xl:px-3 text-center text-sm font-bold tabular-nums" style={{ borderRight: '1px solid var(--border-medium)', color: bill.status === 'voided' ? 'var(--text-tertiary)' : 'var(--text-primary)', textDecoration: bill.status === 'voided' ? 'line-through' : 'none' }}>
                    ₹{formatINR(Number(bill.total_amount), 2)}
                  </td>

                  {/* Dedicated Return Button on ALL Rows */}
                  <td className="hidden md:table-cell py-4 px-1.5 xl:px-3 text-center">
                    {bill.status === 'voided' ? (
                      <Badge tone="error">RETURNED</Badge>
                    ) : (
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          handleOpenReturnModal(bill);
                        }}
                        className={buttonClass({ variant: 'secondary', size: 'sm' })}
                        title="Process Return for this Bill"
                      >
                        <Undo2 className="w-3.5 h-3.5" />
                        <span>Return</span>
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        </div>

        {(isSearching || !isPhone) && <div className="flex flex-row justify-between items-center gap-2 p-2.5 sm:p-3 mt-auto shadow-sm rounded-lg shrink-0 w-full bg-[var(--bg-tertiary)] border border-[var(--border-medium)]">
          {!isSearching ? (
            <>
              <button 
                onClick={goToNewerDay}
                disabled={!hasNewerDay}
                className={buttonClass({ variant: 'secondary', size: 'sm', className: 'sm:px-4' })}
                title="Newer day"
              >
                <ChevronLeft className="w-4 h-4" aria-hidden="true" /><span className="hidden sm:inline">Previous</span>
              </button>

              <div className="flex flex-wrap md:flex-nowrap items-center justify-center gap-x-1.5 gap-y-1 sm:gap-2 text-xs font-medium text-[var(--text-secondary)] text-center min-w-0">
                <span className="font-bold text-[var(--text-primary)] px-2 sm:px-2.5 py-1 rounded-md inline-flex items-center gap-1 sm:gap-1.5 truncate max-md:shrink-0 bg-[var(--bg-secondary)] border border-[var(--border-light)]">
                  <Calendar className="w-3.5 h-3.5 text-[var(--color-accent)] shrink-0" />
                  <span className="truncate">{formatDayHeader(currentDay)}</span>
                </span>
                <span className="basis-full h-0 md:hidden" aria-hidden="true" />
                <span className="max-md:hidden">•</span>
                {/* Fully returned bills are still listed, but not counted as sales or in the total */}
                <span className="shrink-0">{billsFailed && bills.length === 0 ? 'Not loaded' : `${daySales.count} ${daySales.count === 1 ? 'sale' : 'sales'}`}</span>
                {daySales.count > 0 && (
                  <>
                    <span>•</span>
                    <span className="shrink-0 font-bold tabular-nums text-[var(--text-primary)]" title="Total of this day's sales (returned bills excluded)">
                      ₹{formatINR(daySales.total, 2)}
                    </span>
                  </>
                )}
                {availableDates.length > 0 && (
                  <>
                    <span className="hidden sm:inline">•</span>
                    <span className="hidden sm:inline text-xs text-[var(--text-tertiary)]">
                      Day {availableDates.indexOf(currentDay) >= 0 ? availableDates.indexOf(currentDay) + 1 : datePageIndex + 1} of {availableDates.length}{hasOlderDays ? '+' : ''}
                    </span>
                  </>
                )}
              </div>

              <button 
                onClick={goToOlderDay}
                disabled={!hasOlderDay}
                className={buttonClass({ variant: 'secondary', size: 'sm', className: 'sm:px-4' })}
                title="Older day"
              >
                <span className="hidden sm:inline">Next</span><ChevronRight className="w-4 h-4" aria-hidden="true" />
              </button>
            </>
          ) : (
            <>
              <button 
                onClick={() => setSalesPage(p => Math.max(0, p - 1))} 
                disabled={salesPage === 0} 
                className={buttonClass({ variant: 'secondary', size: 'sm', className: 'sm:px-5' })}
                title="Previous Page"
              >
                <ChevronLeft className="w-4 h-4" aria-hidden="true" /><span className="hidden sm:inline">Previous</span>
              </button>

              <div className="text-xs text-[var(--text-secondary)] text-center truncate px-1">
                <span className="font-semibold text-[var(--color-accent)] hidden sm:inline">Global Search: </span>Page {salesPage + 1} • {bills.length} {bills.length === 1 ? 'bill' : 'bills'}
              </div>

              <button 
                onClick={() => setSalesPage(p => p + 1)} 
                disabled={bills.length < SALES_PER_PAGE} 
                className={buttonClass({ variant: 'secondary', size: 'sm', className: 'sm:px-5' })}
                title="Next Page"
              >
                <span className="hidden sm:inline">Next</span><ChevronRight className="w-4 h-4" aria-hidden="true" />
              </button>
            </>
          )}
        </div>}
      </div>

      {returnModalState && (
        <ReturnItemsModal 
          isOpen={true}
          onClose={() => setReturnModalState(null)}
          bill={returnModalState.bill}
          items={returnModalState.items}
          onReturnItems={executeReturnItems}
        />
      )}
    </div>
  );
}

function ReturnItemsModal({ isOpen, onClose, bill, items, onReturnItems }) {
  const [returnQuantities, setReturnQuantities] = useState({});
  const [isReturning, setIsReturning] = useState(false);

  if (!isOpen || !bill) return null;

  const returnableItems = items.filter(item => !isItemCuttable(item) && !isRebuiltScrews(item));
  const hasRebuiltScrews = items.some(isRebuiltScrews);

  const handleQtyChange = (item, delta) => {
    setReturnQuantities(prev => {
      const current = prev[item.id] || 0;
      const maxQty = Number(item.billable_quantity || item.actual_quantity || item.quantity);
      let newQty = current + delta;
      if (newQty < 0) newQty = 0;
      if (newQty > maxQty) newQty = maxQty;
      
      const updated = { ...prev, [item.id]: newQty };
      if (newQty === 0) delete updated[item.id];
      return updated;
    });
  };

  const handleCheckbox = (item) => {
    setReturnQuantities(prev => {
      if (prev[item.id]) {
        const updated = { ...prev };
        delete updated[item.id];
        return updated;
      } else {
        return { ...prev, [item.id]: Number(item.billable_quantity || item.actual_quantity || item.quantity) };
      }
    });
  };

  const handleSelectAll = () => {
    setReturnQuantities(prev => {
      const allSelected = returnableItems.length > 0 && returnableItems.every(i => prev[i.id] === Number(i.billable_quantity || i.actual_quantity || i.quantity));
      if (allSelected) {
        return {};
      }
      const updated = {};
      returnableItems.forEach(i => {
        updated[i.id] = Number(i.billable_quantity || i.actual_quantity || i.quantity);
      });
      return updated;
    });
  };

  const itemsToReturn = Object.keys(returnQuantities).map(id => {
    const item = items.find(i => i.id === id);
    return { ...item, returnQuantity: returnQuantities[id] };
  }).filter(Boolean);

  // Every saved line returned in full = the whole bill (an old bill's rebuilt screws line included)
  const savedLines = items.filter(item => !isRebuiltScrews(item));
  const isAll = savedLines.length > 0 && savedLines.length === itemsToReturn.length && savedLines.every(item => returnQuantities[item.id] === fullQty(item));
  const refundAmount = isAll && hasRebuiltScrews
    ? Number(bill.total_amount || 0)
    : itemsToReturn.reduce((sum, item) => sum + (Number(item.price_at_sale) * item.returnQuantity), 0);

  const handleConfirm = async () => {
    setIsReturning(true);
    try {
      await onReturnItems(itemsToReturn, isAll, bill);
    } finally {
      setIsReturning(false);
    }
  };

  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      title="Process Return & Refund"
      subtitle={`Bill #${billLabel(bill)} • ${formatDateTime(bill.created_at).datePart}${bill.customer_phone ? ` • Phone: ${bill.customer_phone}` : ''}`}
      titleId="return-items-title"
      size="lg"
      closeOnBackdrop
      zIndex={200}
      footer={(
        <div className="w-full flex flex-col gap-3">
          <div className="flex justify-between items-center">
            <span className="text-sm font-semibold text-[var(--text-secondary)]">Total Refund Amount:</span>
            <span className="text-2xl font-bold tabular-nums text-[var(--color-error)]">₹{formatINR(refundAmount, 2)}</span>
          </div>
          <div className="flex justify-end gap-2">
            <Button variant="secondary" onClick={onClose} disabled={isReturning}>
              Cancel
            </Button>
            <Button variant="danger" onClick={handleConfirm} disabled={itemsToReturn.length === 0} loading={isReturning} className="min-w-[140px]">
              {isAll ? 'Void Full Bill' : 'Confirm Return'}
            </Button>
          </div>
        </div>
      )}
    >
      <div>
        <div className="flex justify-between items-center mb-3">
          <p className="text-sm text-[var(--text-secondary)]">Select items and quantities to return:</p>
          {returnableItems.length > 1 && (
            <button
              type="button"
              onClick={handleSelectAll}
              className="text-xs font-semibold text-[var(--color-accent)] hover:underline"
            >
              {returnableItems.every(i => returnQuantities[i.id] === Number(i.billable_quantity || i.actual_quantity || i.quantity)) ? 'Deselect All' : 'Select All'}
            </button>
          )}
        </div>
        
        <div className="flex flex-col gap-3">
          {items.map(item => {
            const maxQty = Number(item.billable_quantity || item.actual_quantity || item.quantity);
            const returnQty = returnQuantities[item.id] || 0;
            const isSelected = returnQty > 0;
            const isCuttable = isItemCuttable(item);
            if (isRebuiltScrews(item)) {
              return (
                <div key={item.id} className="flex items-center justify-between gap-3 p-3 rounded-lg border text-sm" style={{ backgroundColor: isAll ? 'var(--color-accent-bg)' : 'var(--bg-secondary)', borderColor: isAll ? 'var(--color-accent)' : 'var(--border-light)' }}>
                  <div>
                    <div className="font-semibold text-[var(--text-primary)]">{lineName(item)}</div>
                    <div className="text-xs text-[var(--text-secondary)] tabular-nums">₹{formatINR(Number(item.price_at_sale), 2)} (old bill)</div>
                  </div>
                  <span className="text-xs font-semibold px-2.5 py-1 rounded-md bg-[var(--bg-tertiary)] border border-[var(--border-light)] text-[var(--text-secondary)] text-right">
                    {isAll ? 'Refunded with the full bill' : 'Refunded only with the full bill'}
                  </span>
                </div>
              );
            }

            return (
              <div key={item.id} className="flex flex-col gap-2 p-3 rounded-lg border transition-colors tabular-nums" style={{ backgroundColor: isSelected ? 'var(--color-accent-bg)' : 'var(--bg-secondary)', borderColor: isSelected ? 'var(--color-accent)' : 'var(--border-light)' }}>
                {/* Phones: the quantity buttons go under the name, so long names keep their width */}
                <div className="flex items-center justify-between gap-2 max-md:flex-col max-md:items-stretch">
                  <label className={`flex items-center gap-3 flex-1 min-w-0 ${isCuttable ? 'cursor-not-allowed opacity-60' : 'cursor-pointer'}`} onClick={(e) => { e.preventDefault(); if (!isCuttable) handleCheckbox(item); }}>
                    <input 
                      type="checkbox" 
                      checked={isSelected} 
                      readOnly
                      disabled={isCuttable}
                      className="w-4 h-4 rounded-md cursor-pointer pointer-events-none"
                      style={{ accentColor: 'var(--color-accent)' }}
                    />
                    <div>
                      <div className="text-sm font-semibold text-[var(--text-primary)]">{lineName(item)}</div>
                      <div className="text-xs text-[var(--text-secondary)] tabular-nums">
                        {Number(item.free_amount) > 0
                          ? `Given free (₹${formatINR(Number(item.free_amount), 2)}) · nothing to refund`
                          : `Sold at: ₹${formatINR(Number(item.price_at_sale), 2)}/${unitText(item.unit)}`}
                      </div>
                    </div>
                  </label>

                  {isCuttable ? (
                    <div className="flex items-center">
                      <span className="text-xs font-semibold px-2.5 py-1 rounded-md bg-[var(--bg-tertiary)] border border-[var(--border-light)] text-[var(--text-secondary)]">
                        Non-returnable (Cut Item)
                      </span>
                    </div>
                  ) : (
                    <div className="flex items-center gap-2 max-md:self-end">
                      <button 
                        type="button"
                        onClick={() => handleQtyChange(item, -1)} 
                        disabled={returnQty <= 0} 
                        className="tap-area relative w-7 h-7 max-md:w-10 max-md:h-10 rounded-md border border-[var(--border-medium)] flex items-center justify-center bg-[var(--bg-secondary)] text-[var(--text-primary)] disabled:opacity-40 hover:bg-[var(--bg-hover)] transition-colors text-sm font-bold"
                      >
                        -
                      </button>
                      <input
                        type="number" inputMode="decimal"
                        aria-label={`Quantity of ${lineName(item)} to return`}
                        min="0"
                        max={maxQty}
                        value={returnQty}
                        onChange={(e) => {
                          const val = Number(e.target.value);
                          if (val >= 0 && val <= maxQty) {
                            setReturnQuantities(prev => {
                              const updated = { ...prev, [item.id]: val };
                              if (val === 0) delete updated[item.id];
                              return updated;
                            });
                          }
                        }}
                        className="w-12 h-7 max-md:h-10 text-center font-bold text-sm rounded-md border border-[var(--border-medium)] bg-[var(--bg-input)] text-[var(--text-primary)] focus:outline-none"
                      />
                      <button 
                        type="button"
                        onClick={() => handleQtyChange(item, 1)} 
                        disabled={returnQty >= maxQty} 
                        className="tap-area relative w-7 h-7 max-md:w-10 max-md:h-10 rounded-md border border-[var(--border-medium)] flex items-center justify-center bg-[var(--bg-secondary)] text-[var(--text-primary)] disabled:opacity-40 hover:bg-[var(--bg-hover)] transition-colors text-sm font-bold"
                      >
                        +
                      </button>
                    </div>
                  )}
                </div>
                
                <div className="flex justify-between items-center text-xs pt-2 border-t border-[var(--border-light)]">
                  <span className="text-[var(--text-secondary)]">Purchased: {maxQty} {unitText(item.unit)}</span>
                  {!isCuttable && (
                    <span className="font-bold text-[var(--text-primary)] tabular-nums">Item Refund: ₹{formatINR((Number(item.price_at_sale) * returnQty), 2)}</span>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      </div>

    </Modal>
  );
}