import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import LedgerDayBar from '../components/ledger/LedgerDayBar';
import PageTitleReset from '../components/PageTitleReset';
import StaffBottomNav from '../components/nav/StaffBottomNav';
import { SIGN_OUT_REQUEST } from '../services/signOutRequest';
import { splitStaffBar, staffTabsForRole } from '../services/staffRole';

afterEach(cleanup);

describe('day bar above the phone Sales list', () => {
  const props = { day: '2026-12-25', onPick: vi.fn(), onNewer: vi.fn(), onOlder: vi.fn(), hasNewer: false, hasOlder: true, count: 17, total: 6640 };
  it('shows the day and its total, and steps between days', () => {
    render(<LedgerDayBar {...props} />);
    expect(screen.getByText('Fri, 25 Dec 2026')).toBeInTheDocument();
    expect(screen.getByText('Total (17 sales)')).toBeInTheDocument();
    expect(screen.getByText('₹6,640.00')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Newer day' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'Older day' }));
    expect(props.onOlder).toHaveBeenCalledTimes(1);
    // Right is older, like Next on every other list
    expect(screen.getAllByRole('button').map(b => b.getAttribute('aria-label'))).toEqual(['Newer day', 'Date filter: Fri, 25 Dec 2026', 'Older day']);
    fireEvent.click(screen.getByLabelText(/^Date filter/));
    fireEvent.click(screen.getByRole('button', { name: /20 December 2026/ }));
    expect(props.onPick).toHaveBeenCalledWith({ target: { value: '2026-12-20' } });
  });
  it('shows no total while the sales are not known', () => {
    render(<LedgerDayBar {...props} count={0} total={0} status="Not loaded" />);
    expect(screen.getByText('Not loaded')).toBeInTheDocument();
    expect(screen.queryByText('₹0.00')).toBeNull();
  });
});

describe('Reset beside a page title', () => {
  it('is left out on phones only while there is nothing to reset', () => {
    const { rerender } = render(<PageTitleReset title="Sales" onReset={() => {}} canReset={false} />);
    expect(screen.getByRole('button', { name: 'Reset filters' }).className).toContain('max-md:hidden');
    rerender(<PageTitleReset title="Sales" onReset={() => {}} canReset />);
    expect(screen.getByRole('button', { name: 'Reset filters' }).className).not.toContain('max-md:hidden');
  });
});

describe('Sign Out in the phone More menu', () => {
  it.each(['billable', 'helper', 'supervisor'])('is there for %s staff, and asks the app to confirm', (role) => {
    const asked = vi.fn();
    window.addEventListener(SIGN_OUT_REQUEST, asked);
    const tabs = staffTabsForRole(role).map(key => ({ key, label: key }));
    render(<StaffBottomNav tabs={tabs} activeTab="dashboard" onSelect={() => {}} />);
    fireEvent.click(screen.getByRole('button', { name: 'More' }));
    fireEvent.click(screen.getByRole('button', { name: 'Sign Out' }));
    window.removeEventListener(SIGN_OUT_REQUEST, asked);
    expect(asked).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(splitStaffBar(tabs.map(t => t.key)).onBar.length).toBeLessThanOrEqual(4);
  });
});
