import { describe, it, expect } from 'vitest';
import { billIdFilter } from '../utils';

describe('billIdFilter (sales search by bill id)', () => {
  it('never filters bill ids for names or phone numbers', () => {
    expect(billIdFilter('laxmi')).toBeNull();
    expect(billIdFilter('Ravi Kumar')).toBeNull();
  });

  it('matches a full bill id exactly', () => {
    expect(billIdFilter('7F3A2B1C-1234-4abc-8def-0123456789AB'))
      .toBe('id.eq.7f3a2b1c-1234-4abc-8def-0123456789ab');
  });

  it('matches the start of a bill id with a UUID range, never ilike', () => {
    expect(billIdFilter('#7f3a2b1c')).toBe(
      'and(id.gte.7f3a2b1c-0000-0000-0000-000000000000,id.lte.7f3a2b1c-ffff-ffff-ffff-ffffffffffff)'
    );
    expect(billIdFilter('7f3a')).toBe(
      'and(id.gte.7f3a0000-0000-0000-0000-000000000000,id.lte.7f3affff-ffff-ffff-ffff-ffffffffffff)'
    );
  });
});
