import { useState } from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const getInventoryByQuery = vi.fn();
vi.mock('../services/db', async (orig) => ({ ...(await orig()), getInventoryByQuery: (...a) => getInventoryByQuery(...a) }));

import ItemSearch from '../components/lookup/ItemSearch';
import StaffSideNav from '../components/nav/StaffSideNav';
import { staffMenuTabs, staffAllowedTabs } from '../services/staffRole';
import { useListPlace } from '../hooks/useListPlace';

const item = (barcode, name) => ({ barcode, name, stock_store: 4, unit: 'PCS' });
const found = (...items) => ({ items, data: items, totalCount: items.length, catalogUnavailable: false });
const show = (onPick) => render(
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    <ItemSearch onPick={onPick} showStock={(i) => `${i.stock_store} pcs`} />
  </QueryClientProvider>
);
const type = (text) => fireEvent.change(screen.getByLabelText('Search items by barcode or name'), { target: { value: text } });

describe('Item Lookup by typing', () => {
  beforeEach(() => getInventoryByQuery.mockReset());

  it('lists the matching items and opens the one that is tapped', async () => {
    getInventoryByQuery.mockResolvedValue(found(item('1001', 'Door Hinge'), item('1002', 'Door Handle')));
    const onPick = vi.fn();
    show(onPick);
    type('door');
    const list = await screen.findByRole('list', { name: 'Matching items' });
    expect(within(list).getAllByText('4 pcs')).toHaveLength(2);
    fireEvent.click(within(list).getByText('Door Handle'));
    expect(onPick).toHaveBeenCalledWith('1002');
  });

  it('Find opens an exact barcode at once, even when other items also match', async () => {
    getInventoryByQuery.mockResolvedValue(found(item('10012', 'Other'), item('1001', 'Door Hinge')));
    const onPick = vi.fn();
    show(onPick);
    type('1001');
    fireEvent.click(screen.getByRole('button', { name: 'Find' }));
    await waitFor(() => expect(onPick).toHaveBeenCalledWith('1001'));
    expect(onPick).toHaveBeenCalledTimes(1);
  });

  it('Find passes on a batch label, and does not guess between several names', async () => {
    getInventoryByQuery.mockResolvedValue(found());
    const onPick = vi.fn();
    show(onPick);
    type('1001-02');
    fireEvent.click(screen.getByRole('button', { name: 'Find' }));
    await waitFor(() => expect(onPick).toHaveBeenCalledWith('1001-02'));

    onPick.mockClear();
    getInventoryByQuery.mockResolvedValue(found(item('1', 'Door A'), item('2', 'Door B')));
    type('door');
    fireEvent.click(screen.getByRole('button', { name: 'Find' }));
    expect(await screen.findByText('Door A')).toBeInTheDocument();
    expect(onPick).not.toHaveBeenCalled();
  });

  it('says so when nothing matches', async () => {
    getInventoryByQuery.mockResolvedValue(found());
    show(vi.fn());
    type('zzz');
    expect(await screen.findByText('No items found for “zzz”.')).toBeInTheDocument();
  });
});

describe('staff side menu', () => {
  it.each(['billable', 'helper', 'supervisor'])('%s: lists exactly the screens the account may open', (role) => {
    for (const isWarehouseDisabled of [true, false]) {
      expect([...staffMenuTabs(role, { isWarehouseDisabled })].sort()).toEqual([...staffAllowedTabs(role, { isWarehouseDisabled })].sort());
    }
    expect(staffMenuTabs(role)[0]).toBe('dashboard');
  });

  it('marks the open screen and switches on click', () => {
    const onSelect = vi.fn();
    render(<StaffSideNav tabs={[{ key: 'dashboard', label: 'Dashboard' }, { key: 'sales', label: 'Sales & Returns' }]} activeTab="dashboard" onSelect={onSelect} />);
    expect(screen.getByRole('button', { name: 'Dashboard' })).toHaveAttribute('aria-current', 'page');
    fireEvent.click(screen.getByRole('button', { name: 'Sales & Returns' }));
    expect(onSelect).toHaveBeenCalledWith('sales');
  });
});

describe('Back returns to the same place in a list', () => {
  function List() {
    const [open, setOpen] = useState(false);
    const { listRef, remember } = useListPlace(open);
    if (open) return <button key="d" onClick={() => setOpen(false)}>Back</button>;
    return (
      <div ref={listRef} data-testid="outer">
        <div data-list-scroll data-testid="inner"><button onClick={() => { remember(); setOpen(true); }}>Open</button></div>
      </div>
    );
  }

  it('restores the page and the box inside it', () => {
    render(<List />);
    screen.getByTestId('outer').scrollTop = 120;
    screen.getByTestId('inner').scrollTop = 340;
    fireEvent.click(screen.getByText('Open'));
    fireEvent.click(screen.getByText('Back'));
    expect(screen.getByTestId('outer').scrollTop).toBe(120);
    expect(screen.getByTestId('inner').scrollTop).toBe(340);
  });
});
