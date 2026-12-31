// Fixes from the UI review: buttons that vanished, dates on Expenses, plain wording.
import { render, screen, fireEvent, within } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { createFakeSupabase } from './helpers/fakeSupabase';
import * as AppContext from '../AppContext';
import { SortControl } from '../components/ui';
import { emptyCartTitle } from '../components/cart/CartTable';
import { splitStaffBar, staffTabsForRole, staffRoleLabel, staffRoleFromTag, STAFF_ROLES } from '../services/staffRole';

const h = vi.hoisted(() => ({ db: null }));
vi.mock('../supabaseClient', () => ({ supabase: new Proxy({}, { get: (_t, key) => h.db[key] }) }));

import OwnerExpenses from '../OwnerExpenses';
import { pickOption } from './helpers/pickOption';

describe('Expenses', () => {
  const at = (daysAgo) => { const d = new Date(); d.setDate(d.getDate() - daysAgo); return d.toISOString(); };
  beforeEach(() => {
    localStorage.setItem('shop_id', 'shop-1');
    vi.spyOn(AppContext, 'useApp').mockReturnValue({ showAlert: vi.fn(), showConfirm: vi.fn(), userRole: 'owner', cashierName: 'Owner', shopSettings: { id: 'shop-1' } });
    h.db = createFakeSupabase({ workers: [], expenses: [
      { id: 'e1', shop_id: 'shop-1', amount: 100, reason: 'Tea today', created_at: at(0) },
      { id: 'e2', shop_id: 'shop-1', amount: 250, reason: 'Auto yesterday', created_at: at(1) },
      { id: 'e3', shop_id: 'shop-1', amount: 5000, reason: 'Old rent', created_at: at(200) },
    ] });
  });
  afterEach(() => { vi.restoreAllMocks(); localStorage.clear(); });

  it('lists and totals only the chosen dates', async () => {
    render(<OwnerExpenses isOwner />);
    const table = await screen.findByRole('table');
    expect(within(table).getByText('Old rent')).toBeInTheDocument();
    expect(within(table).getByText('₹5,350.00')).toBeInTheDocument();

    const dates = screen.getByLabelText('Show expenses for');
    pickOption(dates, 'Today');
    expect(within(table).getByText('Tea today')).toBeInTheDocument();
    expect(within(table).queryByText('Auto yesterday')).toBeNull();
    expect(within(table).getByText(/Total \(1 expense\)/)).toBeInTheDocument();

    pickOption(dates, /7 days|week/i);
    expect(within(table).getByText('Auto yesterday')).toBeInTheDocument();
    expect(within(table).queryByText('Old rent')).toBeNull();
    expect(within(table).getByText('₹350.00')).toBeInTheDocument();
  });

  it('has Delete in its own column', async () => {
    render(<OwnerExpenses isOwner />);
    const table = await screen.findByRole('table');
    expect(within(table).getByRole('columnheader', { name: 'Actions' })).toBeInTheDocument();
    const cell = within(table).getByRole('button', { name: 'Delete expense Old rent' }).closest('td');
    expect(within(cell).getAllByRole('button').map(b => b.title)).toEqual(['Edit', 'Delete']);
  });
});

describe('sorting on phones', () => {
  const options = [{ key: 'name', label: 'Name', textual: true }];
  it('shows the direction button only when there is something to reverse', () => {
    const { rerender } = render(<SortControl options={options} sort={{ key: null, dir: 'desc' }} onChange={() => {}} defaultLabel="Newest first" />);
    expect(screen.queryByRole('button')).toBeNull();
    rerender(<SortControl options={options} sort={{ key: 'name', dir: 'asc' }} onChange={() => {}} defaultLabel="Newest first" />);
    expect(screen.getByRole('button')).toHaveTextContent('A → Z');
  });
});

describe('staff screens', () => {
  it('plain account names, with the saved tags unchanged', () => {
    expect(staffRoleLabel('helper')).toBe('Stock Staff');
    expect(staffRoleLabel('billable')).toBe('Billing Staff');
    expect(STAFF_ROLES.helper.tag).toBe('SECURED_IN_AUTH:NON_BILLABLE');
    expect(staffRoleFromTag(STAFF_ROLES.billable.tag)).toBe('billable');
  });
  it('every screen is on the phone bar or under More', () => {
    for (const role of ['billable', 'helper', 'supervisor']) {
      const tabs = staffTabsForRole(role);
      const { onBar, inMore } = splitStaffBar(tabs);
      expect([...onBar, ...inMore].sort()).toEqual([...tabs].sort());
      expect(onBar.length + (inMore.length ? 1 : 0)).toBeLessThanOrEqual(5);
    }
  });
  it('Receive and Move lists are not called a cart', () => {
    expect(emptyCartTitle('receive')).not.toMatch(/cart/i);
    expect(emptyCartTitle('transfer')).not.toMatch(/cart/i);
    expect(emptyCartTitle('checkout')).toBe('Cart is empty');
  });
});

describe('pop-up layers', () => {
  it('each layer is set once, so pop-ups stay above the top bar', () => {
    const css = readFileSync('src/index.css', 'utf8');
    for (const name of ['--z-header', '--z-modal', '--z-alert', '--z-toast']) {
      expect(css.match(new RegExp(`^\\s*${name}:`, 'gm'))).toHaveLength(1);
    }
  });
});
