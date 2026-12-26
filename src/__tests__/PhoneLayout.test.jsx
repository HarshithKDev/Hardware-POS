import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';

vi.mock('../AppContext', () => ({ useApp: () => ({ isWarehouseDisabled: false }) }));

import InventoryRow from '../InventoryRow';
import { inPairs } from '../hooks/useMediaQuery';

const item = { barcode: '1001', name: 'Door Hinge 4 inch SS', category: 'Door Fittings', unit: 'pcs', batches: [{ batch_id: 'a', batch_number: 1, stock_store: 4, stock_warehouse: 6 }, { batch_id: 'b', batch_number: 2, stock_store: 1, stock_warehouse: 0 }] };
const draw = (props) => {
  const handlers = { onOpenBatchDetails: vi.fn(), onSelect: vi.fn(), onRestore: vi.fn(), onLongPress: vi.fn() };
  render(<table><tbody><tr><InventoryRow item={item} viewType="warehouse" {...handlers} {...props} /></tr></tbody></table>);
  return handlers;
};
// The phone card is the cell that holds the item name as a button
const card = () => screen.getByRole('button', { name: item.name }).closest('td');

describe('Inventory card on phones', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => { cleanup(); vi.useRealTimers(); });

  it('opens the item once when the card or its name is tapped', () => {
    const h = draw();
    fireEvent.click(card());
    fireEvent.click(screen.getByRole('button', { name: item.name }));
    expect(h.onOpenBatchDetails).toHaveBeenCalledTimes(2);
    expect(h.onOpenBatchDetails).toHaveBeenCalledWith(item);
  });

  it('starts selecting on a long press, without also opening the item', () => {
    const h = draw();
    fireEvent.touchStart(card(), { touches: [{ clientX: 5, clientY: 5 }] });
    vi.advanceTimersByTime(500);
    fireEvent.touchEnd(card());
    fireEvent.click(card());
    expect(h.onLongPress).toHaveBeenCalledWith('1001');
    expect(h.onOpenBatchDetails).not.toHaveBeenCalled();
  });

  it('ticks the item instead of opening it while selecting (side-by-side cards)', () => {
    const h = draw({ isSelectionMode: true, asCard: true });
    fireEvent.click(card());
    expect(h.onSelect).toHaveBeenCalledTimes(1);
    expect(h.onOpenBatchDetails).not.toHaveBeenCalled();
  });

  it('Restore in the Recycle Bin does not open the item', () => {
    const h = draw({ viewType: 'recycle' });
    fireEvent.click(screen.getByRole('button', { name: `Restore ${item.name}` }));
    expect(h.onRestore).toHaveBeenCalledWith('1001');
    expect(h.onOpenBatchDetails).not.toHaveBeenCalled();
  });
});

describe('two cards per row', () => {
  it('keeps every item, in order', () => {
    expect(inPairs([1, 2, 3, 4, 5])).toEqual([[1, 2], [3, 4], [5]]);
    expect(inPairs([])).toEqual([]);
  });
});
