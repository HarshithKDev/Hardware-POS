import { useState, useEffect, useMemo, useCallback, useRef, forwardRef } from 'react';
import { getPerformedBy, formatINR } from './utils';
import { TableVirtuoso } from 'react-virtuoso';
import { EmptyState, LoadFailed } from './SharedUI';
import PrintBatchModal from './PrintBatchModal';
import CreateBatchModal from './CreateBatchModal';
import { supabase } from './supabaseClient';
import { getInventoryByQuery, saveInventoryBatch, getInventoryItemByBarcode, getLocalCategories, setLocalCategories, getLocalSubcategories, setLocalSubcategories, savedListSeed } from './services/db';
import { useQuery, useQueryClient, keepPreviousData } from '@tanstack/react-query';
import { ConfirmDialog } from './Dialog';
import { useApp } from './AppContext';
import { debounce, useSessionState } from './utils';
import { productEditChanges } from './services/productEdit';
import { STALE_TIME_5MIN } from './constants';
import InventoryRow from './InventoryRow';
import BatchDetailsModal from './BatchDetailsModal';
import { buttonClass, TableSkeleton, SortControl, SortTh, FilterToggle } from './components/ui';
import { useMediaQuery, usePhoneLayout, useTwoColumnCards, inPairs } from './hooks/useMediaQuery';
import { ClipboardList, Search } from 'lucide-react';

export default function OwnerInventory({ viewType, onOpenBatchDetails, onFilteredChange, listPlace }) {
  // Phones: the dropdown filters and sorting open with the Filter button next to the search box
  const [filtersOpen, setFiltersOpen] = useState(false);
  // Small laptops (under 1280px): category and sub-category go under the item name instead of in their own columns
  const isWide = useMediaQuery('(min-width: 1280px)');
  const { showAlert, showConfirm, shopSettings, isWarehouseDisabled } = useApp();
  const shopId = shopSettings?.id || localStorage.getItem('shop_id');

  const [inventorySearch, setInventorySearch] = useSessionState(`pos_inv_search_${shopId}_${viewType}`, '');
  const [debouncedSearch, setDebouncedSearch] = useSessionState(`pos_inv_debounced_${shopId}_${viewType}`, () => inventorySearch || '');
  const [sortOption, setSortOption] = useSessionState(`pos_inv_sort_${shopId}_${viewType}`, 'barcode-asc');
  const [filterCategory, setFilterCategory] = useSessionState(`pos_inv_cat_${shopId}_${viewType}`, '');
  const [filterSubcategory, setFilterSubcategory] = useSessionState(`pos_inv_subcat_${shopId}_${viewType}`, '');
  const [selectedBarcodes, setSelectedBarcodes] = useState([]);
  const [batchModalBarcode, setBatchModalBarcode] = useState(null);
  const [isGlobalEditMode, setIsGlobalEditMode] = useState(false);
  const [bulkEditData, setBulkEditData] = useState({});
  const [printModal, setPrintModal] = useState({ isOpen: false, item: null, batch: null });
  const [createBatchModal, setCreateBatchModal] = useState({ isOpen: false, item: null });
  const [batchToDelete, setBatchToDelete] = useState(null);
  const [isSelectionMode, setIsSelectionMode] = useState(false);

  const handleResetFilters = useCallback(() => {
    setInventorySearch('');
    setDebouncedSearch('');
    setSortOption('barcode-asc');
    setFilterCategory('');
    setFilterSubcategory('');
    setSelectedBarcodes([]);
    setIsSelectionMode(false);
    setIsGlobalEditMode(false);
    try {
      window.sessionStorage.removeItem(`pos_inv_search_${shopId}_${viewType}`);
      window.sessionStorage.removeItem(`pos_inv_debounced_${shopId}_${viewType}`);
      window.sessionStorage.removeItem(`pos_inv_sort_${shopId}_${viewType}`);
      window.sessionStorage.removeItem(`pos_inv_cat_${shopId}_${viewType}`);
      window.sessionStorage.removeItem(`pos_inv_subcat_${shopId}_${viewType}`);
    } catch (e) {}
  }, [shopId, viewType, setInventorySearch, setDebouncedSearch, setSortOption, setFilterCategory, setFilterSubcategory]);

  // The page title (outside this list) offers Reset only when there is something to reset
  const isFiltered = Boolean(inventorySearch || filterCategory || filterSubcategory) || sortOption !== 'barcode-asc';
  useEffect(() => {
    onFilteredChange?.(isFiltered);
    return () => onFilteredChange?.(false);
  }, [isFiltered, onFilteredChange]);

  useEffect(() => {
    const handleReset = () => handleResetFilters();
    window.addEventListener('reset_inventory_filters', handleReset);
    return () => window.removeEventListener('reset_inventory_filters', handleReset);
  }, [handleResetFilters]);

  useEffect(() => {
    const handleOpenCreateBatchModal = (e) => setCreateBatchModal({ isOpen: true, item: e.detail });
    window.addEventListener('openCreateBatchModal', handleOpenCreateBatchModal);
    return () => window.removeEventListener('openCreateBatchModal', handleOpenCreateBatchModal);
  }, []);

  const queryClient = useQueryClient();

  useEffect(() => {
    // Reconcile and pull remote items on mount to ensure immediate consistency
    import('./services/sync').then(({ syncInventoryToLocal, reconcileDeletedItems }) => {
      if (navigator.onLine) {
        const forceFull = !sessionStorage.getItem('owner_inv_synced');
        syncInventoryToLocal('owner', { forceFull }).then(() => {
          sessionStorage.setItem('owner_inv_synced', 'true');
          queryClient.invalidateQueries({ queryKey: ['inventory'] });
        });
      }
      reconcileDeletedItems('owner').then(() => {
        queryClient.invalidateQueries({ queryKey: ['inventory'] });
      });
    }).catch(err => console.warn('Sync on mount error:', err));

    const handleSyncComplete = () => {
      queryClient.invalidateQueries({ queryKey: ['inventory'] });
    };
    window.addEventListener('inventory_sync_complete', handleSyncComplete);
    return () => window.removeEventListener('inventory_sync_complete', handleSyncComplete);
  }, [queryClient]);

  // Debounced search (fixes #17)
  const debouncedSetSearch = useMemo(
    () => debounce((val) => setDebouncedSearch(val), 300),
    [setDebouncedSearch]
  );

  useEffect(() => {
    if (inventorySearch && debouncedSearch !== inventorySearch) {
      setDebouncedSearch(inventorySearch);
    }
  }, [inventorySearch, debouncedSearch, setDebouncedSearch]);

  const handleSearchChange = useCallback((e) => {
    setInventorySearch(e.target.value);
    debouncedSetSearch(e.target.value);
  }, [debouncedSetSearch, setInventorySearch]);

  const { data: categories = [] } = useQuery({
    queryKey: ['categories', shopId],
    queryFn: async () => {
      let query = supabase.from('categories').select('name').order('name', { ascending: true });
      if (shopId) {
        query = query.eq('shop_id', shopId);
      }
      const { data, error } = await query;
      if (error) throw error;
      const res = data || [];
      if (res.length > 0) setLocalCategories(shopId, res);
      return res;
    },
    ...savedListSeed(() => getLocalCategories(shopId)),
    staleTime: STALE_TIME_5MIN,
  });

  const { data: subcategories = [] } = useQuery({
    queryKey: ['subcategories', shopId],
    queryFn: async () => {
      let query = supabase.from('subcategories').select('name, category_name').order('name', { ascending: true });
      if (shopId) {
        query = query.eq('shop_id', shopId);
      }
      const { data, error } = await query;
      if (error) throw error;
      const res = data || [];
      if (res.length > 0) setLocalSubcategories(shopId, res);
      return res;
    },
    ...savedListSeed(() => getLocalSubcategories(shopId)),
    staleTime: STALE_TIME_5MIN,
  });

  const handleCategoryChange = useCallback((e) => {
    setFilterCategory(e.target.value);
    setFilterSubcategory('');
  }, [setFilterCategory, setFilterSubcategory]);

  const availableSubcategories = useMemo(() => {
    if (!subcategories || !Array.isArray(subcategories)) return [];
    if (filterCategory) {
      return subcategories.filter(s => s.category_name === filterCategory);
    }
    const seen = new Set();
    return subcategories.filter(s => {
      if (!s.name || seen.has(s.name)) return false;
      seen.add(s.name);
      return true;
    });
  }, [subcategories, filterCategory]);

  const { data: inventoryData, isLoading, refetch: refetchInventory } = useQuery({
    queryKey: ['inventory', shopId, viewType, debouncedSearch, sortOption, filterCategory, filterSubcategory],
    queryFn: async () => {
      if (!navigator.onLine) {
        // Fallback or primarily use local IDB
      }
      // Actually, since we sync to local IDB in the background, we can just query IDB directly for lightning fast pagination!
      const { data, totalCount, catalogUnavailable } = await getInventoryByQuery({
        limit: 1000000,
        offset: 0,
        search: debouncedSearch,
        category: filterCategory,
        subcategory: filterSubcategory,
        sortOption: sortOption,
        viewType: viewType === 'recycle' ? 'warehouse' : viewType,
        status: viewType === 'recycle' ? 'deactivated' : 'active'
      });
      return { items: data || [], total: totalCount || 0, catalogUnavailable: Boolean(catalogUnavailable) };
    },
    staleTime: STALE_TIME_5MIN,
    placeholderData: keepPreviousData,
  });

  const handleSortClick = (column) => {
    if (sortOption.startsWith(column)) {
      setSortOption(sortOption.endsWith('-asc') ? `${column}-desc` : `${column}-asc`);
    } else {
      setSortOption(`${column}-asc`);
    }
  };

  const handleRestore = (barcode) => {
    const itemToRestore = items.find(i => i.barcode === barcode);
    const itemName = itemToRestore?.name || barcode;
    showConfirm(`Restore ${itemName}?`, async () => {
      const itemToRestore = items.find(i => i.barcode === barcode);
      const shopId = localStorage.getItem('shop_id');
      let resQuery = supabase.from('product_master').update({ is_active: true }).eq('barcode', barcode);
      if (shopId) {
        resQuery = resQuery.eq('shop_id', shopId);
      }
      const { error } = await resQuery;
      if (error) {
        showAlert(error.message, "Error Restoring Item");
      } else {
        if (itemToRestore) {
          await supabase.from('audit_logs').insert([{
            action_type: 'RESTORE',
            barcode: barcode,
            item_name: itemToRestore.name,
            changes: `${itemToRestore.name} was restored from Recycle Bin`,
            performed_by: getPerformedBy()
          }]);
        }
        try {
          const localItem = await getInventoryItemByBarcode(barcode);
          if (localItem) {
            await saveInventoryBatch([{ ...localItem, is_active: true }]);
          }
        } catch (e) {
          console.error("Local IDB restore failed", e);
        }
        queryClient.invalidateQueries({ queryKey: ['inventory'] });
        showAlert(`${itemToRestore?.name || barcode} restored.`, "Item Restored");
      }
    }, 'Restore Item', 'Restore', 'Cancel', false);
  };

  const toggleSelect = (barcode) => {
    setSelectedBarcodes(prev => {
      const next = prev.includes(barcode) ? prev.filter(b => b !== barcode) : [...prev, barcode];
      if (next.length === 0 && window.innerWidth < 1024) {
        setIsSelectionMode(false);
      }
      return next;
    });
  };

  const handleLongPress = useCallback((barcode) => {
    setIsSelectionMode(true);
    setSelectedBarcodes(prev => prev.includes(barcode) ? prev : [...prev, barcode]);
  }, []);

  const toggleSelectAll = (e) => {
    if (e.target.checked) {
      setSelectedBarcodes(items.map(i => i.barcode));
    } else {
      setSelectedBarcodes([]);
      setIsGlobalEditMode(false);
    }
  };

  const startBulkEdit = () => {
    const edits = {};
    selectedBarcodes.forEach(bc => {
      const item = items.find(i => i.barcode === bc);
      if (item) edits[bc] = { ...item };
    });
    setBulkEditData(edits);
    setIsGlobalEditMode(true);
  };

  const cancelBulkEdit = () => {
    setIsGlobalEditMode(false);
    setBulkEditData({});
  };

  const handleBulkEditChange = (barcode, field, value) => {
    setBulkEditData(prev => {
      const existing = prev[barcode] || items.find(i => i.barcode === barcode) || { barcode };
      return {
        ...prev,
        [barcode]: { ...existing, [field]: value }
      };
    });
  };

  const handleDeleteBatch = (batchId) => {
    setBatchToDelete(batchId);
  };

  const confirmDeleteBatch = async () => {
    if (!batchToDelete) return;
    const deletingId = batchToDelete;
    try {
      // 1. Delete from remote Supabase (attempt hard delete first, fallback to soft delete)
      let deletedRemotely = false;
      try {
        let delQuery = supabase.from('inventory_batches').delete().eq('batch_id', deletingId);
        if (shopId) delQuery = delQuery.eq('shop_id', shopId);
        const { error: delErr } = await delQuery;
        if (!delErr) deletedRemotely = true;
      } catch (e) {
        console.warn('Hard delete failed, falling back to soft delete', e);
      }

      if (!deletedRemotely) {
        let updateQuery = supabase.from('inventory_batches').update({ is_active: false }).eq('batch_id', deletingId);
        if (shopId) updateQuery = updateQuery.eq('shop_id', shopId);
        const { error: updErr } = await updateQuery;
        if (updErr) throw updErr;
      }

      const itemToLog = items.find(i => i.batches && i.batches.some(b => b.batch_id === deletingId));
      if (itemToLog) {
        try {
          let bumpQuery = supabase.from('product_master').update({ updated_at: new Date().toISOString() }).eq('barcode', itemToLog.barcode);
          if (shopId) bumpQuery = bumpQuery.eq('shop_id', shopId);
          await bumpQuery;
        } catch (e) {}
      }

      try {
        const batchNum = itemToLog?.batches?.find(b => b.batch_id === deletingId)?.batch_number || 'Unknown';
        await supabase.from('audit_logs').insert([{
          shop_id: shopId,
          action_type: 'DELETE',
          barcode: itemToLog ? itemToLog.barcode : 'Unknown',
          item_name: itemToLog ? itemToLog.name : 'Unknown Item',
          changes: `Deleted Batch #${batchNum}`,
          performed_by: getPerformedBy()
        }]);
      } catch (err) {
        console.error("Failed to log batch deletion", err);
      }
      
      // Instantly update IndexedDB cache
      const { initDB, saveInventoryBatch } = await import('./services/db.js');
      const db = await initDB();
      const allItems = await db.getAll('product_master');
      const itemToUpdate = allItems.find(i => i.batches && i.batches.some(b => b.batch_id === deletingId));
      if (itemToUpdate) {
        itemToUpdate.batches = (itemToUpdate.batches || []).filter(b => b.batch_id !== deletingId && b.is_active !== false);
        await saveInventoryBatch([itemToUpdate]);
      }

      // Update React Query cache directly
      queryClient.setQueriesData({ queryKey: ['inventory_item'] }, (old) => {
        if (!old) return old;
        return {
          ...old,
          batches: (old.batches || []).filter(b => b.batch_id !== deletingId && b.is_active !== false)
        };
      });
      
      queryClient.invalidateQueries({ queryKey: ['inventory'] });
      queryClient.invalidateQueries({ queryKey: ['inventory_item'] });
    } catch (err) {
      console.error(err);
      showAlert("Failed to delete batch: " + err.message, "Couldn't delete batch");
    } finally {
      setBatchToDelete(null);
    }
  };

  const saveBulkEdits = async () => {
    // Work out what really changed for each product (never write the whole on-screen copy:
    // it carries the batch list and stock totals, which are not product columns)
    const plans = Object.values(bulkEditData)
      .map(edited => {
        const original = items.find(i => i.barcode === edited.barcode);
        return { original, edited, ...productEditChanges(original, edited) };
      })
      .filter(p => p.original);
    const invalid = plans.find(p => p.error);
    if (invalid) {
      showAlert(invalid.error, 'Check the values');
      return;
    }
    const toSave = plans.filter(p => Object.keys(p.changes).length > 0);
    if (toSave.length === 0) {
      setIsGlobalEditMode(false);
      setBulkEditData({});
      showAlert('Nothing was changed.', 'No changes');
      return;
    }

    const saved = [];
    const failed = [];
    for (const p of toSave) {
      try {
        let q = supabase.from('product_master').update(p.changes).eq('barcode', p.original.barcode);
        if (shopId) q = q.eq('shop_id', shopId);
        const { error } = await q;
        if (error) throw error;

        let batches = p.original.batches;
        if (p.batchCost) {
          let bq = supabase.from('inventory_batches')
            .update({ purchase_cost: p.batchCost.purchase_cost })
            .eq('batch_id', p.batchCost.batch_id);
          if (shopId) bq = bq.eq('shop_id', shopId);
          const { error: bErr } = await bq;
          if (bErr) throw bErr;
          batches = (batches || []).map(b => (b.batch_id === p.batchCost.batch_id ? { ...b, purchase_cost: p.batchCost.purchase_cost } : b));
        }
        saved.push({ ...p, local: { ...p.original, ...p.changes, batches } });
      } catch (err) {
        failed.push(`${p.original.name || p.original.barcode}: ${err.message}`);
      }
    }

    if (saved.length > 0) {
      // Keep this device's copy in step (the next sync brings the same values)
      await saveInventoryBatch(saved.map(p => p.local));
      const describe = (c) => Object.entries(c).map(([k, v]) => (
        k === 'cost_price' ? `Cost Price: ₹${formatINR(v ?? 0, 2)}` : `${k.replace('_', ' ')}: ${v ?? '—'}`
      )).join(', ');
      await supabase.from('audit_logs').insert(saved.map(p => ({
        shop_id: shopId,
        action_type: 'UPDATE',
        barcode: p.original.barcode,
        item_name: p.local.name,
        changes: `Item updated via Global Edit (${describe(p.changes)})`,
        performed_by: getPerformedBy()
      })));
      queryClient.invalidateQueries({ queryKey: ['inventory'] });
      queryClient.invalidateQueries({ queryKey: ['inventory_item'] });
    }

    if (failed.length > 0) {
      // Keep edit mode open so nothing typed is lost
      showAlert(`${saved.length} saved. Could not save:\n${failed.join('\n')}`, 'Some items were not saved');
      return;
    }
    setIsGlobalEditMode(false);
    setBulkEditData({});
    setSelectedBarcodes([]);
    const keptCosts = saved.filter(p => p.costKeptOnBatches).map(p => p.local.name);
    showAlert(
      `Updated ${saved.length} ${saved.length === 1 ? 'item' : 'items'}.`
        + (keptCosts.length ? `\n\nNew cost price will apply to new stock. ${keptCosts.join(', ')} ${keptCosts.length === 1 ? 'has' : 'have'} several batches, so each batch keeps its own cost (change it in the item's batches if needed).` : ''),
      'Saved'
    );
  };

  const bulkDelete = () => {
    const isRecycle = viewType === 'recycle';
    const actionText = isRecycle ? 'restore' : 'delete permanently';
    const title = isRecycle ? 'Restore Items' : 'Delete Items';
    const confirmLabel = isRecycle ? 'Restore' : 'Delete';
    showConfirm(`${actionText.charAt(0).toUpperCase() + actionText.slice(1)} ${selectedBarcodes.length} items?`, async () => {
      const updateValue = isRecycle ? true : false;
      const shopId = localStorage.getItem('shop_id');
      let bulkQuery = supabase.from('product_master').update({ is_active: updateValue }).in('barcode', selectedBarcodes);
      if (shopId) {
        bulkQuery = bulkQuery.eq('shop_id', shopId);
      }
      const { error } = await bulkQuery;
      
      if (error) {
        showAlert(error.message, `Error ${isRecycle ? 'Restoring' : 'Removing'} Items`);
      } else {
        try {
          const localItems = await Promise.all(selectedBarcodes.map(bc => getInventoryItemByBarcode(bc)));
          const validLocalItems = localItems.filter(Boolean);
          
          if (validLocalItems.length > 0) {
            const auditLogs = validLocalItems.map(item => ({
              action_type: isRecycle ? 'RESTORE' : 'DELETE',
              barcode: item.barcode,
              item_name: item.name,
              changes: `${item.name} was ${isRecycle ? 'restored from' : 'moved to'} Recycle Bin`,
              performed_by: getPerformedBy()
            }));
            await supabase.from('audit_logs').insert(auditLogs);
            
            const updatedItemsToSave = validLocalItems.map(item => ({ ...item, is_active: updateValue }));
            await saveInventoryBatch(updatedItemsToSave);
          }
        } catch (e) {
          console.error("Bulk remove/restore operations failed", e);
        }
        
        queryClient.invalidateQueries({ queryKey: ['inventory'] });
        setSelectedBarcodes([]);
        setIsGlobalEditMode(false);
        showAlert(`${selectedBarcodes.length} ${selectedBarcodes.length === 1 ? 'item' : 'items'} ${isRecycle ? 'restored' : 'removed'}.`, "Success");
      }
    }, title, confirmLabel, 'Cancel', !isRecycle);
  };

  const items = inventoryData?.items || [];
  // Tablets and phones held sideways: two cards per row, so each list row holds two items
  const twoColumns = useTwoColumnCards();
  const isPhone = usePhoneLayout();
  const rows = twoColumns ? inPairs(items) : items;

  // Back from an item returns to the same place in the list. listPlace is where it was left
  // ({ layout, state }); it is used once, so a later search still starts at the top.
  const listRef = useRef(null);
  const listLayout = twoColumns ? 'pairs' : 'single';
  const [place, setPlace] = useState(listPlace || null);
  const hasRows = rows.length > 0;
  useEffect(() => {
    if (!place || !hasRows) return undefined;
    const used = setTimeout(() => setPlace(null), 1000);
    return () => clearTimeout(used);
  }, [place, hasRows]);
  const openBatchDetails = (item) => {
    let left = null;
    listRef.current?.getState?.(state => { left = { layout: listLayout, state }; });
    onOpenBatchDetails(item, left);
  };

  const tableComponents = useMemo(() => ({
    Table: (props) => (
      <table
        {...props}
        className={`w-full text-center border-collapse table-fixed ${props.className || ''}`}
        style={{ ...props.style }}
      />
    ),
    TableHead: forwardRef((props, ref) => (
      <thead
        ref={ref}
        {...props}
        className="hidden md:table-header-group sticky top-0 z-20 glass-header"
        style={{
          ...props.style,
          borderBottom: '1px solid var(--border-medium)',
          backgroundColor: 'var(--bg-tertiary)'
        }}
      />
    )),
    TableRow: ({ item, context, ...props }) => {
      if (!item) return <tr {...props} />;
      if (Array.isArray(item)) return <tr {...props} className="grid grid-cols-2 gap-2 pb-2" />;
      const isSelected = context?.selectedBarcodes?.includes(item.barcode);
      const isEdit = context?.isGlobalEditMode && isSelected && context?.viewType === 'warehouse';
      return (
        <tr
          {...props}
          className={`hover-row premium-hover ${context?.isSelectionMode ? 'cursor-pointer' : ''} ${isSelected ? 'selected' : ''} block md:table-row bg-[var(--bg-secondary)] md:bg-transparent rounded-lg md:rounded-none border md:border-b md:border-t-0 md:border-l-0 md:border-r-0 border-[var(--border-medium)] md:border-[var(--border-medium)] mb-2 md:mb-0 relative md:static ${isEdit ? 'transition-none' : ''}`}
          style={{
            ...props.style,
            borderBottom: '1px solid var(--border-medium)',
            ...(isEdit ? { backgroundColor: 'var(--bg-tertiary)' } : {})
          }}
          onClick={() => {
            if (context?.isSelectionMode && item?.barcode) {
              context.toggleSelect(item.barcode);
            }
          }}
        >
          {props.children}
        </tr>
      );
    },
    FillerRow: ({ height, context }) => (
      <tr className="block md:table-row" style={{ height: `${height}px` }}>
        {/* Exactly as many columns as the table has: more would take width away from the item name */}
        <td colSpan={context?.columnCount || 7} className="block md:table-cell" style={{ height: `${height}px`, padding: 0, border: 0, margin: 0 }} />
      </tr>
    )
  }), []);

  const listSort = { key: sortOption.replace(/-(asc|desc)$/, ''), dir: sortOption.endsWith('-desc') ? 'desc' : 'asc' };
  const activeFilters = (filterCategory ? 1 : 0) + (filterSubcategory ? 1 : 0);

  const fixedHeaderContent = useCallback(() => (
    <tr className="h-10 text-2xs font-semibold uppercase tracking-wider" style={{ color: 'var(--text-secondary)' }}>
      {isSelectionMode && (
        <th className="p-3 w-12 text-center" style={{ borderRight: '1px solid var(--border-medium)' }}>
          <input type="checkbox" checked={items.length > 0 && selectedBarcodes.length === items.length} onChange={toggleSelectAll} aria-label="Select all items" className="w-4 h-4 rounded-md text-accent focus:ring-accent cursor-pointer" />
        </th>
      )}
      {/* Fixed-width columns are kept narrow so the item name gets the rest. The same widths are on the cells in InventoryRow. */}
      <SortTh label="Barcode" sortKey="barcode" sort={listSort} onSort={handleSortClick} className="p-2 w-28 text-center" style={{ borderRight: '1px solid var(--border-medium)' }} />
      <SortTh label="Item Name" sortKey="name" sort={listSort} onSort={handleSortClick} className="p-2 text-center" style={{ borderRight: '1px solid var(--border-medium)' }} />
      <SortTh label="Category" sortKey="category" sort={listSort} onSort={handleSortClick} className="p-2 hidden xl:table-cell w-36 text-center" style={{ borderRight: '1px solid var(--border-medium)' }} />
      <SortTh label="Sub-category" sortKey="subcategory" sort={listSort} onSort={handleSortClick} className="p-2 hidden xl:table-cell w-36 text-center" style={{ borderRight: '1px solid var(--border-medium)' }} />
      <th className="p-2 w-28 text-center" style={{ borderRight: '1px solid var(--border-medium)' }}>Batches</th>
      {!isWarehouseDisabled && (
        <SortTh label="Warehouse" sortKey="whsestock" sort={listSort} onSort={handleSortClick} className="p-2 w-28 text-center" style={{ borderRight: '1px solid var(--border-medium)' }} />
      )}
      <SortTh label={isWarehouseDisabled ? 'Stock' : 'Store'} sortKey="storestock" sort={listSort} onSort={handleSortClick} className="p-2 w-24 text-center" style={{ borderRight: '1px solid var(--border-medium)' }} />
      <th className="p-2 w-24 text-center">Actions</th>
    </tr>
    // sortOption kept so the header's sort arrows always redraw when the sort changes
    // eslint-disable-next-line react-hooks/exhaustive-deps
  ), [isSelectionMode, items.length, selectedBarcodes.length, sortOption, handleSortClick, toggleSelectAll, isWarehouseDisabled]);

  return (
    <div className="flex flex-col flex-1 h-full animate-fade-in w-full relative">
      {selectedBarcodes.length > 0 ? (
        <div className="flex flex-wrap items-center justify-between gap-2 p-3 mb-4 rounded-lg bg-[var(--bg-tertiary)] border border-[var(--color-accent)]">
          <div className="text-sm font-semibold text-[var(--text-primary)]">
            {selectedBarcodes.length} {selectedBarcodes.length === 1 ? 'item' : 'items'} selected
          </div>
          <div className="flex flex-wrap gap-2">
            {isGlobalEditMode ? (
              <>
                <button onClick={saveBulkEdits} className={buttonClass({ variant: 'primary', size: 'sm' })}>
                  Save Changes
                </button>
                <button onClick={cancelBulkEdit} className={buttonClass({ variant: 'secondary', size: 'sm' })}>
                  Cancel
                </button>
              </>
            ) : (
              <>
                {viewType === 'warehouse' && (
                  <button onClick={startBulkEdit} className={buttonClass({ variant: 'secondary', size: 'sm' })}>
                    Edit Selected
                  </button>
                )}
                <button onClick={bulkDelete} className={buttonClass({ variant: viewType === 'recycle' ? 'success' : 'danger', size: 'sm' })}>
                  {viewType === 'recycle' ? 'Restore Selected' : 'Delete Selected'}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setSelectedBarcodes([]);
                    setIsSelectionMode(false);
                  }}
                  className={buttonClass({ variant: 'secondary', size: 'sm', className: 'md:hidden' })}
                >
                  Cancel
                </button>
              </>
            )}
          </div>
        </div>
      ) : (
        <div className="flex flex-col gap-4 mb-3 md:mb-4">
          <div className="flex flex-col md:flex-row gap-2">
            <div className="flex gap-2 flex-1 min-w-0">
              <div className="relative flex-1 min-w-0">
                <Search className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none text-[var(--text-tertiary)]" aria-hidden="true" />
                <input
                  type="text"
                  placeholder="Search barcode or name…"
                  value={inventorySearch}
                  onChange={handleSearchChange}
                  className="h-11 md:h-10 pl-9 pr-3 text-sm w-full focus:outline-none rounded-md"
                  style={{ border: '1px solid var(--border-input)', backgroundColor: 'var(--bg-input)', color: 'var(--text-primary)' }}
                  aria-label="Search inventory"
                />
              </div>
              <FilterToggle open={filtersOpen} onToggle={() => setFiltersOpen(v => !v)} count={activeFilters} controls="inventory-filters" />
            </div>
            
            <div id="inventory-filters" className={`${filtersOpen ? 'grid' : 'hidden'} grid-cols-1 sm:grid-cols-2 md:flex gap-2 w-full md:w-auto`}>
              <div className="w-full md:w-48 lg:w-52 shrink-0">
                <select
                  value={filterCategory}
                  onChange={handleCategoryChange}
                  className="w-full h-11 md:h-10 pl-3 pr-8 text-sm focus:outline-none rounded-md cursor-pointer truncate"
                  style={{ border: '1px solid var(--border-input)', backgroundColor: 'var(--bg-input)', color: 'var(--text-primary)' }}
                  aria-label="Filter by category"
                >
                  <option value="">All Categories</option>
                  {categories?.map((c) => {
                    const name = typeof c === 'string' ? c : (c?.name || '');
                    if (!name) return null;
                    return <option key={name} value={name}>{name}</option>;
                  })}
                </select>
              </div>

              <div className="w-full md:w-48 lg:w-52 shrink-0">
                <select
                  value={filterSubcategory}
                  onChange={(e) => setFilterSubcategory(e.target.value)}
                  className="w-full h-11 md:h-10 pl-3 pr-8 text-sm focus:outline-none rounded-md cursor-pointer truncate disabled:opacity-50"
                  style={{ border: '1px solid var(--border-input)', backgroundColor: 'var(--bg-input)', color: 'var(--text-primary)' }}
                  aria-label="Filter by sub-category"
                  disabled={availableSubcategories.length === 0}
                >
                  <option value="">
                    {availableSubcategories.length === 0 && filterCategory ? 'No Sub-categories' : 'All Sub-categories'}
                  </option>
                  {availableSubcategories.map((s) => {
                    const name = typeof s === 'string' ? s : (s?.name || '');
                    if (!name) return null;
                    return <option key={name} value={name}>{name}</option>;
                  })}
                </select>
              </div>
            </div>

            {/* Phones: the table headers (tap to sort) are hidden, so the order is picked here */}
            <SortControl
              className={`md:hidden w-full ${filtersOpen ? '' : 'hidden'}`}
              options={[
                { key: 'barcode', label: 'Barcode', textual: true },
                { key: 'name', label: 'Name', textual: true },
                { key: 'category', label: 'Category', textual: true },
                { key: 'subcategory', label: 'Sub-category', textual: true },
                ...(isWarehouseDisabled ? [] : [{ key: 'whsestock', label: 'Warehouse qty', dir: 'asc' }]),
                { key: 'storestock', label: isWarehouseDisabled ? 'Stock qty' : 'Store qty', dir: 'asc' },
              ]}
              sort={listSort}
              onChange={({ key, dir }) => setSortOption(`${key || 'barcode'}-${dir}`)}
            />

            {/* Select Items button: desktop only, since mobile uses long-press */}
            <button
              onClick={() => {
                if (isSelectionMode) {
                  setSelectedBarcodes([]);
                  setIsGlobalEditMode(false);
                }
                setIsSelectionMode(!isSelectionMode);
              }}
              className="hidden md:flex h-11 md:h-10 px-4 text-sm font-medium rounded-md items-center justify-center gap-2 transition-colors shrink-0 cursor-pointer"
              style={{ 
                backgroundColor: isSelectionMode ? 'var(--color-accent-bg)' : 'var(--bg-secondary)', 
                color: isSelectionMode ? 'var(--color-accent)' : 'var(--text-secondary)',
                border: `1px solid ${isSelectionMode ? 'var(--color-accent)' : 'var(--border-input)'}`
              }}
            >
              <ClipboardList className="w-4 h-4" aria-hidden="true" />
              <span>{isSelectionMode ? 'Cancel Selection' : 'Select Items'}</span>
            </button>
          </div>
        </div>
      )}

            <div className="page-scroll-list flex-1 min-h-[300px] md:rounded-lg overflow-hidden flex flex-col md:border border-[var(--border-light)] bg-transparent">
        {isLoading ? (
          <TableSkeleton rows={10} cols={6} label="Loading inventory…" />
        ) : items.length === 0 && inventoryData?.catalogUnavailable ? (
          <LoadFailed what="the product list (this device has no saved copy yet)" onRetry={() => refetchInventory()} />
        ) : items.length === 0 ? (
          <EmptyState message="No items found matching the search." icon="search" />
        ) : (
          <TableVirtuoso
            key={listLayout}
            ref={listRef}
            restoreStateFrom={place?.layout === listLayout ? place.state : undefined}
            data={rows}
            computeItemKey={(index, row) => (Array.isArray(row) ? row[0]?.barcode : row?.barcode) || index}
            useWindowScroll={false}
            style={{ height: '100%', width: '100%' }}
            className="overflow-x-hidden"
            defaultItemHeight={isPhone ? 84 : 60}
            increaseViewportBy={{ top: 300, bottom: 300 }}
            fixedHeaderContent={fixedHeaderContent}
            components={tableComponents}
            context={{
              columnCount: (isWide ? 7 : 5) + (isWarehouseDisabled ? 0 : 1) + (isSelectionMode ? 1 : 0),
              isSelectionMode,
              selectedBarcodes,
              isGlobalEditMode,
              viewType,
              toggleSelect
            }}
            itemContent={(index, row) => (Array.isArray(row) ? row : [row]).map(item => (
              <InventoryRow
                key={item.barcode}
                asCard={Array.isArray(row)}
                item={item}
                viewType={viewType}
                categories={categories}
                subcategories={subcategories}
                isSelected={selectedBarcodes.includes(item.barcode)}
                onSelect={toggleSelect}
                isGlobalEditMode={isGlobalEditMode}
                editData={bulkEditData[item.barcode]}
                onEditChange={handleBulkEditChange}
                onRestore={handleRestore}
                isSelectionMode={isSelectionMode}
                onLongPress={handleLongPress}
                onOpenBatchDetails={(targetItem) => {
                  if (onOpenBatchDetails) {
                    openBatchDetails(targetItem);
                  } else {
                    setBatchModalBarcode(targetItem.barcode);
                  }
                }}
              />
            ))}
          />
        )}
      </div>

      {!onOpenBatchDetails && batchModalBarcode && (
        <BatchDetailsModal
          isOpen={!!batchModalBarcode}
          onClose={() => setBatchModalBarcode(null)}
          item={items.find(i => i.barcode === batchModalBarcode)}
          onPrintBatch={(batch) => {
            const currentItem = items.find(i => i.barcode === batchModalBarcode);
            setPrintModal({ isOpen: true, item: currentItem, batch });
          }}
          onDeleteBatch={handleDeleteBatch}
          onOpenCreateBatch={(targetItem) => {
            setCreateBatchModal({ isOpen: true, item: targetItem });
          }}
          viewType={viewType}
        />
      )}

      {printModal.isOpen && printModal.item && (
        <PrintBatchModal 
          isOpen={printModal.isOpen} 
          onClose={() => setPrintModal({ isOpen: false, item: null, batch: null })} 
          item={printModal.item} 
          selectedBatch={printModal.batch}
        />
      )}

      {createBatchModal.isOpen && createBatchModal.item && (
        <CreateBatchModal 
          item={createBatchModal.item} 
          onClose={() => setCreateBatchModal({ isOpen: false, item: null })} 
        />
      )}

      <ConfirmDialog
        isOpen={!!batchToDelete}
        title="Delete Batch"
        message="Are you sure you want to delete this empty batch? This action will hide the batch from this list."
        confirmLabel="Delete"
        cancelLabel="Cancel"
        isDestructive={true}
        onConfirm={confirmDeleteBatch}
        onCancel={() => setBatchToDelete(null)}
      />
    </div>
  );
}