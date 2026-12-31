import { useState } from 'react';
import { getPerformedBy } from './utils';
import { isMissingFunctionError } from './services/posRpc';
import { supabase, provisioningClient } from './supabaseClient';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { useApp } from './AppContext';
import { getWorkerEmail, getAdminEmail } from './constants';
import { staffRoleFromTag, staffRoleLabel, staffTagForRole } from './services/staffRole';
import { Spinner, LoadFailed } from './SharedUI';
import { Eye, EyeOff, Pencil, Trash2 } from 'lucide-react';
import PageTitleReset from './components/PageTitleReset';
import { buttonClass, Modal, Button, Input, TableSkeleton, Select } from './components/ui';

const ROLE_BADGE_COLORS = {
  billable: { backgroundColor: 'var(--color-success-bg)', color: 'var(--color-success)' },
  helper: { backgroundColor: 'var(--bg-tertiary)', color: 'var(--text-secondary)' },
  supervisor: { backgroundColor: 'var(--color-accent-bg)', color: 'var(--color-accent)' },
};

const STAFF_TYPE_OPTIONS = [
  <option key="billable" value="billable">Billing Staff (bills at the counter)</option>,
  <option key="helper" value="helper">Stock Staff (receive / move stock, no billing)</option>,
  <option key="supervisor" value="supervisor">Supervisor (watches stock, no billing)</option>,
];

function StaffRoleBadge({ role, className = '' }) {
  return (
    <span className={`${className} text-2xs font-semibold uppercase tracking-wider rounded-md`} style={ROLE_BADGE_COLORS[role] || ROLE_BADGE_COLORS.billable}>
      {staffRoleLabel(role)}
    </span>
  );
}

export default function OwnerStaff() {
  const { showAlert, showConfirm } = useApp();
  const queryClient = useQueryClient();

  const [newStaffName, setNewStaffName] = useState('');
  const [newStaffPassword, setNewStaffPassword] = useState('');
  const [newStaffRole, setNewStaffRole] = useState('billable');
  // Phones: the add form opens on demand so the staff list is visible first
  const [showAddForm, setShowAddForm] = useState(false);
  const [showNewPassword, setShowNewPassword] = useState(false);
  const [showPromptModal, setShowPromptModal] = useState(false);
  const [promptPassword, setPromptPassword] = useState('');
  const [isVerifying, setIsVerifying] = useState(false);

  const shopId = localStorage.getItem('shop_id');

  const { data: staffList = [], isLoading, isError: staffFailed, refetch: refetchStaff } = useQuery({
    queryKey: ['staff', shopId],
    queryFn: async () => {
      let query = supabase.from('workers').select('*').order('name', { ascending: true });
      if (shopId) {
        query = query.eq('shop_id', shopId);
      }
      const { data, error } = await query;
      if (error) throw error;
      return data || [];
    },
  });

  const addStaffMutation = useMutation({
    mutationFn: async ({ name, password, role }) => {
      const email = getWorkerEmail(name, shopId);
      const cleanName = name.trim();

      // Signs in as the new staff member on the side client (the owner stays signed in) and
      // returns their account id, or the error the login page would get.
      const tryStaffSignIn = async () => {
        const { data, error } = await provisioningClient.auth.signInWithPassword({ email, password });
        try { await provisioningClient.auth.signOut({ scope: 'local' }); } catch { /* nothing to clean up */ }
        return { id: data?.user?.id || null, error };
      };
      const isUnconfirmed = (err) => /not confirmed/i.test(String(err?.message || ''));

      const { error: authError } = await provisioningClient.auth.signUp({ email, password });
      if (authError && !/already (been )?registered|already exists/i.test(authError.message || '')) {
        throw new Error(authError.message);
      }

      // Check the login really works before saving the staff member. signUp alone is not proof:
      // with "Confirm email" on, Supabase keeps the account unconfirmed (staff addresses can
      // never receive the email) and, for a name that already has a login, it hands back a
      // stand-in account instead of an error. Either way the staff member would be told
      // "wrong password" at the login page.
      let { id: userId, error: signInError } = await tryStaffSignIn();
      if (!userId && isUnconfirmed(signInError)) {
        const { error: confirmError } = await supabase.rpc('pos_confirm_worker_login', { p_email: email });
        if (confirmError) {
          if (isMissingFunctionError(confirmError, 'pos_confirm_worker_login')) {
            throw new Error('The new login was created but Supabase is waiting for an email confirmation that staff accounts can never receive. Run supabase/migrations/20261128_staff_login_confirm.sql in the Supabase SQL Editor (or turn off "Confirm email" under Authentication → Sign In / Providers → Email), then add this staff member again with the same name and password.');
          }
          throw new Error(confirmError.message);
        }
        ({ id: userId, error: signInError } = await tryStaffSignIn());
      }
      if (!userId) {
        if (authError || /invalid login credentials/i.test(String(signInError?.message || ''))) {
          // A sign-in with this name already exists, usually from an earlier attempt or a staff
          // member removed before their login could be deleted, and this password does not open it.
          throw new Error(`A login named "${cleanName}" already exists with a different password. Enter that password to finish adding them, or use a different name.`);
        }
        throw new Error(signInError?.message || 'Failed to create worker account.');
      }

      const { error: dbError } = await supabase.from('workers').insert([{
        id: userId,
        shop_id: shopId,
        name: cleanName,
        password: staffTagForRole(role)
      }]);

      if (dbError?.code === '23505') {
        // Already in the list with this same login (e.g. added again to fix a login that was
        // never activated): the login works now, so nothing more to save.
        let existingQuery = supabase.from('workers').select('id').eq('id', userId);
        if (shopId) existingQuery = existingQuery.eq('shop_id', shopId);
        const { data: existingRow } = await existingQuery.maybeSingle();
        if (existingRow) return { reactivated: true, name: cleanName };
        throw new Error(`"${cleanName}" is already in the staff list.`);
      }
      if (dbError) throw new Error(dbError.message);

      await supabase.from('audit_logs').insert([{
        shop_id: shopId,
        action_type: 'CREATE',
        barcode: 'STAFF',
        item_name: name.trim(),
        changes: `Created Staff Account: ${name.trim()} (${staffRoleLabel(role)})`,
        performed_by: getPerformedBy()
      }]);
    },
    onSuccess: (result) => {
      queryClient.invalidateQueries({ queryKey: ['staff'] });
      setNewStaffName('');
      setNewStaffPassword('');
      setNewStaffRole('billable');
      showAlert(
        result?.reactivated
          ? `${result.name} is already on the staff list. Their login has been checked and now works with this password.`
          : 'Staff member added.',
        'Success'
      );
    },
    onError: (e) => showAlert(e.message, 'Failed to add staff'),
  });

  const removeStaffMutation = useMutation({
    mutationFn: async ({ id, name }) => {
      // Removes the staff member and their sign-in account in one step (owner only)
      const { error: rpcError } = await supabase.rpc('pos_remove_worker', { p_worker_id: id });
      let loginRemoved = !rpcError;
      if (rpcError) {
        if (!isMissingFunctionError(rpcError, 'pos_remove_worker')) throw rpcError;
        // Database not updated yet: remove from the staff list only
        let delQuery = supabase.from('workers').delete().eq('id', id);
        if (shopId) delQuery = delQuery.eq('shop_id', shopId);
        const { error } = await delQuery;
        if (error) throw error;
        loginRemoved = false;
      }

      await supabase.from('audit_logs').insert([{
        shop_id: shopId,
        action_type: 'DELETE',
        barcode: 'STAFF',
        item_name: name,
        changes: `Removed Staff Account: ${name}${loginRemoved ? ' (login deleted)' : ''}`,
        performed_by: getPerformedBy()
      }]);
      return { loginRemoved };
    },
    onSuccess: ({ loginRemoved }) => {
      queryClient.invalidateQueries({ queryKey: ['staff'] });
      showAlert(
        loginRemoved
          ? 'Staff member removed. Their login no longer works.'
          : "Worker removed from active staff. \n\nIMPORTANT: To fully revoke login access, you must also delete their account from the Supabase Authentication dashboard.",
        loginRemoved ? 'Removed' : 'Partial Success'
      );
    },
    onError: (e) => showAlert(e.message, 'Failed to remove staff'),
  });

  const handleAddStaff = (e) => {
    e.preventDefault();
    if (!newStaffName.trim()) return showAlert("Name cannot be empty.", "Check the staff details");
    if (newStaffPassword.length < 6) return showAlert("Password must be at least 6 characters.", "Check the staff details");
    if (newStaffPassword !== newStaffPassword.trim()) return showAlert("The password starts or ends with a space. Remove the space so the staff member can type it at login.", "Check the staff details");
    if (!newStaffName.trim().toLowerCase().replace(/[^a-z0-9]/g, '')) return showAlert("The name needs at least one English letter or number (it is used for the staff login).", "Check the staff details");
    
    setPromptPassword('');
    setShowPromptModal(true);
  };

  const confirmAddStaff = async (e) => {
    e.preventDefault();
    if (!promptPassword) return;

    setIsVerifying(true);
    try {
      const { error: authError } = await supabase.auth.signInWithPassword({
        email: getAdminEmail(),
        password: promptPassword
      });
      
      if (authError) {
        setIsVerifying(false);
        return showAlert("Invalid Owner Password. Cannot add staff.", "Authentication Failed");
      }

      addStaffMutation.mutate({ name: newStaffName, password: newStaffPassword, role: newStaffRole });
      setShowPromptModal(false);
    } catch (err) {
      showAlert(err.message, "Couldn't add staff");
    } finally {
      setIsVerifying(false);
    }
  };

  // Editing: account type and, if typed, a new password
  const [editing, setEditing] = useState(null);
  const [editRole, setEditRole] = useState('billable');
  const [editPassword, setEditPassword] = useState('');
  const openEdit = (staff) => {
    setEditing(staff);
    setEditRole(staffRoleFromTag(staff.password));
    setEditPassword('');
  };

  const editStaffMutation = useMutation({
    mutationFn: async ({ staff, role, password }) => {
      const done = [];
      if (password) {
        const { error } = await supabase.rpc('pos_set_worker_password', { p_worker_id: staff.id, p_password: password });
        if (error) {
          throw new Error(isMissingFunctionError(error, 'pos_set_worker_password')
            ? 'Changing a staff password needs a one-time database update: run supabase/migrations/20261231_final_fixes.sql in the Supabase SQL Editor. Nothing was changed.'
            : error.message);
        }
        done.push('password changed');
      }
      if (role !== staffRoleFromTag(staff.password)) {
        let query = supabase.from('workers').update({ password: staffTagForRole(role) }).eq('id', staff.id);
        if (shopId) query = query.eq('shop_id', shopId);
        const { data, error } = await query.select('id');
        if (error || !data?.length) {
          throw new Error(`${done.length ? 'The password was changed, but the' : 'The'} account type could not be saved${error ? `: ${error.message}` : '.'}`);
        }
        done.push(`account type changed from ${staffRoleLabel(staffRoleFromTag(staff.password))} to ${staffRoleLabel(role)}`);
      }
      await supabase.from('audit_logs').insert([{
        shop_id: shopId,
        action_type: 'UPDATE',
        barcode: 'STAFF',
        item_name: staff.name,
        changes: `Staff Account ${staff.name}: ${done.join(', ')}`,
        performed_by: getPerformedBy()
      }]);
      return { name: staff.name, done };
    },
    onSuccess: ({ name, done }) => {
      setEditing(null);
      showAlert(`${name}: ${done.join(' and ')}.`, 'Success');
    },
    onError: (e) => showAlert(e.message, "Couldn't change staff member"),
    onSettled: () => queryClient.invalidateQueries({ queryKey: ['staff'] }),
  });

  const handleEdit = (e) => {
    e.preventDefault();
    if (editPassword && editPassword.length < 6) return showAlert("Password must be at least 6 characters.", "Check the staff details");
    if (editPassword !== editPassword.trim()) return showAlert("The password starts or ends with a space. Remove the space so the staff member can type it at login.", "Check the staff details");
    if (!editPassword && editRole === staffRoleFromTag(editing.password)) return setEditing(null);
    editStaffMutation.mutate({ staff: editing, role: editRole, password: editPassword });
  };

  const handleRemove = (id, name) => {
    showConfirm(
      `Remove ${name}? Their login will stop working.`,
      () => removeStaffMutation.mutate({ id, name }),
      "Remove Staff",
      "Remove Staff",
      "Cancel",
      true
    );
  };

  return (
    <div className="flex flex-col h-full gap-6 animate-fade-in w-full page-scroll max-md:overflow-y-auto">
      <PageTitleReset
        title="Manage Staff"
      />

      <div className={`${showAddForm ? 'p-4 bg-[var(--bg-secondary)]' : 'p-0 max-md:border-0 md:bg-[var(--bg-secondary)]'} md:p-6 rounded-lg flex-shrink-0 border border-[var(--border-light)]`}>
        <button
          type="button"
          onClick={() => setShowAddForm(v => !v)}
          aria-expanded={showAddForm}
          className={buttonClass({ variant: showAddForm ? 'secondary' : 'primary', size: 'md', className: `md:hidden w-full ${showAddForm ? 'mb-4' : ''}` })}
        >
          {showAddForm ? 'Close' : '+ Add Staff Member'}
        </button>
        <h2 className={`${showAddForm ? '' : 'max-md:hidden'} text-sm font-semibold mb-4`} style={{ color: 'var(--text-secondary)' }}>Add Staff Member</h2>
        <form onSubmit={handleAddStaff} className={`${showAddForm ? '' : 'max-md:hidden'} flex flex-col md:flex-row gap-4 items-start md:items-end`}>
          <div className="w-full md:flex-1">
            <label className="block text-xs font-semibold mb-1 text-[var(--text-tertiary)]" htmlFor="staff-name">Full Name <span className="text-[var(--color-error)]">*</span></label>
            <input
              id="staff-name"
              type="text"
              value={newStaffName}
              onChange={(e) => setNewStaffName(e.target.value)}
              placeholder="e.g. Ramesh Kumar"
              className="w-full h-10 px-3 text-sm focus:outline-none rounded-md"
              style={{ border: '1px solid var(--border-input)', backgroundColor: 'var(--bg-input)', color: 'var(--text-input)' }}
            />
          </div>
          <div className="w-full md:flex-1">
            <label className="block text-xs font-semibold mb-1 text-[var(--text-tertiary)]" htmlFor="staff-pwd">Login Password <span className="text-[var(--color-error)]">*</span></label>
            <div className="relative">
              <input
                id="staff-pwd"
                type={showNewPassword ? 'text' : 'password'}
                autoComplete="new-password"
                autoCapitalize="none"
                autoCorrect="off"
                spellCheck={false}
                value={newStaffPassword}
                onChange={(e) => setNewStaffPassword(e.target.value)}
                placeholder="Min. 6 characters"
                className="w-full h-10 pl-3 pr-11 text-sm focus:outline-none rounded-md"
                style={{ border: '1px solid var(--border-input)', backgroundColor: 'var(--bg-input)', color: 'var(--text-input)' }}
              />
              <button
                type="button"
                onClick={() => setShowNewPassword(v => !v)}
                aria-label={showNewPassword ? 'Hide password' : 'Show password'}
                className="tap-area absolute inset-y-0 right-0 px-3 text-[var(--text-secondary)] hover:text-[var(--text-primary)] bg-transparent border-0"
              >
                {showNewPassword ? <EyeOff className="w-4 h-4" aria-hidden="true" /> : <Eye className="w-4 h-4" aria-hidden="true" />}
              </button>
            </div>
          </div>
          <div className="w-full md:flex-1">
            <label className="block text-xs font-semibold mb-1 text-[var(--text-tertiary)]" htmlFor="staff-type">Account Type <span className="text-[var(--color-error)]">*</span></label>
            <div className="relative">
              <Select
                id="staff-type"
                value={newStaffRole}
                onChange={(e) => setNewStaffRole(e.target.value)}
                className="w-full h-10 px-3 text-sm focus:outline-none rounded-md appearance-none cursor-pointer"
                style={{ border: '1px solid var(--border-input)', backgroundColor: 'var(--bg-input)', color: 'var(--text-input)' }}
              >
                {STAFF_TYPE_OPTIONS}
              </Select>
            </div>
          </div>
          <div className="w-full md:w-auto">
            <button
              type="submit"
              disabled={addStaffMutation.isPending}
              className={buttonClass({ variant: 'primary', size: 'md', className: 'w-full md:w-auto min-w-[150px]' })}
            >
              {addStaffMutation.isPending ? <Spinner className="w-5 h-5 text-white" /> : 'Create Account'}
            </button>
          </div>
        </form>
      </div>

      <div className="flex-1 overflow-auto max-md:flex-none max-md:overflow-clip rounded-lg border border-[var(--border-light)] shadow-sm bg-[var(--bg-secondary)]">
        {/* Mobile View: Card List */}
        {/* Every row has its own bottom line, the last one included (the list box is taller than the rows) */}
        <div className="md:hidden flex flex-col">
          {isLoading ? (
            <TableSkeleton rows={4} cols={2} label="Loading staff…" />
          ) : staffFailed && staffList.length === 0 ? (
            <LoadFailed what="the staff list" onRetry={() => refetchStaff()} />
          ) : staffList.length === 0 ? (
            <div className="p-8 text-center text-sm font-semibold text-[var(--text-tertiary)]">No staff members added yet</div>
          ) : staffList.map(staff => (
            <div key={staff.id} className="p-4 flex items-center justify-between gap-3 border-b last:border-b-0 border-[var(--border-medium)]">
              <div className="flex flex-col gap-1 min-w-0">
                <span title={String(staff.name ?? '')} className="font-bold text-base truncate text-[var(--text-primary)]">{staff.name}</span>
                <div>
                  <StaffRoleBadge role={staffRoleFromTag(staff.password)} className="px-2 py-0.5 inline-block" />
                </div>
              </div>
              <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={() => openEdit(staff)}
                className={buttonClass({ variant: 'secondary', size: 'sm', className: 'shrink-0' })}
                aria-label={`Edit ${staff.name}`}
              >
                <Pencil className="w-3.5 h-3.5" aria-hidden="true" /> Edit
              </button>
              <button
                onClick={() => handleRemove(staff.id, staff.name)}
                disabled={removeStaffMutation.isPending}
                className={buttonClass({ variant: 'quiet-danger', size: 'sm', className: 'shrink-0' })}
                aria-label={`Remove ${staff.name}`}
              >
                <Trash2 className="w-3.5 h-3.5" aria-hidden="true" /> Remove
              </button>
              </div>
            </div>
          ))}
        </div>

        {/* Laptop / Desktop View: Exact Table */}
        <table className={`hidden md:table w-full min-w-[480px] text-center border-collapse ${(isLoading || staffList.length === 0) ? 'h-full' : ''}`}>
          <thead className="sticky top-0 z-20" style={{ backgroundColor: 'var(--bg-tertiary)', borderBottom: '1px solid var(--border-medium)' }}>
            <tr className="h-10 text-2xs font-semibold uppercase tracking-wider" style={{ color: 'var(--text-secondary)' }}>
              <th className="p-4 w-5/12 text-center" style={{ borderRight: '1px solid var(--border-medium)' }}>Staff Name</th>
              <th className="p-4 w-4/12 text-center" style={{ borderRight: '1px solid var(--border-medium)' }}>Account Type</th>
              <th className="p-4 text-center w-3/12">Actions</th>
            </tr>
          </thead>
          <tbody>
            {isLoading ? (
              <tr><td colSpan="3" className="p-0"><TableSkeleton rows={4} cols={3} label="Loading staff…" /></td></tr>
            ) : staffFailed && staffList.length === 0 ? (
              <tr><td colSpan="3" className="p-0"><LoadFailed what="the staff list" onRetry={() => refetchStaff()} /></td></tr>
            ) : staffList.length === 0 ? (
              <tr><td colSpan="3" className="h-full align-middle text-center text-sm font-semibold" style={{ color: 'var(--text-tertiary)' }}>No staff members added yet</td></tr>
            ) : staffList.map(staff => (
              <tr key={staff.id} className="transition-colors hover:bg-[var(--bg-hover)]" style={{ borderBottom: '1px solid var(--border-medium)' }}>
                <td className="p-4 text-sm font-medium text-center" style={{ color: 'var(--text-primary)', borderRight: '1px solid var(--border-medium)' }}>{staff.name}</td>
                <td className="p-4 text-center" style={{ borderRight: '1px solid var(--border-medium)' }}>
                  <StaffRoleBadge role={staffRoleFromTag(staff.password)} className="px-2 py-1" />
                </td>
                <td className="p-4 text-center">
                  <div className="flex items-center justify-center gap-2">
                  <button
                type="button"
                onClick={() => openEdit(staff)}
                className={buttonClass({ variant: 'secondary', size: 'sm', className: 'shrink-0' })}
                aria-label={`Edit ${staff.name}`}
              >
                <Pencil className="w-3.5 h-3.5" aria-hidden="true" /> Edit
              </button>
                  {/* Same look as every other delete button in the app */}
                  <button
                    type="button"
                    onClick={() => handleRemove(staff.id, staff.name)}
                    disabled={removeStaffMutation.isPending}
                    className={buttonClass({ variant: 'quiet-danger', size: 'sm' })}
                    aria-label={`Remove ${staff.name}`}
                  >
                    <Trash2 className="w-3.5 h-3.5" aria-hidden="true" /> Remove
                  </button>
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {editing && (
        <Modal
          as="form"
          onSubmit={handleEdit}
          onClose={() => { if (!editStaffMutation.isPending) setEditing(null); }}
          title={`Edit ${editing.name}`}
          titleId="edit-staff-title"
          size="sm"
          zIndex={50}
          footer={(
            <>
              <Button variant="secondary" onClick={() => setEditing(null)} disabled={editStaffMutation.isPending}>Cancel</Button>
              <Button type="submit" variant="primary" loading={editStaffMutation.isPending} className="min-w-[96px]">Save</Button>
            </>
          )}
        >
          <div className="flex flex-col gap-4">
            <div>
              <label className="block text-xs font-semibold mb-1 text-[var(--text-secondary)]" htmlFor="edit-staff-type">Account Type</label>
              <Select
                id="edit-staff-type"
                value={editRole}
                onChange={(e) => setEditRole(e.target.value)}
                className="w-full h-10 px-3 text-sm focus:outline-none rounded-md cursor-pointer border border-[var(--border-input)] bg-[var(--bg-input)] text-[var(--text-input)]"
              >
                {STAFF_TYPE_OPTIONS}
              </Select>
            </div>
            <Input
              id="edit-staff-password"
              label="New Password"
              type="text"
              autoComplete="off"
              autoCapitalize="none"
              spellCheck={false}
              value={editPassword}
              onChange={(e) => setEditPassword(e.target.value)}
              placeholder="Leave empty to keep the old one"
            />
          </div>
        </Modal>
      )}
      {/* Owner Password Prompt Modal */}
      {showPromptModal && (
        <Modal
          as="form"
          onSubmit={confirmAddStaff}
          onClose={() => { if (!isVerifying) setShowPromptModal(false); }}
          title="Confirm Staff Addition"
          subtitle="Enter the owner password to confirm adding this staff member."
          titleId="confirm-staff-title"
          size="sm"
          zIndex={50}
          footer={(
            <>
              <Button variant="secondary" onClick={() => setShowPromptModal(false)} disabled={isVerifying}>Cancel</Button>
              <Button type="submit" variant="primary" disabled={!promptPassword} loading={isVerifying} className="min-w-[96px]">Confirm</Button>
            </>
          )}
        >
          <Input
            id="owner-password-confirm"
            label="Owner Password"
            type="password"
            autoFocus
            autoComplete="current-password"
            value={promptPassword}
            onChange={(e) => setPromptPassword(e.target.value)}
            placeholder="Owner Password"
          />
        </Modal>
      )}
    </div>
  );
}