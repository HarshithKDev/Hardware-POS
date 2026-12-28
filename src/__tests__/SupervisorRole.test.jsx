import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import '@testing-library/jest-dom';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  staffRoleFromTag, staffTagForRole, staffTabsForRole, staffAllowedTabs, STAFF_ROLES,
} from '../services/staffRole';

describe('staff account types', () => {
  it('reads the account type from the staff tag', () => {
    expect(staffRoleFromTag('SECURED_IN_AUTH:BILLABLE')).toBe('billable');
    expect(staffRoleFromTag('SECURED_IN_AUTH:NON_BILLABLE')).toBe('helper');
    expect(staffRoleFromTag('SECURED_IN_AUTH:NON_BILLABLE:SUPERVISOR')).toBe('supervisor');
    expect(staffRoleFromTag(undefined)).toBe('billable');
    expect(staffRoleFromTag(staffTagForRole('supervisor'))).toBe('supervisor');
  });

  it("keeps NON_BILLABLE in the supervisor tag so the database refuses sales", () => {
    expect(STAFF_ROLES.supervisor.tag).toContain('NON_BILLABLE');
  });

  it('gives the supervisor stock pages only: no billing, receiving or moving stock', () => {
    const tabs = staffAllowedTabs('supervisor');
    expect(tabs).toEqual(['dashboard', 'print-barcode']);
    ['checkout', 'sales', 'expenses', 'receive', 'transfer', 'screw-boxes', 'scanner', 'lookup'].forEach(t => expect(tabs).not.toContain(t));
  });

  it('keeps the other account types as before', () => {
    expect(staffTabsForRole('billable')).toEqual(['dashboard', 'checkout', 'sales', 'print-barcode', 'expenses', 'screw-boxes']);
    expect(staffAllowedTabs('billable')).toEqual(expect.arrayContaining(['receive', 'transfer']));
    expect(staffAllowedTabs('billable', { isWarehouseDisabled: true })).not.toContain('transfer');
    expect(staffTabsForRole('helper')).toEqual(['dashboard', 'receive', 'transfer', 'lookup', 'scanner']);
  });
});

// ---- The staff screens for a supervisor ----
let workerTag = 'SECURED_IN_AUTH:NON_BILLABLE:SUPERVISOR';
vi.mock('../supabaseClient', () => ({
  supabase: {
    from: () => {
      const b = {
        select: () => b, eq: () => b, lt: () => b, order: () => b, ilike: () => b, or: () => b, in: () => b,
        range: () => Promise.resolve({ data: [], count: 0, error: null }),
        maybeSingle: () => Promise.resolve({ data: workerTag ? { password: workerTag } : null, error: null }),
        then: (resolve) => Promise.resolve({ data: [], count: 0, error: null }).then(resolve),
      };
      return b;
    },
    channel: () => ({ on() { return this; }, subscribe() { return this; } }),
    removeChannel: () => {},
  },
}));
vi.mock('../services/db', async (importOriginal) => ({
  ...(await importOriginal()),
  getInventoryByQuery: vi.fn(async () => ({ data: [], totalCount: 0 })),
  getLocalCategories: vi.fn(async () => []),
  setLocalCategories: vi.fn(async () => {}),
  getLocalSubcategories: vi.fn(async () => []),
  setLocalSubcategories: vi.fn(async () => {}),
}));
vi.mock('../AppContext', () => ({
  useApp: () => ({
    shopSettings: { id: 'shop-1' }, cashierName: 'Suresh', userRole: 'Suresh', isWarehouseDisabled: false,
    showAlert: vi.fn(), showConfirm: vi.fn(), showToast: vi.fn(), alertConfig: {}, confirmConfig: {},
  }),
}));

const { default: WorkerBilling } = await import('../WorkerBilling');

function renderAt(path) {
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route path="/terminal/:tab" element={<WorkerBilling />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>
  );
}

describe('supervisor screens', () => {
  beforeEach(() => {
    localStorage.clear();
    localStorage.setItem('shop_id', 'shop-1');
    workerTag = 'SECURED_IN_AUTH:NON_BILLABLE:SUPERVISOR';
  });

  it('shows barcode printing on the dashboard, and no lookup, billing or stock-in tiles', async () => {
    renderAt('/terminal/dashboard');
    expect((await screen.findAllByText(/Print/)).length).toBeGreaterThan(0);
    expect(screen.queryByText(/Item Lookup/)).not.toBeInTheDocument();
    expect(screen.queryByText(/Checkout/)).not.toBeInTheDocument();
    expect(screen.queryByText(/Receive Stock/)).not.toBeInTheDocument();
    expect(screen.queryByText(/Move to Store/)).not.toBeInTheDocument();
    // bottom bar: only the supervisor's pages
    const nav = screen.getByRole('navigation', { name: 'Staff navigation' });
    expect(nav).not.toHaveTextContent('Lookup');
    expect(nav).toHaveTextContent('Barcodes');
    expect(nav).not.toHaveTextContent('Checkout');
    expect(nav).not.toHaveTextContent('Receive');
    expect(nav).not.toHaveTextContent('Move');
  });

  it.each(['checkout', 'receive', 'transfer', 'sales', 'expenses', 'screw-boxes', 'scanner', 'lookup'])('blocks the %s page', async (tab) => {
    renderAt(`/terminal/${tab}`);
    expect(await screen.findByText("This page isn't available for your account")).toBeInTheDocument();
  });

  it('remembers a supervisor offline (no billing while the account type cannot be loaded)', async () => {
    localStorage.setItem('pos_worker_role_shop-1_Suresh', 'supervisor');
    workerTag = null; // the type could not be read from the server
    renderAt('/terminal/checkout');
    expect(await screen.findByText("This page isn't available for your account")).toBeInTheDocument();
  });
});

describe('staff dashboard stock list order', () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    localStorage.setItem('shop_id', 'shop-1');
    workerTag = 'SECURED_IN_AUTH:NON_BILLABLE:SUPERVISOR';
  });

  it('sorts by a column header, ascending then descending', async () => {
    const db = await import('../services/db');
    db.getInventoryByQuery.mockImplementation(async () => ({
      data: [{ id: '1', barcode: '1001', name: 'Mirror', price: 500, stock_store: 4, stock_warehouse: 2 }],
      totalCount: 1,
    }));
    renderAt('/terminal/dashboard');
    const mrp = await screen.findByTitle('Sort by MRP');
    fireEvent.click(mrp);
    await waitFor(() => expect(db.getInventoryByQuery).toHaveBeenCalledWith(expect.objectContaining({ sortOption: 'price-asc' })));
    fireEvent.click(await screen.findByTitle('Sort by MRP'));
    await waitFor(() => expect(db.getInventoryByQuery).toHaveBeenCalledWith(expect.objectContaining({ sortOption: 'price-desc' })));
    fireEvent.click(await screen.findByTitle('Sort by Store'));
    await waitFor(() => expect(db.getInventoryByQuery).toHaveBeenCalledWith(expect.objectContaining({ sortOption: 'storestock-asc' })));
  });
});
