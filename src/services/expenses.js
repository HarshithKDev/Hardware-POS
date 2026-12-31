import { supabase } from '../supabaseClient';
import { formatDateTime, formatINR } from '../utils';
import { EXPENSES_CHANGED_EVENT } from './posEvents';

// Expenses that could not be saved to the database yet. They are uploaded in the background
// (see sync.js) and whenever the Expenses page loads.
const getPendingKey = (shopId) => `hardware_pos_expenses_pending_${shopId || 'default'}`;

export const readPendingExpenses = (shopId) => {
  try { return JSON.parse(localStorage.getItem(getPendingKey(shopId)) || '[]') || []; } catch { return []; }
};
export const writePendingExpenses = (shopId, list) => {
  try {
    if (list.length === 0) localStorage.removeItem(getPendingKey(shopId));
    else localStorage.setItem(getPendingKey(shopId), JSON.stringify(list));
  } catch { /* storage full */ }
};

const isMissingColumn = (error) => Boolean(error)
  && (error.code === '42703' || error.code === 'PGRST204' || /shop_id/.test(error.message || ''));

// Insert with shop_id; if the column doesn't exist yet (migration not run), retry without it.
export async function insertExpenseRemote(expense) {
  const { _pending, ...row } = expense;
  let { error } = await supabase.from('expenses').insert([row]);
  if (isMissingColumn(error)) {
    const { shop_id: _s, ...withoutShop } = row;
    ({ error } = await supabase.from('expenses').insert([withoutShop]));
  }
  // Already saved by an earlier attempt whose response was lost -> treat as success
  if (error && error.code === '23505') return null;
  return error;
}

const isAnotherDay = (iso) => new Date(iso).toLocaleDateString('en-CA') !== new Date().toLocaleDateString('en-CA');

/** One readable line about an expense, e.g. for the audit log. */
export const describeExpense = (e) =>
  `₹${formatINR(Number(e.amount) || 0, 2)} (${e.payment_mode || 'CASH'}, ${e.category || 'Other'}) for "${e.reason}" (${e.worker_name || 'General Shop'})${isAnotherDay(e.created_at) ? `, dated ${formatDateTime(e.created_at).full}` : ''}`;

export async function logExpense(action, expense, changes, performedBy) {
  try {
    const { error } = await supabase.from('audit_logs').insert([{
      shop_id: expense.shop_id || localStorage.getItem('shop_id'),
      action_type: action,
      barcode: 'CASH',
      item_name: expense.worker_name || 'General Shop',
      changes,
      performed_by: performedBy || expense.recorded_by || 'Staff',
    }]);
    if (error) console.warn('Audit log write error:', error.message);
  } catch (e) {
    console.warn('Audit log write error:', e?.message);
  }
}

let uploading = null;
/**
 * Sends the expenses saved on this device while the server could not be reached. Runs once at a
 * time. Returns how many were sent.
 */
export function uploadPendingExpenses(shopId) {
  if (uploading) return uploading;
  if (readPendingExpenses(shopId).length === 0) return Promise.resolve(0);
  uploading = (async () => {
    let sent = 0;
    for (const exp of readPendingExpenses(shopId)) {
      let error;
      try { error = await insertExpenseRemote(exp); } catch (e) { error = e; }
      if (error) continue;
      sent += 1;
      // Read again: another expense may have been added meanwhile
      writePendingExpenses(shopId, readPendingExpenses(shopId).filter(p => p.id !== exp.id));
      await logExpense('EXPENSE', exp, `Expense: ${describeExpense(exp)}, added while offline`);
    }
    if (sent > 0) window.dispatchEvent(new Event(EXPENSES_CHANGED_EVENT));
    return sent;
  })().finally(() => { uploading = null; });
  return uploading;
}
