import { describe, it, expect } from 'vitest';
import { lineName, lineCode, withHardwareWords, searchesHardware, isScrewLine } from '../services/legacyScrews';
import { billToReceipt } from '../services/billReceipt';

describe('the add-on charge is called Hardware', () => {
  it('renames old and new bill lines, also when free', () => {
    expect(lineName({ barcode: 'SCREWS', name: 'Screws' })).toBe('Hardware');
    expect(lineName({ barcode: 'SCREWS', name: 'Screws (FREE)' })).toBe('Hardware (FREE)');
    expect(lineCode('SCREWS')).toBe('HARDWARE');
    const receipt = billToReceipt({ total_amount: 30 }, [{ barcode: 'SCREWS', name: 'Screws', quantity: 1, price_at_sale: 30 }]);
    expect(receipt.items[0]).toMatchObject({ name: 'Hardware', is_screw: true, lineTotal: 30 });
    expect(isScrewLine(receipt.items[0])).toBe(true);
  });

  it('never renames real items that have Screws in their name', () => {
    expect(lineName({ barcode: '1001', name: 'PJM Screws' })).toBe('PJM Screws');
    expect(lineName({ barcode: '1002', name: 'Screws' })).toBe('Screws');
    expect(lineCode('1001')).toBe('1001');
    const log = { action_type: 'CREATE', barcode: '1001', item_name: '8 x 25 PJM', changes: 'Item: 8 x 25 PJM | Category: PJM Screws' };
    expect(withHardwareWords(log)).toEqual(log);
  });

  it('renames it in the audit log', () => {
    expect(withHardwareWords({ action_type: 'RETURN', barcode: 'SCREWS', item_name: 'Screws', changes: 'Returned 1 SET of Screws from Bill #1' }))
      .toMatchObject({ barcode: 'HARDWARE', item_name: 'Hardware', changes: 'Returned 1 SET of Hardware from Bill #1' });
    expect(withHardwareWords({ action_type: 'CART CLEARED', item_name: 'Sale', changes: '2 items — PJM Screws ×1, Screws ×1' }).changes)
      .toBe('2 items — PJM Screws ×1, Hardware ×1');
  });

  it('is found by searching hardware', () => {
    expect(searchesHardware('Hardware')).toBe(true);
    expect(searchesHardware('har')).toBe(true);
    expect(searchesHardware('hinge')).toBe(false);
  });
});
