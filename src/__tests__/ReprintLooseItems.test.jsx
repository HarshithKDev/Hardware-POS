import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

vi.mock('../supabaseClient', () => ({ supabase: {} }));
vi.mock('../AppContext', () => ({ useApp: () => ({ userRole: 'owner', shopSettings: { shop_name: 'Shop' } }) }));
vi.mock('../services/db', () => ({
  getInventoryItemByBarcode: vi.fn(async (barcode) => {
    if (barcode === 'gone') throw new Error('not found');
    return { barcode, is_loose_item: barcode === 'nails' };
  }),
}));

import BillDetailsView from '../BillDetailsView';
import ReceiptTemplate from '../ReceiptTemplate';
import { buildEscPosReceipt } from '../services/escpos';
import { findLooseBarcodes } from '../services/billReceipt';

const line = (barcode, name, unit, quantity, price) => ({ id: barcode, barcode, name, unit, quantity, billable_quantity: quantity, price_at_sale: price, system_price: price });

describe('printing an old bill with loose items', () => {
  it('shows loose items in grams exactly like the first receipt, and other kg items in kg', async () => {
    const bill = { id: 'b1', bill_no: 7, total_amount: 170, payment_method: 'CASH', status: 'completed', created_at: '2026-12-20T10:00:00Z' };
    render(
      <QueryClientProvider client={new QueryClient()}>
        <BillDetailsView bill={bill} onBack={() => {}} cachedItems={[line('nails', 'Nails', 'KG', 0.25, 80), line('cement', 'Cement', 'KG', 2, 75)]} />
      </QueryClientProvider>
    );
    const print = screen.getByRole('button', { name: 'Print' });
    await waitFor(() => expect(print.disabled).toBe(false));
    fireEvent.click(print);
    const again = document.querySelector('#printable-receipt tbody').textContent;
    expect(again).toContain('250 g');
    expect(again).toContain('0.08/g');
    expect(again).toContain('2 kg');

    const first = render(<ReceiptTemplate isPreview lastReceipt={{
      type: 'checkout', id: '7', total: 170, date: bill.created_at, paymentMethod: 'CASH',
      items: [
        { barcode: 'nails', name: 'Nails', unit: 'KG', is_loose_item: true, grams: 250, quantity: 0.25, mrp: 80, finalRate: 80, lineTotal: 20 },
        { barcode: 'cement', name: 'Cement', unit: 'KG', quantity: 2, mrp: 75, finalRate: 75, lineTotal: 150 },
      ],
    }} />);
    expect(again).toBe(first.container.querySelector('tbody').textContent);
  });

  it.each([32, 48])('direct thermal printing (%i characters) uses grams too, within the paper width', (charsPerLine) => {
    const text = new TextDecoder().decode(new Uint8Array(buildEscPosReceipt({
      id: '7', total: 1170, date: '2026-12-20T10:00:00Z', paymentMethod: 'CASH',
      items: [
        { barcode: 'nails', name: 'Nails', unit: 'KG', is_loose_item: true, grams: 12500, quantity: 12.5, finalRate: 85, lineTotal: 1062.5 },
        { barcode: 'cement', name: 'Cement', unit: 'KG', quantity: 2, finalRate: 75, lineTotal: 150 },
      ],
    }, {}, { charsPerLine })));
    const lines = text.split('\n');
    const loose = lines.find(l => /12500 ?g/.test(l));
    expect(loose).toContain('0.085/g');
    expect(loose).toContain('1,062.50');
    expect(loose.length).toBeLessThanOrEqual(charsPerLine);
    expect(text).toMatch(/2 ?KG/);
  });

  it('an item that can no longer be found does not stop the print', async () => {
    expect(await findLooseBarcodes(['nails', 'gone'])).toEqual(['nails']);
  });
});
