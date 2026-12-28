import { useRef } from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';

const syncNow = vi.fn(async () => {});
vi.mock('../services/sync', () => ({ syncNow: () => syncNow() }));

import PullToRefresh from '../components/PullToRefresh';
import { canSwipeRefresh, refreshNow } from '../services/refreshNow';

const at = (path) => { const [pathname, search = ''] = path.split('?'); return canSwipeRefresh({ pathname, search }); };

describe('where swiping refreshes', () => {
  it('works on the pages that show figures and lists', () => {
    ['/owner/dashboard', '/owner/sales', '/owner/warehouse', '/owner/warehouse?wsub=recycle', '/owner/audit', '/terminal/dashboard', '/terminal/sales', '/terminal/expenses']
      .forEach(p => expect(at(p), p).toBe(true));
  });
  it('is off where something is being entered or scanned', () => {
    ['/owner/checkout', '/owner/register', '/owner/settings', '/owner/warehouse?wsub=receive', '/owner/warehouse?wsub=transfer', '/terminal/checkout', '/terminal/receive', '/terminal/transfer', '/terminal/scanner', '/terminal/lookup', '/']
      .forEach(p => expect(at(p), p).toBe(false));
  });
});

describe('the swipe', () => {
  function Page({ onRefresh, enabled = true }) {
    const ref = useRef(null);
    return (
      <>
        <PullToRefresh containerRef={ref} enabled={enabled} onRefresh={onRefresh} />
        <main ref={ref}><div data-testid="list"><p>Row</p><input aria-label="Search" /></div></main>
      </>
    );
  }
  const swipe = async (el, dy, dx = 0) => {
    fireEvent.touchStart(el, { touches: [{ clientX: 100, clientY: 100 }] });
    fireEvent.touchMove(el, { touches: [{ clientX: 100 + dx, clientY: 100 + dy }] });
    await act(async () => { fireEvent.touchEnd(el, { touches: [] }); });
  };
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('refreshes after a long enough swipe from the top, then says so and clears', async () => {
    const onRefresh = vi.fn(async () => 'done');
    render(<Page onRefresh={onRefresh} />);
    await swipe(screen.getByText('Row'), 160);
    expect(onRefresh).toHaveBeenCalledTimes(1);
    expect(screen.getByText('Updated')).toBeInTheDocument();
    act(() => { vi.advanceTimersByTime(1300); });
    expect(screen.queryByText('Updated')).not.toBeInTheDocument();
  });

  it('says when there is no internet', async () => {
    render(<Page onRefresh={async () => 'offline'} />);
    await swipe(screen.getByText('Row'), 160);
    expect(screen.getByText('No internet. Showing saved data.')).toBeInTheDocument();
  });

  it('ignores short, sideways and upward swipes', async () => {
    const onRefresh = vi.fn(async () => 'done');
    render(<Page onRefresh={onRefresh} />);
    const row = screen.getByText('Row');
    await swipe(row, 60);
    await swipe(row, 120, 200);
    await swipe(row, -200);
    expect(onRefresh).not.toHaveBeenCalled();
  });

  it('only scrolls the list when it is not at the top', async () => {
    const onRefresh = vi.fn(async () => 'done');
    render(<Page onRefresh={onRefresh} />);
    screen.getByTestId('list').scrollTop = 50;
    await swipe(screen.getByText('Row'), 200);
    expect(onRefresh).not.toHaveBeenCalled();
  });

  it('works after a search, also when the swipe starts on the search box, and keeps the text', async () => {
    const onRefresh = vi.fn(async () => 'done');
    render(<Page onRefresh={onRefresh} />);
    const box = screen.getByLabelText('Search');
    box.focus();
    fireEvent.change(box, { target: { value: 'hinge' } });
    await swipe(box, 200);
    expect(onRefresh).toHaveBeenCalledTimes(1);
    expect(box.value).toBe('hinge');
  });

  it('does nothing where it is switched off', async () => {
    const onRefresh = vi.fn(async () => 'done');
    render(<Page onRefresh={onRefresh} enabled={false} />);
    await swipe(screen.getByText('Row'), 200);
    expect(onRefresh).not.toHaveBeenCalled();
  });
});

describe('refreshNow', () => {
  afterEach(() => vi.restoreAllMocks());
  const online = (value) => vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(value);

  it('gets stock and the figures on screen again', async () => {
    online(true);
    const invalidateQueries = vi.fn(async () => {});
    expect(await refreshNow({ invalidateQueries })).toBe('done');
    expect(syncNow).toHaveBeenCalled();
    expect(invalidateQueries).toHaveBeenCalled();
  });
  it('reports a failure, and asks for nothing when offline', async () => {
    online(true);
    expect(await refreshNow({ invalidateQueries: async () => { throw new Error('x'); } })).toBe('failed');
    vi.restoreAllMocks();
    online(false);
    const invalidateQueries = vi.fn();
    expect(await refreshNow({ invalidateQueries })).toBe('offline');
    expect(invalidateQueries).not.toHaveBeenCalled();
  });
});
