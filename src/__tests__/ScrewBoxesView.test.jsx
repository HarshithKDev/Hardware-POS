import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import * as AppContext from '../AppContext';

vi.mock('@tanstack/react-query', () => ({ useQueryClient: () => ({ invalidateQueries: vi.fn() }) }));
vi.mock('../services/db', () => ({
  getLocalScrewBoxes: vi.fn(async () => ([
    { barcode: '1400', name: 'Screw Box 8x1', unit: 'BOX', price: 400, batches: [
      { batch_id: 'B1', batch_number: 1, stock_store: 2, stock_warehouse: 0, selling_price: 414, msp: 310 },
      { batch_id: 'B2', batch_number: 2, stock_store: 1, stock_warehouse: 3, selling_price: 450, msp: 330 },
      { batch_id: 'B3', batch_number: 3, stock_store: 0, stock_warehouse: 5, selling_price: 460 },
    ] },
    { barcode: '1401', name: 'Screw Box 10x2', unit: 'BOX', batches: [{ batch_id: 'B9', batch_number: 1, stock_store: 0, stock_warehouse: 6 }] },
  ])),
}));
const openScrewBox = vi.fn(async () => ({}));
vi.mock('../services/screwBox', async (orig) => ({ ...(await orig()), openScrewBox: (...a) => openScrewBox(...a) }));
vi.mock('../supabaseClient', () => ({ supabase: { from: vi.fn() } }));

import ScrewBoxesView from '../ScrewBoxesView';

describe('Staff Screw Boxes screen', () => {
  beforeEach(() => {
    openScrewBox.mockClear();
    vi.spyOn(AppContext, 'useApp').mockReturnValue({
      showAlert: vi.fn(),
      showConfirm: vi.fn(),
      isWarehouseDisabled: false,
      shopSettings: { id: 'S' },
    });
  });

  it('lists screw boxes with store stock across batches', async () => {
    render(<ScrewBoxesView />);
    expect(await screen.findByText('Screw Box 8x1')).toBeInTheDocument();
    expect(screen.getByText('3 boxes in store')).toBeInTheDocument();
    expect(screen.getByText('0 boxes in store')).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: 'Open 1 Box' })[1]).toBeDisabled();
  });

  it('asks which batch to open from and never picks one itself', async () => {
    render(<ScrewBoxesView />);
    await screen.findByText('Screw Box 8x1');
    fireEvent.click(screen.getAllByRole('button', { name: 'Open 1 Box' })[0]);

    const dialog = await screen.findByRole('dialog');
    const radios = within(dialog).getAllByRole('radio');
    expect(radios).toHaveLength(3);
    expect(radios.every(r => r.getAttribute('aria-checked') === 'false')).toBe(true);
    expect(radios[2]).toBeDisabled(); // batch 3 has nothing in the store
    expect(within(dialog).getByText('₹450.00')).toBeInTheDocument();
    expect(within(dialog).getByText('Warehouse 3 boxes')).toBeInTheDocument();

    const confirm = within(dialog).getByRole('button', { name: 'Choose a batch' });
    expect(confirm).toBeDisabled();

    fireEvent.click(radios[1]);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Open 1 Box from 1400-02' }));
    await waitFor(() => expect(openScrewBox).toHaveBeenCalledWith(expect.objectContaining({
      item: expect.objectContaining({ barcode: '1400' }),
      batch: expect.objectContaining({ batch_id: 'B2' }),
    })));
  });

  it('filters by search', async () => {
    render(<ScrewBoxesView />);
    await screen.findByText('Screw Box 8x1');
    fireEvent.change(screen.getByLabelText('Search screw boxes'), { target: { value: '10x2' } });
    expect(screen.queryByText('Screw Box 8x1')).toBeNull();
    expect(screen.getByText('Screw Box 10x2')).toBeInTheDocument();
  });
});
