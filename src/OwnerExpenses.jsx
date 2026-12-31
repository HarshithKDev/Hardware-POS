import { useState, useEffect, useMemo, useRef } from 'react';
import { supabase } from './supabaseClient';
import { fetchAllRows } from './services/fetchAll';
import { useApp } from './AppContext';
import { EXPENSES_CHANGED_EVENT, STAFF_CHANGED_EVENT } from './services/liveRefresh';
import { generateId, formatDateTime, formatINR } from './utils';
import { Receipt, Plus, CheckCircle, Trash2, Pencil } from 'lucide-react';
import { PaymentBadge, Modal, Button, buttonClass, useSort, SortTh, SortControl, TableSkeleton, DateField, Select } from './components/ui';

const EXPENSE_SORT = {
  date: (e) => new Date(e.created_at).getTime() || 0,
  reason: { get: (e) => e.reason || '', textual: true },
  staff: { get: (e) => e.worker_name || 'General', textual: true },
  amount: (e) => Number(e.amount) || 0,
  payment: { get: (e) => e.payment_mode || '', textual: true },
  by: { get: (e) => e.recorded_by || '', textual: true },
};
const EXPENSE_SORT_OPTIONS = [
  { key: 'date', label: 'Date' },
  { key: 'amount', label: 'Amount' },
  { key: 'reason', label: 'Description', textual: true },
  { key: 'staff', label: 'Staff / Category', textual: true },
  { key: 'by', label: 'Recorded by', textual: true },
];

const PERIODS = [
  { key: 'all', label: 'All dates' },
  { key: 'today', label: 'Today' },
  { key: 'yesterday', label: 'Yesterday' },
  { key: 'week', label: 'Last 7 days' },
  { key: 'month', label: 'This month' },
  { key: 'date', label: 'Pick a date' },
];
const dayKey = (d) => new Date(d).toLocaleDateString('en-CA');
const daysAgoKey = (n) => { const d = new Date(); d.setDate(d.getDate() - n); return dayKey(d); };

/** True when an expense's (local) day falls in the chosen period. */
const inPeriod = (createdAt, period, pickedDate) => {
  if (period === 'all') return true;
  const day = dayKey(createdAt);
  const today = daysAgoKey(0);
  if (period === 'today') return day === today;
  if (period === 'yesterday') return day === daysAgoKey(1);
  if (period === 'week') return day >= daysAgoKey(6) && day <= today;
  if (period === 'month') return day.slice(0, 7) === today.slice(0, 7);
  return !pickedDate || day === pickedDate;
};
import PageTitleReset from './components/PageTitleReset';
import { LoadFailed } from './SharedUI';
import {
  describeExpense, insertExpenseRemote, logExpense, readPendingExpenses as readPending,
  uploadPendingExpenses, writePendingExpenses as writePending,
} from './services/expenses';
import { useLatest } from './hooks/useLatest';

const getLocalStorageKey = (shopId) => `hardware_pos_expenses_${shopId || 'default'}`;

const EXPENSE_CATEGORIES = [
  'Staff Advance', 'Salary', 'Tea / Food', 'Transport / Delivery', 'Electricity',
  'Rent', 'Repairs / Maintenance', 'Shop Supplies', 'Other'
];
const PAYMENT_MODES = ['CASH', 'UPI'];

// A chosen day keeps the current time, so the list stays in the order things were entered
const dateOn = (day) => {
  const now = new Date();
  if (!day || day === dayKey(now)) return now;
  const [y, m, d] = day.split('-').map(Number);
  return new Date(y, m - 1, d, now.getHours(), now.getMinutes(), now.getSeconds());
};
export default function OwnerExpenses({ isOwner = false, cashierName: propCashierName }) {
  const { cashierName: appCashierName, userRole, showAlert, showConfirm, shopSettings } = useApp();
  const currentCashier = propCashierName || appCashierName || (userRole === 'owner' ? 'Owner' : 'Staff');
  const shopId = shopSettings?.id || localStorage.getItem('shop_id');

  const [expenses, setExpenses] = useState([]);
  const [workers, setWorkers] = useState([]);
  const [isLoading, setIsLoading] = useState(true);
  const [isSaving, setIsSaving] = useState(false);
  // false when the last load could not reach the database (the list is then this device's copy)
  const [isDbConnected, setIsDbConnected] = useState(true);

  // Which dates are listed (and totalled)
  const [period, setPeriod] = useState('all');
  const [pickedDate, setPickedDate] = useState('');

  // New Expense Modal State
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [selectedWorkerId, setSelectedWorkerId] = useState('');
  const [amount, setAmount] = useState('');
  const [reason, setReason] = useState('');
  const [category, setCategory] = useState('');
  const [paymentMode, setPaymentMode] = useState('CASH');
  const [expenseDay, setExpenseDay] = useState(() => daysAgoKey(0));
  const [editing, setEditing] = useState(null); // the expense being corrected (owner only)
  const canDelete = isOwner || userRole === 'owner';

  const clearForm = () => {
    setEditing(null);
    setAmount('');
    setReason('');
    setCategory('');
    setPaymentMode('CASH');
    setSelectedWorkerId('');
    setExpenseDay(daysAgoKey(0));
  };
  const openNewExpense = () => {
    clearForm();
    setIsModalOpen(true);
  };
  const openEditExpense = (exp) => {
    setEditing(exp);
    setAmount(String(exp.amount ?? ''));
    setReason(exp.reason || '');
    setCategory(exp.category || '');
    setPaymentMode(exp.payment_mode || 'CASH');
    setSelectedWorkerId(exp.worker_id || '');
    setExpenseDay(dayKey(exp.created_at));
    setIsModalOpen(true);
  };
  const handleResetExpenses = () => {
    setIsModalOpen(false);
    clearForm();
    setPeriod('all');
    setPickedDate('');
    fetchExpenses();
  };

  // 1. Fetch Workers
  useEffect(() => {
    async function fetchWorkers() {
      try {
        let query = supabase
          .from('workers')
          .select('id, name')
          .order('name', { ascending: true });
        if (shopId) {
          query = query.eq('shop_id', shopId);
        }
        const { data, error } = await query;
        if (data && !error) {
          setWorkers(data);
        }
      } catch (err) {
        console.warn('Failed to fetch workers:', err);
      }
    }
    fetchWorkers();
    window.addEventListener(STAFF_CHANGED_EVENT, fetchWorkers);
    return () => window.removeEventListener(STAFF_CHANGED_EVENT, fetchWorkers);
  }, [shopId]);

  // 2. Fetch Expenses (Supabase with localStorage fallback)
  // `quiet`: a refresh caused by another device keeps the list on screen while it loads
  const loadNumber = useRef(0);
  const fetchExpenses = async ({ quiet = false } = {}) => {
    const thisLoad = ++loadNumber.current;
    if (!quiet) setIsLoading(true);
    let remoteData = null;
    let dbSuccess = false;

    // Upload anything saved on this device while the database was unreachable
    await uploadPendingExpenses(shopId);

    try {
      // All expenses (paged: the database returns at most 1,000 rows per request)
      const { data, error } = await fetchAllRows(() => supabase
        .from('expenses')
        .select('*')
        .order('created_at', { ascending: false })
        .order('id', { ascending: false }));

      if (!error && data) {
        // Fetch current shop's worker IDs to correlate
        let shopWorkerIds = new Set();
        if (shopId) {
          const { data: wData } = await supabase
            .from('workers')
            .select('id')
            .eq('shop_id', shopId);
          if (wData) {
            wData.forEach(w => shopWorkerIds.add(w.id));
          }
        }

        const filtered = shopId ? data.filter(e => {
          if (e.shop_id) return e.shop_id === shopId;
          if (e.notes === `shop:${shopId}`) return true;
          if (e.worker_id && shopWorkerIds.has(e.worker_id)) return true;
          return false;
        }) : data;

        remoteData = filtered;
        dbSuccess = true;
        setIsDbConnected(true);
      } else {
        setIsDbConnected(false);
      }
    } catch {
      setIsDbConnected(false);
    }

    if (thisLoad !== loadNumber.current) return; // a newer load is already on its way

    // Load from local storage
    const storageKey = getLocalStorageKey(shopId);
    const localRaw = localStorage.getItem(storageKey);
    let localData = [];
    if (localRaw) {
      try {
        localData = JSON.parse(localRaw);
      } catch (e) {
        console.error(e);
      }
    }

    const pendingNow = readPending(shopId).map(e => ({ ...e, _pending: true }));
    if (dbSuccess && remoteData) {
      setExpenses([...pendingNow, ...remoteData]);
      localStorage.setItem(storageKey, JSON.stringify(remoteData));
    } else {
      setExpenses([...pendingNow, ...localData.filter(e => !pendingNow.some(p => p.id === e.id))]);
    }

    setIsLoading(false);
  };

  const fetchExpensesRef = useLatest(fetchExpenses);
  useEffect(() => {
    fetchExpensesRef.current();
  }, [shopId, fetchExpensesRef]);

  // Another device added or deleted an expense: reload the list
  useEffect(() => {
    const onChanged = () => fetchExpensesRef.current({ quiet: true });
    window.addEventListener(EXPENSES_CHANGED_EVENT, onChanged);
    return () => window.removeEventListener(EXPENSES_CHANGED_EVENT, onChanged);
  }, [shopId, fetchExpensesRef]);

  // Handle Save Expense
  const handleSaveExpense = async (e) => {
    e.preventDefault();
    const numAmount = parseFloat(amount);
    if (isNaN(numAmount) || numAmount <= 0) {
      showAlert('Please enter a valid positive amount.', 'Invalid Amount');
      return;
    }

    if (!reason.trim()) {
      showAlert('Please enter a description or reason.', 'Description Required');
      return;
    }

    let finalWorkerName = 'General Shop';
    let finalWorkerId = null;

    if (selectedWorkerId && selectedWorkerId !== 'GENERAL') {
      const found = workers.find(w => w.id === selectedWorkerId);
      if (found) {
        finalWorkerName = found.name;
        finalWorkerId = found.id;
      } else if (editing && editing.worker_id === selectedWorkerId) {
        // Paid to someone who has since left: keep their name on it
        finalWorkerName = editing.worker_name;
        finalWorkerId = editing.worker_id;
      }
    }

    if (expenseDay > daysAgoKey(0)) {
      showAlert('An expense cannot be dated in the future.', 'Check the date');
      return;
    }

    setIsSaving(true);

    const finalCategory = category || (finalWorkerId ? 'Staff Advance' : 'Other');
    if (editing) {
      const changed = {
        worker_id: finalWorkerId,
        worker_name: finalWorkerName,
        amount: numAmount,
        reason: reason.trim(),
        category: finalCategory,
        payment_mode: paymentMode,
        ...(expenseDay !== dayKey(editing.created_at) ? { created_at: dateOn(expenseDay).toISOString() } : {}),
      };
      try {
        const updated = { ...editing, ...changed };
        if (editing._pending) {
          const { _pending, ...row } = updated;
          writePending(shopId, readPending(shopId).map(p => (p.id === row.id ? row : p)));
        } else {
          const { data, error } = await supabase.from('expenses').update(changed).eq('id', editing.id).select('id');
          if (error) throw error;
          if (!data || data.length === 0) throw new Error('It may have been deleted on another device. Refresh the page and try again.');
          await logExpense('EXPENSE_EDITED', updated, `Edited expense: ${describeExpense(editing)} → ${describeExpense(updated)}`, currentCashier);
        }
        setExpenses(prev => prev.map(x => (x.id === updated.id ? updated : x)));
        clearForm();
        setIsModalOpen(false);
        showAlert('Expense updated.', 'Success');
      } catch (err) {
        showAlert(`Could not change the expense: ${err.message}`, "Couldn't save expense");
      } finally {
        setIsSaving(false);
      }
      return;
    }

    const newExpense = {
      id: generateId(),
      shop_id: shopId || undefined,
      worker_id: finalWorkerId,
      worker_name: finalWorkerName,
      amount: numAmount,
      reason: reason.trim(),
      category: finalCategory,
      payment_mode: paymentMode,
      notes: shopId ? `shop:${shopId}` : null,
      recorded_by: currentCashier,
      created_at: dateOn(expenseDay).toISOString()
    };

    try {
      // 1. Try Supabase insert
      let savedRemotely = false;
      try {
        const error = await insertExpenseRemote(newExpense);
        if (error) {
          console.warn('Remote expense insert failed:', error.message);
        } else {
          savedRemotely = true;
        }
      } catch (err) {
        console.warn('Network exception inserting expense:', err);
      }
      if (!savedRemotely) {
        // Keep it in a separate "pending" list so a later reload can't overwrite it; it is
        // uploaded in the background once there is a connection.
        writePending(shopId, [newExpense, ...readPending(shopId)]);
      }

      // 2. Audit log (an expense saved offline is logged when it is uploaded)
      if (savedRemotely) await logExpense('EXPENSE', newExpense, `Expense: ${describeExpense(newExpense)}`, currentCashier);

      // 3. Update the list on screen
      const shown = savedRemotely ? newExpense : { ...newExpense, _pending: true };
      setExpenses(prev => [shown, ...prev.filter(e => e.id !== shown.id)]);
      if (savedRemotely) {
        const cached = (() => { try { return JSON.parse(localStorage.getItem(getLocalStorageKey(shopId)) || '[]'); } catch { return []; } })();
        localStorage.setItem(getLocalStorageKey(shopId), JSON.stringify([newExpense, ...cached]));
        showAlert(`Recorded ₹${formatINR(numAmount, 2)} for ${reason.trim()}.`, 'Recorded');
      } else {
        showAlert(`Could not reach the server. ₹${formatINR(numAmount, 2)} for ${reason.trim()} is saved on THIS device only and will upload automatically when the connection is back (shown as "Not synced"). Do not enter it again.`, 'Saved Offline');
      }

      clearForm();
      setIsModalOpen(false);
    } catch (err) {
      showAlert(err.message || 'Failed to record expense.', "Couldn't record expense");
    } finally {
      setIsSaving(false);
    }
  };

  const handleDeleteExpense = (exp) => {
    showConfirm(
      `Delete the expense of ₹${formatINR(Number(exp.amount || 0), 2)} for "${exp.reason}"? This cannot be undone.`,
      async () => {
        try {
          if (exp._pending) {
            writePending(shopId, readPending(shopId).filter(p => p.id !== exp.id));
          } else {
            const { error } = await supabase.from('expenses').delete().eq('id', exp.id);
            if (error) throw error;
            try {
              await supabase.from('audit_logs').insert([{
                shop_id: shopId,
                action_type: 'EXPENSE_DELETED',
                barcode: 'CASH',
                item_name: exp.worker_name || 'General Shop',
                changes: `Deleted expense: ₹${formatINR(exp.amount, 2)} for "${exp.reason}" (recorded by ${exp.recorded_by || 'Staff'})`,
                performed_by: currentCashier
              }]);
            } catch (auditErr) { console.warn('Audit log write error:', auditErr); }
          }
          setExpenses(prev => prev.filter(e => e.id !== exp.id));
          try {
            const cached = JSON.parse(localStorage.getItem(getLocalStorageKey(shopId)) || '[]');
            localStorage.setItem(getLocalStorageKey(shopId), JSON.stringify(cached.filter(e => e.id !== exp.id)));
          } catch { /* ignore */ }
        } catch (err) {
          showAlert(`Could not delete the expense: ${err.message}`, "Couldn't delete expense");
        }
      },
      'Delete Expense', 'Delete', 'Cancel', true
    );
  };

  const visibleExpenses = useMemo(
    () => expenses.filter(e => inPeriod(e.created_at, period, pickedDate)),
    [expenses, period, pickedDate]
  );
  const totalExpenses = visibleExpenses.reduce((sum, e) => sum + (Number(e.amount) || 0), 0);
  const { sorted: sortedExpenses, sort: expSort, toggleSort: toggleExpSort, setSort: setExpSort } = useSort(visibleExpenses, EXPENSE_SORT);
  return (
    <div className="h-full flex flex-col relative w-full animate-fade-in">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:justify-between sm:items-center gap-2 sm:gap-4 mb-3 md:mb-5">
        <PageTitleReset
          title="Expenses"
          onReset={handleResetExpenses}
          canReset={period !== 'all'}
          tooltip="Reset filters and refresh expenses"
        />

        <div className="flex items-center gap-2 flex-wrap shrink-0 w-full sm:w-auto sm:justify-end">
          <Select
            value={period}
            onChange={(e) => setPeriod(e.target.value)}
            aria-label="Show expenses for"
            className="h-11 md:h-10 pl-3 pr-8 text-sm font-medium flex-1 sm:flex-none min-w-[9rem] rounded-md cursor-pointer focus:outline-none bg-[var(--bg-input)] text-[var(--text-primary)] border border-[var(--border-input)] focus:border-[var(--color-accent)]"
          >
            {PERIODS.map(p => <option key={p.key} value={p.key}>{p.label}</option>)}
          </Select>
          {period === 'date' && (
            <DateField value={pickedDate} onChange={(e) => setPickedDate(e.target.value)} max={daysAgoKey(0)} aria-label="Expense date" className="md:h-10" />
          )}
          <button
            onClick={openNewExpense}
            className={buttonClass({ variant: 'primary', size: 'md', className: 'max-md:h-11 max-sm:flex-1 max-sm:min-w-[9.5rem]' })}
          >
            <Plus size={16} strokeWidth={2.5} />
            <span>Add Expense</span>
          </button>
        </div>
      </div>

      {!isLoading && !isDbConnected && expenses.length > 0 && (
        <div role="status" className="shrink-0 mb-3 flex flex-wrap items-center justify-between gap-2 rounded-lg px-3 py-2 text-xs font-semibold bg-[var(--color-warning-bg)] text-[var(--color-warning)] border border-[var(--color-warning-border)]">
          <span>Could not reach the server: showing the copy saved on this device. It may be out of date.</span>
          <button type="button" onClick={() => fetchExpenses()} className="underline underline-offset-2">Try Again</button>
        </div>
      )}

      {/* Main Container */}
      <div className="flex-1 flex flex-col min-h-0">
        {isLoading ? (
          <TableSkeleton rows={8} cols={5} label="Loading expenses…" />
        ) : !isDbConnected && expenses.length === 0 ? (
          <LoadFailed what="the expenses" onRetry={() => fetchExpenses()} />
        ) : expenses.length === 0 ? (
          <div className="flex-1 flex flex-col items-center justify-center p-8 text-center">
            <div className="w-12 h-12 rounded-full flex items-center justify-center mb-3 bg-[var(--color-accent-bg)] text-[var(--color-accent)]">
              <Receipt size={24} />
            </div>
            <h3 className="text-base font-semibold mb-1 text-[var(--text-primary)]">
              No Expenses Recorded
            </h3>
            <p className="text-xs font-medium text-[var(--text-secondary)]">
              No expenses recorded yet.
            </p>
          </div>
        ) : (
          <>
            {/* Phones have no totals row under the list */}
            <div className="md:hidden mb-3 shrink-0 flex items-baseline justify-between gap-3 text-sm">
              <span className="text-[var(--text-secondary)]">Total ({visibleExpenses.length} {visibleExpenses.length === 1 ? 'expense' : 'expenses'})</span>
              <span className="text-lg font-bold tabular-nums text-[var(--text-primary)]">₹{formatINR(totalExpenses, 2)}</span>
            </div>
            {/* Mobile: no column headers to tap, so the order is picked here */}
            <SortControl
              className="md:hidden mb-3 shrink-0"
              options={EXPENSE_SORT_OPTIONS}
              sort={expSort}
              onChange={setExpSort}
              defaultLabel="Newest first"
            />
            {/* Mobile Card List */}
            <div className="md:hidden page-scroll flex-1 overflow-y-auto grid grid-cols-1 tablet:grid-cols-2 gap-3 content-start">
              {visibleExpenses.length === 0 && <p className="py-10 text-center text-sm text-[var(--text-tertiary)]">No expenses for these dates</p>}
              {sortedExpenses.map((exp) => {
                const totalAmt = Number(exp.amount) || 0;

                return (
                  <div
                    key={exp.id}
                    className="rounded-lg border border-[var(--border-light)] p-3.5 flex flex-col gap-2 shadow-sm bg-[var(--bg-tertiary)]"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span title={exp.reason || 'Expense'} className="min-w-0 font-semibold text-sm leading-snug line-clamp-2 break-words text-[var(--text-primary)]">
                        {exp.reason || 'Expense'}
                      </span>
                      <span className="text-base font-bold tabular-nums text-[var(--text-primary)]">
                        ₹{formatINR(totalAmt, 2)}
                      </span>
                    </div>

                    {/* Same places as on the sale cards: how it was paid at the left edge, the button at the right */}
                    <div className="flex items-center gap-2 text-xs text-[var(--text-secondary)]">
                      <PaymentBadge method={exp.payment_mode} className="shrink-0" />
                      <div className="flex-1 min-w-0 leading-snug">
                        <p className="truncate">{exp.worker_name || 'General'}{exp.category ? ` · ${exp.category}` : ''}</p>
                        <p className="truncate">{exp._pending ? <span className="font-bold text-[var(--color-warning)]">Not synced</span> : formatDateTime(exp.created_at).full}</p>
                      </div>
                      {canDelete && (
                        <button type="button" onClick={() => openEditExpense(exp)} title="Edit" aria-label={`Edit ${exp.reason || 'expense'}`} className={buttonClass({ variant: 'secondary', size: 'sm', className: 'px-2.5' })}><Pencil className="w-3.5 h-3.5" aria-hidden="true" /></button>
                      )}
                      {canDelete && (
                        <button type="button" onClick={() => handleDeleteExpense(exp)} title="Delete" aria-label={`Delete ${exp.reason || 'expense'}`} className={buttonClass({ variant: 'quiet-danger', size: 'sm', className: 'px-2.5' })}><Trash2 className="w-3.5 h-3.5" aria-hidden="true" /></button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>

            {/* Desktop Table */}
            <div className="hidden md:block flex-1 overflow-x-hidden overflow-y-auto shadow-sm min-h-[300px] md:rounded-lg border border-[var(--border-medium)] bg-transparent">
              <table className="w-full text-center border-collapse">
                <thead className="sticky top-0 z-20" style={{ backgroundColor: 'var(--bg-tertiary)', borderBottom: '1px solid var(--border-medium)' }}>
                  <tr className="h-10 text-2xs font-semibold uppercase tracking-wider text-center" style={{ color: 'var(--text-secondary)' }}>
                    <SortTh label="Date & Time" sortKey="date" sort={expSort} onSort={toggleExpSort} className="px-2 xl:px-3.5 text-center w-[17%]" style={{ borderRight: '1px solid var(--border-medium)' }} />
                    <SortTh label="Description" sortKey="reason" sort={expSort} onSort={toggleExpSort} className="px-2 xl:px-3.5 text-center w-[25%]" style={{ borderRight: '1px solid var(--border-medium)' }} />
                    <SortTh label="Staff / Category" sortKey="staff" sort={expSort} onSort={toggleExpSort} className="px-2 xl:px-3.5 text-center w-[17%]" style={{ borderRight: '1px solid var(--border-medium)' }} />
                    <SortTh label="Payment" sortKey="payment" sort={expSort} onSort={toggleExpSort} className="px-2 xl:px-3.5 text-center w-[11%]" style={{ borderRight: '1px solid var(--border-medium)' }} />
                    <SortTh label="Amount" sortKey="amount" sort={expSort} onSort={toggleExpSort} className="px-2 xl:px-3.5 text-center w-[13%]" style={{ borderRight: '1px solid var(--border-medium)' }} />
                    <SortTh label="Recorded By" sortKey="by" sort={expSort} onSort={toggleExpSort} className="px-2 xl:px-3.5 text-center w-[12%]" style={canDelete ? { borderRight: '1px solid var(--border-medium)' } : undefined} />
                    {canDelete && <th className="px-2 text-center w-[96px]">Actions</th>}
                  </tr>
                </thead>
                <tbody className="text-sm font-medium">
                  {visibleExpenses.length === 0 && (
                    <tr><td colSpan={canDelete ? 7 : 6} className="py-16 text-center text-sm text-[var(--text-tertiary)]">No expenses for these dates</td></tr>
                  )}
                  {sortedExpenses.map((exp) => {
                    const totalAmt = Number(exp.amount) || 0;

                    return (
                      <tr 
                        key={exp.id} 
                        className="hover:bg-[var(--bg-hover)] transition-colors border-b border-[var(--border-medium)]"
                        style={{ borderBottom: '1px solid var(--border-medium)' }}
                      >
                        <td className="p-2 xl:p-3.5 text-center align-middle xl:whitespace-nowrap text-sm" style={{ borderRight: '1px solid var(--border-medium)', color: 'var(--text-primary)' }}>
                          {formatDateTime(exp.created_at).full}
                        </td>

                        <td className="p-2 xl:p-3.5 text-center align-middle text-sm font-semibold break-words" style={{ borderRight: '1px solid var(--border-medium)', color: 'var(--text-primary)' }}>
                          {exp.reason || '—'}
                        </td>

                        <td className="p-2 xl:p-3.5 text-center align-middle xl:whitespace-nowrap text-sm font-medium capitalize" style={{ borderRight: '1px solid var(--border-medium)', color: 'var(--text-secondary)' }}>
                          {exp.worker_name || 'General'}
                          {exp.category && <span className="block text-xs normal-case opacity-80">{exp.category}</span>}
                        </td>

                        <td className="p-2 xl:p-3.5 text-center align-middle whitespace-nowrap" style={{ borderRight: '1px solid var(--border-medium)' }}>
                          <PaymentBadge method={exp.payment_mode} />
                        </td>

                        <td className="p-2 xl:p-3.5 text-center align-middle whitespace-nowrap font-bold text-sm tabular-nums" style={{ borderRight: '1px solid var(--border-medium)', color: 'var(--text-primary)' }}>
                          ₹{formatINR(totalAmt, 2)}
                          {exp._pending && <span className="block text-2xs font-semibold uppercase text-[var(--color-warning)]">Not synced</span>}
                        </td>

                        <td className="p-2 xl:p-3.5 text-center align-middle xl:whitespace-nowrap text-sm font-medium" style={{ color: 'var(--text-secondary)', borderRight: canDelete ? '1px solid var(--border-medium)' : undefined }}>
                          {exp.recorded_by || 'Staff'}
                        </td>
                        {canDelete && (
                          <td className="p-2 text-center align-middle">
                            <div className="flex items-center justify-center gap-2">
                              <button type="button" onClick={() => openEditExpense(exp)} title="Edit" aria-label={`Edit expense ${exp.reason || ''}`} className={buttonClass({ variant: 'secondary', size: 'sm', className: 'px-2' })}>
                                <Pencil className="w-3.5 h-3.5" aria-hidden="true" />
                              </button>
                              <button type="button" onClick={() => handleDeleteExpense(exp)} title="Delete" aria-label={`Delete expense ${exp.reason || ''}`} className={buttonClass({ variant: 'quiet-danger', size: 'sm', className: 'px-2' })}>
                                <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                              </button>
                            </div>
                          </td>
                        )}
                      </tr>
                    );
                  })}
                </tbody>
                <tfoot className="sticky bottom-0 z-10 bg-[var(--bg-tertiary)] border-t border-t-[var(--border-medium)]">
                  <tr className="h-11">
                    <td colSpan={4} className="px-2 xl:px-3.5 text-right text-2xs font-semibold uppercase tracking-wider" style={{ color: 'var(--text-secondary)', borderRight: '1px solid var(--border-medium)' }}>
                      Total ({visibleExpenses.length} {visibleExpenses.length === 1 ? 'expense' : 'expenses'})
                    </td>
                    <td className="px-2 xl:px-3.5 text-center text-sm font-bold tabular-nums whitespace-nowrap" style={{ color: 'var(--text-primary)', borderRight: '1px solid var(--border-medium)' }}>
                      ₹{formatINR(totalExpenses, 2)}
                    </td>
                    <td colSpan={canDelete ? 2 : 1} />
                  </tr>
                </tfoot>
              </table>
            </div>
          </>
        )}
      </div>

      {/* Add Expense Modal */}
      {isModalOpen && (
        <Modal
          as="form"
          onSubmit={handleSaveExpense}
          onClose={() => { if (!isSaving) setIsModalOpen(false); }}
          title={editing ? 'Edit Expense' : 'Add Expense'}
          titleId="add-expense-title"
          size="sm"
          zIndex={50}
          footer={(
            <>
              <Button variant="secondary" onClick={() => setIsModalOpen(false)} disabled={isSaving}>Cancel</Button>
              <Button type="submit" variant="primary" loading={isSaving} className="min-w-[140px]">
                <CheckCircle size={14} />
                <span>{editing ? 'Save Changes' : 'Save Expense'}</span>
              </Button>
            </>
          )}
        >
            <div className="flex flex-col gap-4">
              {/* Description */}
              <div>
                <label htmlFor="expense-description" className="block text-xs font-semibold mb-1.5 text-[var(--text-secondary)]">
                  Description <span className="text-[var(--color-error)]">*</span>
                </label>
                <input
                  id="expense-description"
                  type="text"
                  value={reason}
                  onChange={(e) => setReason(e.target.value)}
                  placeholder="e.g. Tea & Snacks, Delivery, Shop Repair"
                  required
                  autoFocus
                  className="w-full h-10 px-3 text-sm rounded-md bg-[var(--bg-input)] text-[var(--text-input)] border border-[var(--border-input)] focus:outline-none focus:border-[var(--color-accent)]"
                />
              </div>

              {/* Amount Input */}
              <div>
                <label htmlFor="expense-amount" className="block text-xs font-semibold mb-1.5 text-[var(--text-secondary)] tabular-nums">
                  Amount (₹) <span className="text-[var(--color-error)]">*</span>
                </label>
                <div className="flex items-center rounded-md bg-[var(--bg-input)] border border-[var(--border-input)] focus-within:border-[var(--color-accent)] transition-colors px-3 h-11 md:h-10">
                  <span className="text-base font-bold text-[var(--color-accent)] mr-2 select-none shrink-0 tabular-nums">₹</span>
                  <input
                  id="expense-amount"
                    type="number" inputMode="decimal"
                    min="1"
                    step="any"
                    value={amount}
                    onChange={(e) => setAmount(e.target.value)}
                    placeholder="0.00"
                    required
                    style={{ outline: 'none', border: 'none', boxShadow: 'none' }}
                    className="compact-field w-full h-full bg-transparent text-base font-bold text-[var(--text-input)] placeholder:text-[var(--text-tertiary)] p-0"
                  />
                </div>
              </div>

              <div>
                <label htmlFor="expense-date" className="block text-xs font-semibold mb-1.5 text-[var(--text-secondary)]">Date</label>
                <DateField id="expense-date" value={expenseDay} onChange={(e) => setExpenseDay(e.target.value || daysAgoKey(0))} max={daysAgoKey(0)} className="w-full" />
              </div>

              {/* Optional Staff / Category */}
              <div>
                <label htmlFor="expense-paid-to" className="block text-xs font-semibold mb-1.5 text-[var(--text-secondary)]">
                  Staff / Paid To (Optional)
                </label>
                <Select
                  id="expense-paid-to"
                  value={selectedWorkerId}
                  onChange={(e) => setSelectedWorkerId(e.target.value)}
                  className="w-full h-10 px-3 text-sm font-medium rounded-md bg-[var(--bg-input)] text-[var(--text-input)] border border-[var(--border-input)] focus:outline-none focus:border-[var(--color-accent)] cursor-pointer"
                >
                  <option value="">General Shop Expense</option>
                  {editing?.worker_id && !workers.some(w => w.id === editing.worker_id) && (
                    <option value={editing.worker_id}>{editing.worker_name}</option>
                  )}
                  {workers.map(w => (
                    <option key={w.id} value={w.id}>
                      {w.name} (Staff)
                    </option>
                  ))}
                </Select>
              </div>

              {/* Category & payment mode */}
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label htmlFor="expense-category" className="block text-xs font-semibold mb-1.5 text-[var(--text-secondary)]">Category</label>
                  <Select
                  id="expense-category"
                    value={category}
                    onChange={(e) => setCategory(e.target.value)}
                    className="w-full h-10 px-2 text-sm font-medium rounded-md bg-[var(--bg-input)] text-[var(--text-input)] border border-[var(--border-input)] focus:outline-none focus:border-[var(--color-accent)]"
                  >
                    <option value="">{selectedWorkerId && selectedWorkerId !== 'GENERAL' ? 'Staff Advance' : 'Other'} (auto)</option>
                    {category && !EXPENSE_CATEGORIES.includes(category) && <option value={category}>{category}</option>}
                    {EXPENSE_CATEGORIES.map(c => <option key={c} value={c}>{c}</option>)}
                  </Select>
                </div>
                <div>
                  <label htmlFor="expense-paid-by" className="block text-xs font-semibold mb-1.5 text-[var(--text-secondary)]">Paid By</label>
                  <Select
                  id="expense-paid-by"
                    value={paymentMode}
                    onChange={(e) => setPaymentMode(e.target.value)}
                    className="w-full h-10 px-2 text-sm font-medium rounded-md bg-[var(--bg-input)] text-[var(--text-input)] border border-[var(--border-input)] focus:outline-none focus:border-[var(--color-accent)]"
                  >
                    {PAYMENT_MODES.map(m => <option key={m} value={m}>{m === 'CASH' ? 'Cash' : m}</option>)}
                  </Select>
                </div>
              </div>

            </div>
        </Modal>
      )}
    </div>
  );
}
