import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import '@testing-library/jest-dom';
import { useState } from 'react';
import {
  mergeHeldCarts, pendingHeldCartChanges, heldCartFingerprint,
} from '../services/heldCartsSync';
import { SortControl, useSort } from '../components/ui/sort';

// ---------------------------------------------------------------------------
// Held carts: three-way merge between this device and the shared copy
// ---------------------------------------------------------------------------
describe('held carts shared between devices (merge)', () => {
  const cartA = { id: 'held_a', name: 'Hold 10:00', items: [{ id: 'i1', name: 'Nail', quantity: 1 }] };
  const rowA = { id: 'held_a', name: 'Hold 10:00', items: cartA.items, held_by: 'owner', created_at: '2026-11-28T10:00:00Z' };
  const rowB = { id: 'held_b', name: 'Hold 10:05', items: [{ id: 'i2', name: 'Screw', quantity: 3 }], held_by: 'Ravi', created_at: '2026-11-28T10:05:00Z' };

  it('shows a cart held on another device', () => {
    const { next, snapshot, changed } = mergeHeldCarts([], [rowB], {});
    expect(changed).toBe(true);
    expect(next.map(c => c.id)).toEqual(['held_b']);
    expect(next[0].heldBy).toBe('Ravi');
    expect(snapshot.held_b).toBe(heldCartFingerprint(next[0]));
  });

  it('keeps a cart held here that was not sent yet, and lists it to send', () => {
    const { next } = mergeHeldCarts([cartA], [], {});
    expect(next).toEqual([cartA]);
    expect(pendingHeldCartChanges(next, {}).upserts.map(c => c.id)).toEqual(['held_a']);
  });

  it('drops a cart that was billed or cancelled on another device', () => {
    const snap = { held_a: heldCartFingerprint(cartA) };
    const { next, removedIds } = mergeHeldCarts([cartA], [], snap);
    expect(next).toEqual([]);
    expect(removedIds).toEqual(['held_a']);
  });

  it('does not bring back a cart finished here; it is deleted from the shared copy instead', () => {
    const snap = { held_a: heldCartFingerprint(cartA) };
    const { next, snapshot } = mergeHeldCarts([], [rowA], snap);
    expect(next).toEqual([]);
    expect(pendingHeldCartChanges(next, snapshot).deletes).toEqual(['held_a']);
  });

  it('takes the newer contents from another device when not edited here', () => {
    const snap = { held_a: heldCartFingerprint(cartA) };
    const edited = { ...rowA, items: [{ id: 'i1', name: 'Nail', quantity: 5 }] };
    const { next, updatedIds } = mergeHeldCarts([cartA], [edited], snap);
    expect(updatedIds).toEqual(['held_a']);
    expect(next[0].items[0].quantity).toBe(5);
    expect(pendingHeldCartChanges(next, mergeHeldCarts([cartA], [edited], snap).snapshot).upserts).toEqual([]);
  });

  it('keeps edits made here that were not sent yet', () => {
    const snap = { held_a: heldCartFingerprint(cartA) };
    const editedHere = { ...cartA, items: [{ id: 'i1', name: 'Nail', quantity: 9 }] };
    const { next, snapshot } = mergeHeldCarts([editedHere], [rowA], snap);
    expect(next[0].items[0].quantity).toBe(9);
    expect(pendingHeldCartChanges(next, snapshot).upserts.map(c => c.id)).toEqual(['held_a']);
  });

  it('reports no change when both sides already agree', () => {
    const snap = { held_a: heldCartFingerprint(cartA) };
    const local = [{ ...cartA, heldBy: 'owner' }];
    const { next, changed } = mergeHeldCarts(local, [rowA], snap);
    expect(changed).toBe(false);
    expect(next).toBe(local);
  });
});

// ---------------------------------------------------------------------------
// CartProvider: a held cart never also shows up as the local cart
// ---------------------------------------------------------------------------
vi.mock('../AppContext', () => ({
  useApp: () => ({ showToast: vi.fn(), shopSettings: { id: 'shop-1' }, cashierName: 'owner', userRole: 'owner' }),
}));
vi.mock('../supabaseClient', () => ({
  supabase: {
    from: () => {
      const b = {
        select: () => b, eq: () => b, order: () => b, upsert: () => b, delete: () => b,
        then: (resolve) => Promise.resolve({ data: [], error: { code: '42P01', message: 'relation "held_carts" does not exist' } }).then(resolve),
      };
      return b;
    },
    channel: () => ({ on() { return this; }, subscribe() { return this; } }),
    removeChannel: () => {},
  },
}));

const { CartProvider, useCart } = await import('../contexts/CartContext');

function CartProbe() {
  const { cart, heldCarts, activeCartTab, switchCartTab } = useCart();
  return (
    <div>
      <span data-testid="tab">{activeCartTab}</span>
      <span data-testid="cart">{cart.map(i => i.id).join(',')}</span>
      <span data-testid="held">{heldCarts.map(h => h.id).join(',')}</span>
      <button onClick={() => switchCartTab('held_x')}>open held</button>
    </div>
  );
}

describe('local cart vs held carts (same device, owner then staff)', () => {
  beforeEach(() => {
    localStorage.clear();
    vi.useRealTimers();
  });

  it('drops lines of a held cart from a saved local cart (old duplicate)', () => {
    const heldItems = [{ id: 'line1', name: 'Pipe', quantity: 1 }];
    localStorage.setItem('pos_held_carts_shop-1_checkout', JSON.stringify([{ id: 'held_x', name: 'Hold', items: heldItems }]));
    localStorage.setItem('pos_cart_shop-1_checkout', JSON.stringify([...heldItems, { id: 'line2', name: 'Tap', quantity: 1 }]));
    localStorage.setItem('pos_cart_sessions_shop-1_checkout', JSON.stringify({ local: heldItems, held_x: heldItems }));

    render(<CartProvider activeTab="checkout"><CartProbe /></CartProvider>);
    expect(screen.getByTestId('tab')).toHaveTextContent('local');
    expect(screen.getByTestId('cart')).toHaveTextContent('line2');
    expect(screen.getByTestId('cart')).not.toHaveTextContent('line1');
    expect(screen.getByTestId('held')).toHaveTextContent('held_x');
  });

  it('keeps saving the local cart (not the open held cart) while a held cart is on screen', async () => {
    vi.useFakeTimers();
    localStorage.setItem('pos_held_carts_shop-1_checkout', JSON.stringify([{ id: 'held_x', name: 'Hold', items: [{ id: 'h1', name: 'Pipe', quantity: 1 }] }]));
    localStorage.setItem('pos_cart_shop-1_checkout', JSON.stringify([{ id: 'l1', name: 'Tap', quantity: 1 }]));
    localStorage.setItem('pos_cart_sessions_shop-1_checkout', JSON.stringify({ local: [{ id: 'l1', name: 'Tap', quantity: 1 }] }));

    render(<CartProvider activeTab="checkout"><CartProbe /></CartProvider>);
    fireEvent.click(screen.getByText('open held'));
    expect(screen.getByTestId('cart')).toHaveTextContent('h1');
    await act(async () => { vi.advanceTimersByTime(1000); });
    const saved = JSON.parse(localStorage.getItem('pos_cart_shop-1_checkout'));
    expect(saved.map(i => i.id)).toEqual(['l1']);
    vi.useRealTimers();
  });
});

// ---------------------------------------------------------------------------
// Phone checkout: price and total can be edited like on the laptop
// ---------------------------------------------------------------------------
describe('phone checkout price editing', () => {
  it('shows price and total boxes that call the same handlers as the laptop table', async () => {
    const { default: CartMobileView } = await import('../components/cart/CartMobileView');
    const items = [{ id: 'c1', barcode: '100', name: 'Hammer', price: 250, msp_price: 200, quantity: 2, unit: 'PCS' }];
    localStorage.setItem('pos_cart_shop-1_checkout', JSON.stringify(items));
    localStorage.setItem('pos_cart_sessions_shop-1_checkout', JSON.stringify({ local: items }));
    const onCustomPriceChange = vi.fn();
    const onCustomTotalChange = vi.fn();
    const onCustomPriceBlur = vi.fn();
    render(
      <CartProvider activeTab="checkout">
        <CartMobileView
          activeTab="checkout"
          onUpdateQuantity={vi.fn()}
          onRemoveItem={vi.fn()}
          onCustomPriceChange={onCustomPriceChange}
          onCustomTotalChange={onCustomTotalChange}
          onCustomPriceBlur={onCustomPriceBlur}
        />
      </CartProvider>
    );
    const price = screen.getByLabelText('Hammer price');
    expect(price).toHaveValue(250);
    fireEvent.change(price, { target: { value: '230' } });
    expect(onCustomPriceChange).toHaveBeenCalledWith('c1', '230');
    fireEvent.blur(price);
    expect(onCustomPriceBlur).toHaveBeenCalledWith('c1');

    const total = screen.getByLabelText('Hammer total');
    expect(total).toHaveValue(500);
    fireEvent.change(total, { target: { value: '450' } });
    expect(onCustomTotalChange).toHaveBeenCalledWith('c1', '450', 2);
  });
});

// ---------------------------------------------------------------------------
// Sort control (phones): pick a column, then flip ascending / descending
// ---------------------------------------------------------------------------
describe('SortControl', () => {
  function SortedList() {
    const rows = [{ n: 'b', v: 2 }, { n: 'a', v: 3 }, { n: 'c', v: 1 }];
    const [acc] = useState({ name: { get: r => r.n, textual: true }, value: r => r.v });
    const { sorted, sort, setSort } = useSort(rows, acc);
    return (
      <div>
        <SortControl options={[{ key: 'name', label: 'Name', textual: true }, { key: 'value', label: 'Value' }]} sort={sort} onChange={setSort} defaultLabel="Default" />
        <span data-testid="order">{sorted.map(r => r.n).join('')}</span>
      </div>
    );
  }

  it('sorts by the chosen column and reverses the order', () => {
    render(<SortedList />);
    expect(screen.getByTestId('order')).toHaveTextContent('bac');
    fireEvent.change(screen.getByLabelText('Sort by'), { target: { value: 'name' } });
    expect(screen.getByTestId('order')).toHaveTextContent('abc');
    fireEvent.click(screen.getByRole('button', { name: /Ascending/ }));
    expect(screen.getByTestId('order')).toHaveTextContent('cba');
    fireEvent.change(screen.getByLabelText('Sort by'), { target: { value: 'value' } });
    expect(screen.getByTestId('order')).toHaveTextContent('abc'); // highest value first
    fireEvent.click(screen.getByRole('button', { name: /Descending/ }));
    expect(screen.getByTestId('order')).toHaveTextContent('cba');
  });
});

// ---------------------------------------------------------------------------
// Billable staff dashboard: low stock list has category / sub-category / sort
// ---------------------------------------------------------------------------
describe('staff dashboard low stock filters', () => {
  it('filters the low stock list by category and sub-category', async () => {
    vi.resetModules();
    const lowItems = [
      { id: '1', barcode: '11', name: 'PVC Elbow', category: 'Plumbing', sub_category: 'Fittings', stock_store: 2, stock_warehouse: 100 },
      { id: '2', barcode: '12', name: 'PVC Pipe', category: 'Plumbing', sub_category: 'Pipes', stock_store: 1, stock_warehouse: 100 },
      { id: '3', barcode: '13', name: 'LED Bulb', category: 'Electrical', sub_category: 'Lights', stock_store: 3, stock_warehouse: 100 },
    ];
    vi.doMock('../supabaseClient', () => ({
      supabase: {
        from: () => {
          let head = false;
          const b = {
            select: (_c, opts) => { if (opts?.head) head = true; return b; },
            eq: () => b, lt: () => b, order: () => b, ilike: () => b, or: () => b, in: () => b,
            range: () => Promise.resolve({ data: lowItems, count: lowItems.length, error: null }),
            then: (resolve) => Promise.resolve(head ? { count: lowItems.length, error: null } : { data: lowItems, error: null }).then(resolve),
          };
          return b;
        },
        channel: () => ({ on() { return this; }, subscribe() { return this; } }),
        removeChannel: () => {},
      },
    }));
    vi.doMock('../AppContext', () => ({
      useApp: () => ({ isWarehouseDisabled: true, showToast: vi.fn(), shopSettings: { id: 'shop-1' }, userRole: 'Ravi' }),
    }));
    const { default: WorkerDashboardView } = await import('../WorkerDashboardView');
    const { QueryClient, QueryClientProvider } = await import('@tanstack/react-query');
    const { MemoryRouter } = await import('react-router-dom');
    localStorage.setItem('shop_id', 'shop-1');
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <MemoryRouter>
          <WorkerDashboardView isBillable={true} />
        </MemoryRouter>
      </QueryClientProvider>
    );
    fireEvent.click(await screen.findByText('Low Stock Alerts'));
    const catSelect = await screen.findByLabelText('Filter low stock by category');
    // lowest stock first by default
    await waitFor(() => expect(screen.getByRole('dialog')).toHaveTextContent(/PVC Pipe[\s\S]*PVC Elbow[\s\S]*LED Bulb/));
    fireEvent.change(catSelect, { target: { value: 'Plumbing' } });
    expect(screen.getByRole('dialog')).not.toHaveTextContent('LED Bulb');
    fireEvent.change(screen.getByLabelText('Filter low stock by sub-category'), { target: { value: 'Fittings' } });
    expect(screen.getByRole('dialog')).toHaveTextContent('PVC Elbow');
    expect(screen.getByRole('dialog')).not.toHaveTextContent('PVC Pipe');
    expect(screen.getByRole('dialog')).toHaveTextContent('1 item');
  });
});

// ---------------------------------------------------------------------------
// Worker cart tabs have no ✕: an emptied worker cart can still be discarded
// ---------------------------------------------------------------------------
describe('empty worker cart', () => {
  it('offers to discard the worker cart once all its items are removed', async () => {
    localStorage.clear();
    const { default: CartTable } = await import('../components/cart/CartTable');
    const { CartProvider: FreshCartProvider, useCart: useFreshCart } = await import('../contexts/CartContext');
    const onDiscardWorkerCart = vi.fn();
    function OpenWorkerCart() {
      const { switchCartTab, activeCartTab } = useFreshCart();
      return activeCartTab === 'local'
        ? <button onClick={() => switchCartTab('pc-1', [])}>open worker cart</button>
        : <CartTable activeTab="checkout" onUpdateQuantity={vi.fn()} onRemoveItem={vi.fn()} onDiscardWorkerCart={onDiscardWorkerCart} />;
    }
    render(<FreshCartProvider activeTab="checkout"><OpenWorkerCart /></FreshCartProvider>);
    fireEvent.click(screen.getByText('open worker cart'));
    expect(screen.getByText('This Worker Cart is Empty')).toBeInTheDocument();
    fireEvent.click(screen.getByText('Discard Worker Cart'));
    expect(onDiscardWorkerCart).toHaveBeenCalled();
  });
});
