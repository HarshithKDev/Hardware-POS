import { useEffect, useRef, useState } from 'react';
import { ArrowDown, Check, RefreshCw, WifiOff } from 'lucide-react';

const TRIGGER = 60; // how far the label comes down before letting go refreshes
const FURTHEST = 84;
const IGNORE = 'nav, [role="dialog"]';

/** True when nothing under the finger can still scroll up, i.e. the swipe started at the top. */
function isAtTop(target, container) {
  for (let el = target; el; el = el.parentElement) {
    if (el.scrollTop > 0) return false;
    if (el === container) return true;
  }
  return false;
}

const RESULTS = {
  done: { text: 'Updated', icon: Check, color: 'var(--color-success)', ms: 1200 },
  offline: { text: 'No internet. Showing saved data.', icon: WifiOff, color: 'var(--color-warning)', ms: 3000 },
  failed: { text: 'Couldn’t refresh. Try again.', icon: WifiOff, color: 'var(--color-error)', ms: 3000 },
};

/**
 * Phones: swipe down from the top of a page to get the latest data. The browser's own swipe is
 * switched off (index.css) because it reloads the whole app; this only fetches data again.
 * Place it just above the scrolling container it belongs to.
 *  containerRef: the element to listen on
 *  onRefresh: async, returns a key of RESULTS
 */
export default function PullToRefresh({ containerRef, enabled, onRefresh }) {
  const [pull, setPull] = useState(0);
  const [status, setStatus] = useState('idle'); // idle | refreshing | done | offline | failed
  const busyRef = useRef(false);
  const onRefreshRef = useRef(onRefresh);
  useEffect(() => { onRefreshRef.current = onRefresh; });

  useEffect(() => {
    const container = containerRef.current;
    if (!enabled || !container) return undefined;
    let start = null; // where the finger went down, while this swipe could still be a refresh
    let distance = 0;

    const stop = () => {
      start = null;
      distance = 0;
      setPull(0);
    };
    const onStart = (e) => {
      if (start) { stop(); return; } // a second finger: pinch zoom
      if (busyRef.current || e.touches.length !== 1) return;
      if (e.target.closest?.(IGNORE) || !isAtTop(e.target, container)) return;
      start = { x: e.touches[0].clientX, y: e.touches[0].clientY };
    };
    const onMove = (e) => {
      if (!start) return;
      const dx = e.touches[0].clientX - start.x;
      const dy = e.touches[0].clientY - start.y;
      if (distance === 0) {
        if (Math.abs(dx) < 8 && Math.abs(dy) < 8) return; // not clear yet: may be a tap
        if (dy <= Math.abs(dx)) { start = null; return; } // sideways, or a normal scroll
      }
      if (e.cancelable) e.preventDefault(); // no rubber-band under the label on iPhones
      distance = Math.max(1, Math.min(FURTHEST, dy * 0.5));
      setPull(distance);
    };
    const onEnd = async () => {
      if (!start) return;
      const refresh = distance >= TRIGGER;
      stop();
      if (!refresh || busyRef.current) return;
      busyRef.current = true;
      setStatus('refreshing');
      const result = await Promise.resolve().then(() => onRefreshRef.current()).catch(() => 'failed');
      const shown = RESULTS[result] ? result : 'done';
      setStatus(shown);
      setTimeout(() => {
        busyRef.current = false;
        setStatus('idle');
      }, RESULTS[shown].ms);
    };

    container.addEventListener('touchstart', onStart, { passive: true });
    container.addEventListener('touchmove', onMove, { passive: false });
    container.addEventListener('touchend', onEnd);
    container.addEventListener('touchcancel', stop);
    return () => {
      container.removeEventListener('touchstart', onStart);
      container.removeEventListener('touchmove', onMove);
      container.removeEventListener('touchend', onEnd);
      container.removeEventListener('touchcancel', stop);
      setPull(0);
    };
  }, [containerRef, enabled]);

  const ready = pull >= TRIGGER;
  const result = RESULTS[status];
  const Icon = result ? result.icon : status === 'refreshing' ? RefreshCw : ArrowDown;
  const text = result ? result.text : status === 'refreshing' ? 'Refreshing…' : ready ? 'Let go to refresh' : 'Swipe down to refresh';
  const shown = pull > 0 || status !== 'idle';

  return (
    <div className="relative h-0 z-30 print:hidden pointer-events-none" role="status">
      {shown && (
        <div
          className="absolute left-1/2 top-0 flex items-center gap-2 h-10 px-4 rounded-full border border-[var(--border-medium)] bg-[var(--bg-tertiary)] shadow-lg text-sm font-semibold whitespace-nowrap text-[var(--text-primary)]"
          style={{
            transform: `translate(-50%, ${status === 'idle' ? pull - 44 : 12}px)`,
            opacity: status === 'idle' ? Math.min(1, pull / 40) : 1,
          }}
        >
          <Icon
            className={`w-4 h-4 shrink-0 ${status === 'refreshing' ? 'animate-spin' : 'transition-transform'}`}
            style={{ color: result ? result.color : 'var(--color-accent)', transform: status === 'idle' && ready ? 'rotate(180deg)' : undefined }}
            aria-hidden="true"
          />
          <span>{text}</span>
        </div>
      )}
    </div>
  );
}
