import { describe, it, expect, vi } from 'vitest';
import { renderHook } from '@testing-library/react';
import { useDayStepper } from '../hooks/useDayStepper';

const dates = ['2026-12-27', '2026-12-25', '2026-12-21'];
const stepper = (over) => {
  const goTo = vi.fn();
  const { result } = renderHook(() => useDayStepper({ currentDay: '2026-12-25', dates, hasMore: false, loadMore: vi.fn(), goTo, ...over }));
  return { ...result.current, goTo };
};

describe('stepping between days', () => {
  it('goes back to the older day and forward to the newer one', async () => {
    const s = stepper();
    await s.goOlder();
    expect(s.goTo).toHaveBeenLastCalledWith(2);
    await s.goNewer();
    expect(s.goTo).toHaveBeenLastCalledWith(0);
  });
  it('stops at both ends', () => {
    expect(stepper({ currentDay: '2026-12-27' })).toMatchObject({ hasNewer: false, hasOlder: true });
    expect(stepper({ currentDay: '2026-12-21' })).toMatchObject({ hasNewer: true, hasOlder: false });
    expect(stepper({ dates: [] })).toMatchObject({ hasNewer: false, hasOlder: false });
  });
  it('steps to the nearest days from a picked date with no activity', async () => {
    const s = stepper({ currentDay: '2026-12-23' });
    await s.goOlder();
    expect(s.goTo).toHaveBeenLastCalledWith(2);
    await s.goNewer();
    expect(s.goTo).toHaveBeenLastCalledWith(1);
  });
  it('loads older days when it needs them', async () => {
    const older = ['2026-12-10', '2026-12-01'];
    const loadMore = vi.fn(async () => ({ data: { pages: [{ days: dates }, { days: older }] }, hasNextPage: false }));
    const s = stepper({ currentDay: '2026-12-05', hasMore: true, loadMore });
    await s.goNewer();
    expect(s.goTo).toHaveBeenLastCalledWith(3);
    await s.goOlder();
    expect(s.goTo).toHaveBeenLastCalledWith(4);
  });
  it('gives up when loading older days fails', async () => {
    const s = stepper({ currentDay: '2026-12-21', hasMore: true, loadMore: vi.fn(async () => ({ data: { pages: [{ days: dates }] }, hasNextPage: true, isError: true })) });
    await s.goOlder();
    expect(s.goTo).not.toHaveBeenCalled();
  });
});
