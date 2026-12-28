// Staff account types. The type is kept in workers.password (the real password lives in
// Supabase Auth). A supervisor's tag also contains NON_BILLABLE on purpose: the database
// already refuses sales and box opening for any NON_BILLABLE account, so supervisors can
// never bill, even from an older copy of the app (which shows them as a non-billable helper).

export const STAFF_ROLES = {
  billable: { tag: 'SECURED_IN_AUTH:BILLABLE', label: 'Billing Staff', exportLabel: 'Cashier (Billable Counter Terminal)' },
  helper: { tag: 'SECURED_IN_AUTH:NON_BILLABLE', label: 'Stock Staff', exportLabel: 'Floor Staff (Non-Billable Stock Only)' },
  supervisor: { tag: 'SECURED_IN_AUTH:NON_BILLABLE:SUPERVISOR', label: 'Supervisor', exportLabel: 'Supervisor (Stock Monitoring, No Billing)' },
};

/** 'billable' | 'helper' | 'supervisor' from the workers.password tag. */
export function staffRoleFromTag(tag) {
  const t = String(tag || '');
  if (t.includes('SUPERVISOR')) return 'supervisor';
  if (t.includes('NON_BILLABLE')) return 'helper';
  return 'billable';
}

export function staffTagForRole(role) {
  return (STAFF_ROLES[role] || STAFF_ROLES.billable).tag;
}

export function staffRoleLabel(role) {
  return (STAFF_ROLES[role] || STAFF_ROLES.billable).label;
}

/** Staff screens (tab keys under /terminal) in each account type's bottom bar. */
export function staffTabsForRole(role, { isWarehouseDisabled = false } = {}) {
  if (role === 'supervisor') return ['dashboard', 'print-barcode'];
  if (role === 'helper') return ['dashboard', 'receive', ...(isWarehouseDisabled ? [] : ['transfer']), 'lookup', 'scanner'];
  return ['dashboard', 'checkout', 'sales', 'print-barcode', 'expenses', 'screw-boxes'];
}

/** Every staff screen each account type may open (bottom bar + dashboard tiles). */
export function staffAllowedTabs(role, { isWarehouseDisabled = false } = {}) {
  const tabs = staffTabsForRole(role, { isWarehouseDisabled });
  // Billable cashiers also receive and move stock from their dashboard tiles
  if (role === 'billable') tabs.push('receive', ...(isWarehouseDisabled ? [] : ['transfer']));
  return tabs;
}

// What goes on the phone's bottom bar first when there are more screens than fit
const BAR_PRIORITY = ['dashboard', 'checkout', 'sales', 'expenses', 'receive', 'transfer', 'lookup', 'scanner', 'print-barcode', 'screw-boxes'];

/** Every screen an account may open, in the order of the laptop's side menu. */
export const staffMenuTabs = (role, options) =>
  staffAllowedTabs(role, options).sort((a, b) => BAR_PRIORITY.indexOf(a) - BAR_PRIORITY.indexOf(b));

/** Splits an account's screens (tab keys) into the phone bottom bar (at most 4, beside "More") and the "More" menu. */
export function splitStaffBar(keys) {
  const ordered = [...keys].sort((a, b) => BAR_PRIORITY.indexOf(a) - BAR_PRIORITY.indexOf(b));
  return { onBar: ordered.slice(0, 4), inMore: ordered.slice(4) };
}
