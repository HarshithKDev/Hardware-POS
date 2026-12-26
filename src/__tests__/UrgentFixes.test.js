import { describe, it, expect, vi, beforeEach } from 'vitest';
import { createFakeSupabase } from './helpers/fakeSupabase';

const h = vi.hoisted(() => ({ client: null, deleteOrphanedInventory: vi.fn() }));
vi.mock('../supabaseClient', () => ({
  supabase: { from: (...a) => h.client.from(...a), rpc: (...a) => h.client.rpc(...a) },
}));
vi.mock('../services/db', async (orig) => ({ ...(await orig()), deleteOrphanedInventory: h.deleteOrphanedInventory }));

import { reconcileDeletedItems } from '../services/sync';
import { processSaleAtomic, saleArgsFromPayload } from '../services/posRpc';
import { maxFinalAmount } from '../utils';

beforeEach(() => {
  h.deleteOrphanedInventory.mockReset();
  localStorage.clear();
  localStorage.setItem('shop_id', 'shop1');
});

describe('Cleanup after a product is deleted', () => {
  const products = Array.from({ length: 1500 }, (_, i) => ({ shop_id: 'shop1', barcode: String(1001 + i), is_active: true }));

  it('keeps every product of a shop with more than 1,000', async () => {
    h.client = createFakeSupabase({ product_master: products });
    expect(await reconcileDeletedItems('owner')).toBe(true);
    expect(h.deleteOrphanedInventory.mock.calls[0][0].size).toBe(1500);
  });

  it('deletes nothing when part of the list could not be read', async () => {
    const fake = createFakeSupabase({ product_master: products });
    let page = 0;
    h.client = {
      from: (t) => {
        const b = fake.from(t);
        page += 1;
        if (page === 2) b.then = (res) => Promise.resolve({ data: null, error: { message: 'TypeError: Failed to fetch' } }).then(res);
        return b;
      },
    };
    expect(await reconcileDeletedItems('owner')).toBe(false);
    expect(h.deleteOrphanedInventory).not.toHaveBeenCalled();
  });
});

describe('Time of an offline sale', () => {
  const soldAt = '2026-12-25T15:30:00.000Z';
  const payload = { p_action: 'SALE', p_location: 'Store', p_cashier_name: 'A', p_items: [], client_ref: 'r1' };

  it('is sent for a sale kept on the device, and left out for a live sale', async () => {
    const rpc = vi.fn().mockResolvedValue({ data: { bill_id: 'b' }, error: null });
    h.client = { rpc };
    await processSaleAtomic(saleArgsFromPayload({ ...payload, queued_at: soldAt }));
    await processSaleAtomic(saleArgsFromPayload(payload));
    expect(rpc.mock.calls[0][1].p_sold_at).toBe(soldAt);
    expect(rpc.mock.calls[1][1]).not.toHaveProperty('p_sold_at');
  });

  it('still saves the sale, free screws included, when the database is not updated yet', async () => {
    const seen = [];
    h.client = { rpc: async (_n, p) => {
      seen.push({ ...p });
      return 'p_sold_at' in p
        ? { data: null, error: { code: 'PGRST202', message: 'Could not find the function public.pos_process_sale' } }
        : { data: { bill_id: 'b' }, error: null };
    } };
    const res = await processSaleAtomic(saleArgsFromPayload({ ...payload, queued_at: soldAt, screw_item: { is_free: true, screw_value: 30 } }));
    expect(res.data.bill_id).toBe('b');
    expect(seen).toHaveLength(2);
    expect(seen[1]).toMatchObject({ p_screw_free_amount: 30, p_client_ref: 'r1' });
  });
});

describe('Highest final amount', () => {
  it('is the system total rounded up to the next 10 rupees', () => {
    expect(maxFinalAmount(498.5)).toBe(500);
    expect(maxFinalAmount(500)).toBe(500);
    expect(maxFinalAmount(500.01)).toBe(510);
    expect(maxFinalAmount(0)).toBe(0);
  });
});
