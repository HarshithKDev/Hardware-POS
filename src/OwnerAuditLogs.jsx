import { useState, useMemo, useCallback, useEffect } from 'react';
import { localToUtcIso, formatINR, unitText } from './utils';
import { useQuery } from '@tanstack/react-query';
import { supabase } from './supabaseClient';
import { debounce, formatDateTime, formatDayHeader, ilikeAny, useSessionState } from './utils';
import { useApp } from './AppContext';
import { X, Calendar, ChevronLeft, ChevronRight, Search, SlidersHorizontal } from 'lucide-react';
import DayBar from './components/DayBar';
import { usePhoneLayout } from './hooks/useMediaQuery';
import PageTitleReset from './components/PageTitleReset';
import { Button, buttonClass, DateField, FilterToggle, Modal, TableSkeleton, Select } from './components/ui';
import { groupTransactionLogs } from './services/auditGrouping';
import { useDayStepper } from './hooks/useDayStepper';
import { useActiveDays, ACTIVE_DAYS_STEP } from './hooks/useActiveDays';
import AuditLogDetailsModal from './components/audit/AuditLogDetailsModal';
import { getInventoryByQuery } from './services/db';
import { withHardwareWords, searchesHardware } from './services/legacyScrews';

/** barcode -> unit from the catalog kept on this device (falls back to the server if it is empty). */
async function loadUnitMap(shopId) {
  const map = {};
  try {
    const [active, removed] = await Promise.all([
      getInventoryByQuery({ limit: 1000000, status: 'active' }),
      getInventoryByQuery({ limit: 1000000, status: 'deactivated' }),
    ]);
    [...(active?.data || []), ...(removed?.data || [])].forEach(i => { if (i?.barcode) map[i.barcode] = i.unit; });
  } catch { /* use the server below */ }
  if (Object.keys(map).length > 0) return map;
  let q = supabase.from('product_master').select('barcode, unit');
  if (shopId) q = q.eq('shop_id', shopId);
  const { data } = await q;
  (data || []).forEach(i => { map[i.barcode] = i.unit; });
  return map;
}

/** Every action that is written to the audit log, with a plain name for the filter. */
const ACTION_LABELS = {
  BILL: 'Bills (totals, payment, discount)',
  SALE: 'Sale items',
  SHOWROOM: 'Showroom dispatches',
  'STOCK IN': 'Stock received',
  TRANSFER: 'Moved to store',
  RETURN: 'Returns',
  VOID: 'Bills fully returned',
  SCRAP: 'Scrap',
  BOX_OPENED: 'Screw box opened',
  CREATE: 'Created',
  UPDATE: 'Updated',
  DELETE: 'Deleted',
  RESTORE: 'Restored',
  EXPENSE: 'Expenses',
  EXPENSE_DELETED: 'Expenses deleted',
  EXPENSE_EDITED: 'Expenses edited',
  'CART CLEARED': 'Carts cleared without billing',
  PRINT: 'Labels printed',
  'DAY CLOSING': 'Day closing',
  SETTINGS: 'Settings changed',
  LOGIN: 'Sign in',
  LOGOUT: 'Sign out',
  EXPORT: 'Data downloads',
  SYNC_FAILED: 'Failed syncs',
  APP_ERROR: 'App problems',
};
const ACTION_TONE = {
  BILL: 'purple', SALE: 'purple', SHOWROOM: 'warning', 'STOCK IN': 'success', TRANSFER: 'accent',
  RETURN: 'error', VOID: 'error', SCRAP: 'warning', BOX_OPENED: 'accent', CREATE: 'accent',
  UPDATE: 'warning', DELETE: 'error', RESTORE: 'success', EXPENSE: 'warning', EXPENSE_DELETED: 'error', EXPENSE_EDITED: 'warning',
  'CART CLEARED': 'error', PRINT: 'neutral', 'DAY CLOSING': 'success', SETTINGS: 'accent',
  LOGIN: 'neutral', LOGOUT: 'neutral', EXPORT: 'neutral', SYNC_FAILED: 'error', APP_ERROR: 'error',
};

/** Popup title for each action type. */
const ACTION_TITLE = { SALE: 'Sale', BILL: 'Bill', SHOWROOM: 'Showroom dispatch', 'STOCK IN': 'Stock received', TRANSFER: 'Moved to store', RETURN: 'Return', VOID: 'Bill fully returned', SCRAP: 'Scrap', BOX_OPENED: 'Screw box opened', CREATE: 'Created', UPDATE: 'Updated', DELETE: 'Deleted', RESTORE: 'Restored', EXPENSE: 'Expense', EXPENSE_DELETED: 'Expense deleted', EXPENSE_EDITED: 'Expense edited', APP_ERROR: 'App problem', 'CART CLEARED': 'Cart cleared without billing', PRINT: 'Labels printed', 'DAY CLOSING': 'Day closing', SETTINGS: 'Settings changed', LOGIN: 'Signed in', LOGOUT: 'Signed out', EXPORT: 'Data download', SYNC_FAILED: 'Failed sync' };

/**
 * One short, readable line per log entry, plus the remaining details (shown when the row
 * is expanded). Works with the three formats stored in audit_logs.changes:
 *  - JSON from stock actions: {"quantity":3,"location":"Store","price":450,...}
 *  - "Part A | Part B | Part C" (catalog, batches)
 *  - a plain sentence (expenses, staff, categories…) → shown as is, no details.
 */
export function describeLogChange(actionType, rawChanges, unit) {
  const u = unit ? ` ${unitText(unit)}` : '';
  const raw = typeof rawChanges === 'string' ? rawChanges.trim() : '';
  if (!raw || raw === '—') return { summary: '—', details: [] };

  if (raw.startsWith('{')) {
    try {
      const o = JSON.parse(raw);
      const qty = o.quantity !== undefined ? `${o.quantity}${u}` : '';
      const price = o.price !== undefined ? ` at ₹${formatINR(o.price, 2)} each` : '';
      const disc = Number(o.discountPct) > 0 ? ` (${o.discountPct}% off)` : '';
      const loc = o.location ? String(o.location) : '';
      let summary = '';
      if (actionType === 'SALE' && qty) summary = `Sold ${qty}${price}${disc}`;
      else if (actionType === 'STOCK IN' && qty) summary = `Received ${qty}${loc ? ` into ${loc}` : ''}`;
      else if (actionType === 'TRANSFER' && qty) summary = `Moved ${qty}${loc ? ` (${loc})` : ''}`;
      else if (actionType === 'SHOWROOM' && qty) summary = `Sent ${qty} to the showroom${price}`;
      const LABELS = { quantity: 'Quantity', location: 'Location', price: 'Price', discountPct: 'Discount', instance: 'Piece' };
      const details = Object.entries(o)
        .filter(([k, v]) => v !== null && v !== undefined && v !== '' && !(k === 'discountPct' && !(Number(v) > 0)))
        .map(([k, v]) => {
          const label = LABELS[k] || k.replace(/_/g, ' ').replace(/^./, c => c.toUpperCase());
          const value = k === 'price' ? `₹${formatINR(v, 2)}`
            : k === 'discountPct' ? `${v}%`
            : k === 'quantity' ? `${v}${u}`
            : (typeof v === 'object' ? JSON.stringify(v) : v);
          return `${label}: ${value}`;
        });
      if (!summary) summary = [qty && `Qty ${qty}`, loc, o.price !== undefined && `₹${formatINR(o.price, 2)}`].filter(Boolean).join(' · ') || details[0] || '—';
      return { summary, details: details.length > 1 ? details : [] };
    } catch { /* not JSON: fall through */ }
  }

  if (raw.startsWith('[')) {
    try {
      const arr = JSON.parse(raw).map(String);
      if (arr.length === 0) return { summary: '—', details: [] };
      return { summary: arr.length === 1 ? arr[0] : `${arr[0]} (+${arr.length - 1} more)`, details: arr.length > 1 ? arr : [] };
    } catch { /* fall through */ }
  }

  if (raw.includes(' | ')) {
    const parts = raw.split(' | ').map(p => p.trim()).filter(Boolean);
    let summary = parts[0];
    if (/^Bulk Imported CSV Item:/i.test(summary)) summary = 'Imported from CSV';
    else if (/^Item:/i.test(summary)) summary = 'Added to catalog';
    return { summary, details: parts.slice(1) };
  }

  return { summary: raw, details: [] };
}

const sheetSelect = 'w-full h-11 pl-3 pr-8 text-sm focus:outline-none rounded-md cursor-pointer border border-[var(--border-input)] bg-[var(--bg-input)] text-[var(--text-input)]';

/** Phones: the filters slide up from the bottom, so the list stays where it is. Nothing changes until Apply. */
function AuditFilterSheet({ values, filters, users, onApply, onClose }) {
  const [draft, setDraft] = useState(values);
  const set = (key) => (e) => setDraft(d => ({ ...d, [key]: e.target.value }));
  return (
    <Modal
      onClose={onClose}
      title="Filter audit logs"
      titleId="audit-filter-title"
      size="lg"
      closeOnBackdrop
      footer={(
        <>
          <Button size="lg" className="flex-1" onClick={() => setDraft({ action: 'ALL', user: 'ALL', order: 'newest' })}>Clear</Button>
          <Button size="lg" variant="primary" className="flex-1" onClick={() => onApply(draft)}>Apply</Button>
        </>
      )}
    >
      <div className="grid gap-4 short:grid-cols-3">
        <label className="block text-xs font-semibold text-[var(--text-secondary)]">
          <span className="block mb-1.5">Action</span>
          <Select value={draft.action} onChange={set('action')} className={sheetSelect}>
            {filters.map(f => <option key={f} value={f}>{f === 'ALL' ? 'All actions' : (ACTION_LABELS[f] || f)}</option>)}
          </Select>
        </label>
        <label className="block text-xs font-semibold text-[var(--text-secondary)]">
          <span className="block mb-1.5">Done by</span>
          <Select value={draft.user} onChange={set('user')} className={sheetSelect}>
            <option value="ALL">Everyone</option>
            {users.map(u => <option key={u} value={u}>{u}</option>)}
          </Select>
        </label>
        <label className="block text-xs font-semibold text-[var(--text-secondary)]">
          <span className="block mb-1.5">Order</span>
          <Select value={draft.order} onChange={set('order')} className={sheetSelect}>
            <option value="newest">Newest first</option>
            <option value="oldest">Oldest first</option>
          </Select>
        </label>
      </div>
    </Modal>
  );
}

export default function OwnerAuditLogs() {
  const { shopSettings } = useApp();
  const ownerName = shopSettings?.owner_name || 'Owner';
  const shopId = localStorage.getItem('shop_id');

  const [searchTerm, setSearchTerm] = useSessionState(`pos_audit_search_${shopId}`, '');
  const [debouncedSearch, setDebouncedSearch] = useSessionState(`pos_audit_debounced_${shopId}`, () => searchTerm || '');
  const [activeFilter, setActiveFilter] = useSessionState(`pos_audit_filter_${shopId}`, 'ALL');
  const [selectedUser, setSelectedUser] = useSessionState(`pos_audit_user_${shopId}`, 'ALL');
  const [sortOrder, setSortOrder] = useSessionState(`pos_audit_sort_${shopId}`, 'newest');
  const [showAdvanced, setShowAdvanced] = useSessionState(`pos_audit_adv_${shopId}`, false);
  const [sheetOpen, setSheetOpen] = useState(false); // phones: filters in a sheet from the bottom
  // Rows whose full details are open
  // the row whose full details are open in the popup
  const [selectedLog, setSelectedLog] = useState(null);

  const [datePageIndex, setDatePageIndex] = useSessionState(`pos_audit_date_idx_${shopId}`, 0);
  const [customDate, setCustomDate] = useSessionState(`pos_audit_date_${shopId}`, '');
  const [searchPage, setSearchPage] = useSessionState(`pos_audit_page_${shopId}`, 0);

  const handleResetAuditLogs = () => {
    setSearchTerm('');
    setDebouncedSearch('');
    setActiveFilter('ALL');
    setSelectedUser('ALL');
    setSortOrder('newest');
    setDatePageIndex(0);
    setCustomDate('');
    setSearchPage(0);
    setShowAdvanced(false);
    try {
      window.sessionStorage.removeItem(`pos_audit_search_${shopId}`);
      window.sessionStorage.removeItem(`pos_audit_debounced_${shopId}`);
      window.sessionStorage.removeItem(`pos_audit_filter_${shopId}`);
      window.sessionStorage.removeItem(`pos_audit_user_${shopId}`);
      window.sessionStorage.removeItem(`pos_audit_sort_${shopId}`);
      window.sessionStorage.removeItem(`pos_audit_date_idx_${shopId}`);
      window.sessionStorage.removeItem(`pos_audit_date_${shopId}`);
      window.sessionStorage.removeItem(`pos_audit_page_${shopId}`);
      window.sessionStorage.removeItem(`pos_audit_adv_${shopId}`);
    } catch (e) {}
  };

  const AUDIT_SEARCH_PER_PAGE = 50;

  const debouncedSetSearch = useMemo(
    () => debounce((val) => {
      setDebouncedSearch(val);
      setSearchPage(0);
    }, 300),
    [setDebouncedSearch, setSearchPage]
  );

  useEffect(() => {
    if (searchTerm && debouncedSearch !== searchTerm) {
      setDebouncedSearch(searchTerm);
    }
  }, [searchTerm, debouncedSearch, setDebouncedSearch]);

  const handleSearchChange = useCallback((e) => {
    setSearchTerm(e.target.value);
    debouncedSetSearch(e.target.value);
  }, [debouncedSetSearch, setSearchTerm]);

  // Query distinct dates with audit activity for day-by-day pagination
  // Days with activity, newest first. Loads further back automatically as you step to older days
  // (a single request would stop after the latest 1,000 log entries, i.e. a few weeks).
  const { dates: availableDates, hasMore: hasOlderDays, loadMore: loadOlderDays } = useActiveDays(
    ['auditAvailableDates', shopId],
    (beforeIso) => {
      let query = supabase
        .from('audit_logs')
        .select('created_at')
        .order('created_at', { ascending: false })
        .limit(ACTIVE_DAYS_STEP);
      if (beforeIso) query = query.lt('created_at', beforeIso);
      if (shopId) query = query.eq('shop_id', shopId);
      return query;
    },
    { currentIndex: datePageIndex, daysKind: 'audit' }
  );

  const isSearching = Boolean(debouncedSearch.trim());

  // Active day: custom selected date, or date at current page index, or latest available date
  const currentDay = useMemo(() => {
    if (customDate) return customDate;
    if (availableDates && availableDates.length > 0) {
      return availableDates[Math.min(datePageIndex, availableDates.length - 1)];
    }
    return new Date().toLocaleDateString('en-CA');
  }, [customDate, availableDates, datePageIndex]);

  const { hasOlder: hasOlderDay, hasNewer: hasNewerDay, goOlder: goToOlderDay, goNewer: goToNewerDay } = useDayStepper({
    currentDay,
    dates: availableDates,
    hasMore: hasOlderDays,
    loadMore: loadOlderDays,
    goTo: (index) => { setCustomDate(''); setDatePageIndex(index); },
  });

  const { data: auditResult, isLoading, error } = useQuery({
    queryKey: ['unifiedAuditLogs', shopId, isSearching, debouncedSearch, searchPage, currentDay, sortOrder],
    queryFn: async () => {
      let auditQuery = supabase
        .from('audit_logs')
        .select('*', { count: isSearching ? 'exact' : undefined });

      if (shopId) {
        auditQuery = auditQuery.eq('shop_id', shopId);
      }

      if (isSearching) {
        // GLOBAL SEARCH: Search all available data across all history
        const raw = debouncedSearch.trim();
        auditQuery = auditQuery
          .or(ilikeAny(['barcode', 'item_name', 'performed_by', 'action_type'], raw) + (searchesHardware(raw) ? ',barcode.eq.SCREWS' : ''))
          .order('created_at', { ascending: sortOrder === 'oldest' })
          .range(searchPage * AUDIT_SEARCH_PER_PAGE, (searchPage + 1) * AUDIT_SEARCH_PER_PAGE - 1);
      } else {
        // DAY-BY-DAY MODE: Load records strictly of currentDay
        const start = localToUtcIso(`${currentDay}T00:00:00`);
        const end = localToUtcIso(`${currentDay}T23:59:59.999`);
        auditQuery = auditQuery
          .gte('created_at', start)
          .lte('created_at', end)
          .order('created_at', { ascending: sortOrder === 'oldest' });
      }

      // Units (pcs, ft...) come from this device's copy of the catalog, not a download of every
      // product on each load
      const [{ data: auditData, count, error: auditError }, unitMap] = await Promise.all([
        auditQuery,
        loadUnitMap(shopId),
      ]);
      
      if (auditError) throw auditError;

      const formatChangesText = (changesStr, unit) => {
        const u = unit ? ` ${unitText(unit)}` : '';
        if (!changesStr) return '—';
        if (typeof changesStr === 'string' && (changesStr.trim().startsWith('{') || changesStr.trim().startsWith('['))) {
          try {
            const data = JSON.parse(changesStr);
            if (Array.isArray(data)) {
              return data.map(str => (str.includes('Stock') || str.includes('Length') || str.includes('Width') || str.includes('Quantity')) ? `${str}${u}` : str).join(', ');
            }
            let parts = [];
            if (data.quantity !== undefined) parts.push(`Qty: ${data.quantity}${u}`);
            if (data.location) parts.push(`Loc: ${data.location}`);
            if (data.instance) parts.push(`Piece: #${data.instance.split('-')[1] || data.instance}`);
            if (data.price !== undefined) parts.push(`Price: ₹${formatINR(data.price, 2)}`);
            if (data.discountPct !== undefined && data.discountPct > 0) parts.push(`Disc: ${data.discountPct}%`);
            
            if (parts.length > 0) return parts.join(' | ');
            return Object.entries(data).map(([k, v]) => `${k}: ${v}`).join(', ');
          } catch (e) {
            return changesStr;
          }
        }
        return changesStr;
      };

      const normalizedAudit = (auditData || []).map(withHardwareWords).map(log => {
        const actionType = (log.action_type === 'RECEIVE' || log.action_type === 'STOCK_IN') ? 'STOCK IN' : log.action_type;
        return {
          id: `audit-${log.id}`,
          created_at: log.created_at,
          rawChanges: log.changes,
          unit: unitMap[log.barcode],
          timestamp: new Date(log.created_at).getTime(),
          date: formatDateTime(log.created_at).full,
          action_type: actionType,
          barcode: log.barcode,
          item_name: log.item_name ? log.item_name.split(' (Cut from ')[0] : log.item_name,
          changes: formatChangesText(log.changes, unitMap[log.barcode]),
          ...(() => {
            const d = describeLogChange(actionType, log.changes, unitMap[log.barcode]);
            return { summary: d.summary, details: d.details };
          })(),
          performed_by: (log.performed_by === 'Owner' || log.performed_by === 'owner' || log.performed_by === 'Administrator') ? ownerName : (log.performed_by || 'System'),
          source: 'audit'
        };
      });

      return {
        // one row per sale / showroom dispatch instead of one per item
        logs: groupTransactionLogs(normalizedAudit),
        totalCount: count !== null && count !== undefined ? count : normalizedAudit.length
      };
    },
    // New entries arrive through live updates; this is only a safety net if those drop
    refetchInterval: 2 * 60 * 1000,
  });

  const rawLogs = useMemo(() => auditResult?.logs || [], [auditResult]);

  const uniqueUsers = useMemo(() => {
    const set = new Set();
    rawLogs.forEach(log => {
      if (log.performed_by) set.add(log.performed_by);
    });
    return Array.from(set).sort();
  }, [rawLogs]);

  const filteredLogs = useMemo(() => {
    return rawLogs.filter(log => {
      if (activeFilter !== 'ALL' && !(log.actions || [log.action_type]).includes(activeFilter)) return false;
      if (selectedUser !== 'ALL' && log.performed_by !== selectedUser) return false;
      return true;
    });
  }, [rawLogs, activeFilter, selectedUser]);

  const getActionStyles = (action) => {
    const tone = ACTION_TONE[action] || 'neutral';
    return {
      accent: { bg: 'var(--color-accent-bg)', text: 'var(--color-accent)' },
      success: { bg: 'var(--color-success-bg)', text: 'var(--color-success)' },
      warning: { bg: 'var(--color-warning-bg)', text: 'var(--color-warning)' },
      error: { bg: 'var(--color-error-bg)', text: 'var(--color-error)' },
      purple: { bg: 'var(--color-purple-bg)', text: 'var(--color-purple)' },
      neutral: { bg: 'var(--bg-hover)', text: 'var(--text-secondary)' },
    }[tone];
  };

  const isPhone = usePhoneLayout();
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

  // every action type: the known ones plus any other found in the loaded logs
  const activeFilterCount = (activeFilter !== 'ALL' ? 1 : 0) + (selectedUser !== 'ALL' ? 1 : 0) + (sortOrder !== 'newest' ? 1 : 0);
  const FILTERS = ['ALL', ...Object.keys(ACTION_LABELS), ...[...new Set(rawLogs.map(l => l.action_type))].filter(a => a && !ACTION_LABELS[a])];

  return (
    <div className="flex flex-col h-full animate-fade-in w-full page-scroll max-md:overflow-y-auto">
      <div className="flex flex-col gap-3 md:gap-4 mb-3 md:mb-6">
        <PageTitleReset
          title="Audit Logs"
          onReset={handleResetAuditLogs}
          canReset={activeFilterCount > 0 || Boolean(searchTerm) || datePageIndex > 0 || Boolean(customDate)}
          tooltip="Reset audit log filters, user selection, and date to default"
        />
        
        <div className="flex flex-col md:flex-row gap-2 md:gap-3 w-full items-start md:items-center">

          <div className="flex gap-2 w-full md:w-80 shrink-0">
          {/* Quick Search across all data */}
          <div className="relative flex-1 min-w-0">
            <input
              type="text"
              placeholder="Search item or user…"
              aria-label="Search audit logs by barcode, item or user"
              value={searchTerm}
              onChange={handleSearchChange}
              className="w-full h-10 pr-9 text-sm focus:outline-none shadow-sm rounded-md"
              style={{
                backgroundColor: 'var(--bg-input)',
                border: '1px solid var(--border-medium)',
                color: 'var(--text-input)',
                paddingLeft: '2.5rem'
              }}
            />
            <Search className="w-4 h-4 absolute left-3 top-3 pointer-events-none" style={{ color: 'var(--text-tertiary)' }} aria-hidden="true" />
            {searchTerm && (
              <button
                type="button"
                onClick={() => {
                  setSearchTerm('');
                  setDebouncedSearch('');
                  setSearchPage(0);
                }}
                className="absolute right-2.5 top-2.5 p-0.5 rounded-full hover:bg-[var(--bg-hover)] text-[var(--text-secondary)]"
                title="Clear search"
              >
                <X className="w-4 h-4" />
              </button>
            )}
          </div>
          <FilterToggle open={sheetOpen} onToggle={() => setSheetOpen(true)} count={activeFilterCount} />
          </div>

          {/* Laptops: opens the filters above the list */}
          <button
            onClick={() => setShowAdvanced(!showAdvanced)}
            className="max-md:hidden tap-area relative h-10 px-4 text-sm font-semibold rounded-md flex items-center gap-2 transition-colors shrink-0 cursor-pointer" aria-pressed={showAdvanced}
            style={{
              backgroundColor: showAdvanced ? 'var(--color-accent-solid)' : 'var(--bg-input)',
              border: showAdvanced ? '1px solid var(--color-accent-solid)' : '1px solid var(--border-medium)',
              color: showAdvanced ? 'var(--text-on-solid)' : 'var(--text-primary)'
            }}
          >
            <SlidersHorizontal className="w-4 h-4" aria-hidden="true" />
            Filter
          </button>

          {/* Day Navigation & Date Picker */}
          {!isSearching && isPhone ? (
            <DayBar
              day={currentDay}
              onPick={pickDay}
              onNewer={goToNewerDay}
              onOlder={goToOlderDay}
              hasNewer={hasNewerDay}
              hasOlder={hasOlderDay}
            >
              <span className="text-[var(--text-secondary)]">{isLoading ? 'Loading…' : error ? 'Not loaded' : `${filteredLogs.length} ${filteredLogs.length === 1 ? 'log' : 'logs'}`}</span>
            </DayBar>
          ) : !isSearching ? (
            <div className="flex items-center gap-2 shrink-0 md:ml-auto">
              <span className="text-xs font-semibold uppercase text-[var(--text-secondary)]">Date:</span>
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
                  className={buttonClass({ variant: 'secondary', size: 'md' })}
                  title="Return to latest active day"
                >
                  Latest Day
                </button>
              )}
            </div>
          ) : (
            <div className="flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-semibold bg-[var(--color-accent-bg)] text-[var(--color-accent)]">
              <span>Searching all logs across all history</span>
            </div>
          )}
        </div>
      </div>

      {sheetOpen && (
        <AuditFilterSheet
          values={{ action: activeFilter, user: selectedUser, order: sortOrder }}
          filters={FILTERS}
          users={uniqueUsers}
          onClose={() => setSheetOpen(false)}
          onApply={({ action, user, order }) => { setActiveFilter(action); setSelectedUser(user); setSortOrder(order); setSheetOpen(false); }}
        />
      )}

      {showAdvanced && (
        <div className="max-md:hidden w-full p-4 md:p-6 rounded-lg shadow-sm flex flex-col gap-6 animate-scale-in mb-6 bg-[var(--bg-secondary)] border border-[var(--border-medium)]">
          <div className="flex flex-col md:flex-row gap-6">
            <div className="flex-1">
              <label className="block text-xs font-semibold mb-2 text-[var(--text-secondary)]">Action</label>
              <div>
                <Select value={activeFilter} aria-label="Action" onChange={e => setActiveFilter(e.target.value)} className="w-full py-2.5 pl-3 pr-8 text-sm focus:outline-none rounded-md cursor-pointer leading-normal" style={{ border: '1px solid var(--border-input)', backgroundColor: 'var(--bg-input)', color: 'var(--text-input)' }}>
                  {FILTERS.map(f => <option key={f} value={f}>{f === 'ALL' ? 'All actions' : (ACTION_LABELS[f] || f)}</option>)}
                </Select>
              </div>
            </div>
            
            <div className="flex-1">
              <label className="block text-xs font-semibold mb-2 text-[var(--text-secondary)]">Done by</label>
              <div>
                <Select value={selectedUser} aria-label="Done by" onChange={e => setSelectedUser(e.target.value)} className="w-full py-2.5 pl-3 pr-8 text-sm focus:outline-none rounded-md cursor-pointer leading-normal" style={{ border: '1px solid var(--border-input)', backgroundColor: 'var(--bg-input)', color: 'var(--text-input)' }}>
                  <option value="ALL">Everyone</option>
                  {uniqueUsers.map(u => <option key={u} value={u} className="capitalize">{u}</option>)}
                </Select>
              </div>
            </div>

            <div className="flex-1">
              <label className="block text-xs font-semibold mb-2 text-[var(--text-secondary)]">Sort Order</label>
              <div>
                <Select value={sortOrder} aria-label="Sort order" onChange={e => setSortOrder(e.target.value)} className="w-full py-2.5 pl-3 pr-8 text-sm focus:outline-none rounded-md cursor-pointer leading-normal" style={{ border: '1px solid var(--border-input)', backgroundColor: 'var(--bg-input)', color: 'var(--text-input)' }}>
                  <option value="newest">Newest first</option>
                  <option value="oldest">Oldest first</option>
                </Select>
              </div>
            </div>
          </div>
        </div>
      )}

      <div className="flex-1 overflow-x-hidden overflow-y-auto max-md:flex-[1_0_auto] max-md:overflow-clip md:shadow-sm md:rounded-lg md:border border-[var(--border-light)] mb-4 bg-transparent">
        {isLoading && rawLogs.length === 0 ? (
          <TableSkeleton rows={10} cols={5} label="Loading logs…" />
        ) : error ? (
          <div className="h-full min-h-[400px] flex items-center justify-center">
            <p className="text-sm font-semibold text-[var(--color-error)]">Failed to load logs: {error.message}</p>
          </div>
        ) : filteredLogs.length === 0 ? (
          <div className="h-full min-h-[400px] flex items-center justify-center">
            <p className="text-sm font-semibold text-[var(--text-tertiary)]">
              {isSearching ? `No matching audit logs found across all history for "${searchTerm}".` : `No audit logs found for ${formatDayHeader(currentDay)}.`}
            </p>
          </div>
        ) : (
        <div className="w-full">
          <table className="block md:table w-full text-left md:text-center md:whitespace-nowrap border-collapse min-w-full">
          <thead className="hidden md:table-header-group sticky top-0 z-20 glass-header" style={{ borderBottom: '1px solid var(--border-medium)', backgroundColor: 'var(--bg-tertiary)' }}>
            <tr className="h-10 text-2xs font-semibold uppercase tracking-wider" style={{ color: 'var(--text-secondary)' }}>
              <th className="p-3 max-xl:px-2 w-40 max-xl:w-24 text-center" style={{ borderRight: '1px solid var(--border-medium)' }}>Date &amp; Time</th>
              <th className="p-3 max-xl:px-2 w-24 text-center" style={{ borderRight: '1px solid var(--border-medium)' }}>Action</th>
              <th className="p-3 max-xl:px-2 w-24 text-center" style={{ borderRight: '1px solid var(--border-medium)' }}>Barcode</th>
              <th className="p-3 max-xl:px-2 w-64 max-xl:w-40 text-center" style={{ borderRight: '1px solid var(--border-medium)' }}>Item Name</th>
              <th className="p-3 text-center" style={{ borderRight: '1px solid var(--border-medium)' }}>Changes Logged</th>
              <th className="p-3 max-xl:px-2 w-24 text-center">User</th>
            </tr>
          </thead>
          <tbody className="block tablet:grid tablet:grid-cols-2 tablet:gap-2.5 tablet:[&>tr:only-child]:col-span-2 md:table-row-group">
            {filteredLogs.map(log => {
              const styles = getActionStyles(log.action_type);
              const openDetails = () => setSelectedLog(log);
              return (
                <tr
                  key={log.id}
                  tabIndex={0}
                  onClick={openDetails}
                  onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openDetails(); } }}
                  aria-label={`Open details: ${ACTION_TITLE[log.action_type] || log.action_type}, ${log.item_name || ''}, ${log.date}`}
                  className="cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--color-accent)] transition-colors hover:bg-[var(--bg-hover)] group block md:table-row bg-[var(--bg-secondary)] md:bg-transparent rounded-lg md:rounded-none mb-3 tablet:mb-0 md:mb-0 border border-[var(--border-medium)] md:border-b md:border-t-0 md:border-l-0 md:border-r-0 md:border-[var(--border-medium)] relative md:static" style={{ borderBottom: '1px solid var(--border-medium)' }}>
                  <td className="md:hidden block p-4 border-none w-full">
                    <div className="flex justify-between items-start mb-2 gap-2">
                      <div className="flex-1 min-w-0">
                        <div className="text-xs font-semibold tracking-widest text-[var(--color-accent)] mb-1">
                          {log.barcodeLabel ? <span style={{ color: 'var(--text-secondary)' }}>{log.barcodeLabel}</span> : log.barcode === 'CATEGORY' || log.barcode === 'SUB-CATEGORY' || log.barcode === '---' ? <span style={{ color: 'var(--text-tertiary)' }}>—</span> : log.barcode}
                        </div>
                        <div className="text-sm font-semibold text-[var(--text-primary)] leading-tight whitespace-normal break-words">{log.item_name}</div>
                        <div className="text-xs text-[var(--text-secondary)] mt-1">{log.date}</div>
                      </div>
                      <div className="flex flex-col items-end gap-1 flex-shrink-0">
                        <span className="px-2 py-1 text-2xs font-semibold uppercase tracking-wider rounded-md text-right" style={{ backgroundColor: styles.bg, color: styles.text }}>
                          {String(log.action_type || '').replace(/_/g, ' ')}
                        </span>
                        <div className="text-xs text-[var(--text-tertiary)] mt-1">
                          By {log.performed_by}
                        </div>
                      </div>
                    </div>
                    {log.summary && log.summary !== '—' && (
                      <div className="mt-3 pt-3 border-t border-[var(--border-medium)] w-full flex flex-col gap-2">
                        <p className="text-sm text-[var(--text-primary)] whitespace-normal break-words">{log.summary}</p>
                      </div>
                    )}
                  </td>
                  
                  <td className="hidden md:table-cell p-3 max-xl:px-2 w-40 max-xl:w-24 max-xl:whitespace-normal text-xs font-medium text-center" style={{ borderRight: '1px solid var(--border-medium)', color: 'var(--text-secondary)' }}>
                    {log.date}
                  </td>
                  <td className="hidden md:table-cell p-3 max-xl:px-2 w-24 text-center" style={{ borderRight: '1px solid var(--border-medium)' }}>
                    <span className="px-2 py-1 text-2xs font-semibold uppercase tracking-wider rounded-md" style={{ 
                      backgroundColor: styles.bg,
                      color: styles.text
                    }}>
                      {String(log.action_type || '').replace(/_/g, ' ')}
                    </span>
                  </td>
                  <td className="hidden md:table-cell p-3 max-xl:px-2 w-24 text-sm font-semibold text-center" style={{ borderRight: '1px solid var(--border-medium)', color: 'var(--color-accent)' }}>
                    {log.barcodeLabel ? <span style={{ color: 'var(--text-secondary)' }}>{log.barcodeLabel}</span> : log.barcode === 'CATEGORY' || log.barcode === 'SUB-CATEGORY' || log.barcode === '---' ? <span style={{ color: 'var(--text-tertiary)' }}>—</span> : log.barcode}
                  </td>
                  <td className="hidden md:table-cell p-3 max-xl:px-2 w-64 max-xl:w-40 text-sm font-medium text-center" style={{ borderRight: '1px solid var(--border-medium)', color: 'var(--text-primary)' }}>
                    <div title={String(log.item_name ?? '')} className={`max-w-[150px] xl:max-w-[220px] overflow-hidden text-ellipsis mx-auto ${log.grouped ? 'line-clamp-2' : ''}`}>{log.item_name}</div>
                  </td>
                  <td className="hidden md:table-cell p-3 text-sm text-center whitespace-normal" style={{ borderRight: '1px solid var(--border-medium)', color: 'var(--text-primary)' }}>
                    <div className="flex flex-col items-center gap-1 max-w-[560px] mx-auto">
                      <span className={`break-words ${log.summary === '—' ? 'text-[var(--text-tertiary)]' : ''}`}>{log.summary}</span>
                    </div>
                  </td>
                  <td className="hidden md:table-cell p-3 max-xl:px-2 w-24 max-xl:whitespace-normal text-xs text-center font-semibold capitalize" style={{ color: 'var(--text-secondary)' }}>
                    {log.performed_by}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
        </div>
        )}
      </div>

      {/* Pagination Footer (on phones the day is changed above the list, so only search results have it) */}
      <div className={`${isSearching ? '' : 'max-md:hidden'} flex flex-row justify-between items-center gap-2 p-2.5 sm:p-3 mt-auto shadow-sm rounded-lg shrink-0 w-full bg-[var(--bg-tertiary)] border border-[var(--border-medium)]`}>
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
              <span className="shrink-0">{filteredLogs.length} {filteredLogs.length === 1 ? 'log' : 'logs'}</span>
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
              onClick={() => setSearchPage(p => Math.max(0, p - 1))} 
              disabled={searchPage === 0} 
              className={buttonClass({ variant: 'secondary', size: 'sm', className: 'sm:px-5' })}
              title="Previous Page"
            >
              <ChevronLeft className="w-4 h-4" aria-hidden="true" /><span className="hidden sm:inline">Previous</span>
            </button>

            <div className="text-xs text-[var(--text-secondary)] text-center truncate px-1">
              <span className="font-semibold text-[var(--color-accent)] hidden sm:inline">Global Search: </span>Page {searchPage + 1} • {filteredLogs.length} {filteredLogs.length === 1 ? 'log' : 'logs'}
            </div>

            <button 
              onClick={() => setSearchPage(p => p + 1)} 
              disabled={rawLogs.length < AUDIT_SEARCH_PER_PAGE} 
              className={buttonClass({ variant: 'secondary', size: 'sm', className: 'sm:px-5' })}
              title="Next Page"
            >
              <span className="hidden sm:inline">Next</span><ChevronRight className="w-4 h-4" aria-hidden="true" />
            </button>
          </>
        )}
      </div>

      {selectedLog && (
        <AuditLogDetailsModal
          log={selectedLog}
          badgeStyle={getActionStyles(selectedLog.action_type)}
          actionLabel={ACTION_TITLE[selectedLog.action_type] || String(selectedLog.action_type || 'Log entry').replace(/_/g, ' ')}
          onClose={() => setSelectedLog(null)}
        />
      )}
    </div>
  );
}
