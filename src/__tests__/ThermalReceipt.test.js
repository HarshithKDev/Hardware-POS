import { describe, it, expect } from 'vitest';
import { buildEscPosReceipt } from '../services/escpos';

const print = (shop_address) => new TextDecoder().decode(buildEscPosReceipt({ id: '1', total: 10, items: [] }, { shop_name: 'Shop', shop_address }));

describe('shop address on thermal receipts', () => {
  it('is printed when "Show on Bill" is on', () => {
    expect(print('12 Market Road')).toContain('12 Market Road');
  });
  it('is left out when "Show on Bill" is off, or when there is none', () => {
    const hidden = print('HIDDEN::12 Market Road');
    expect(hidden).not.toContain('Market Road');
    expect(hidden).not.toContain('HIDDEN');
    expect(hidden).toBe(print(null));
  });
});

describe('the end of a thermal receipt', () => {
  it('says only what the shop wrote in Bill Footer Message', () => {
    const text = new TextDecoder().decode(buildEscPosReceipt({ id: '1', total: 10, items: [] }, { bill_footer: 'Visit again' }));
    expect(text).toContain('VISIT AGAIN');
    expect(text).not.toMatch(/exchange|7 days/i);
  });
});
