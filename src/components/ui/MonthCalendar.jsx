import { useEffect, useRef, useState } from 'react';
import { ChevronDown, ChevronLeft, ChevronRight } from 'lucide-react';

const isoOf = (date) => date.toLocaleDateString('en-CA');
const dateOf = (iso) => { const [y, m, d] = iso.split('-').map(Number); return new Date(y, m - 1, d); };
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const DAY_KEYS = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 };

/** Same day in another month; the 31st becomes the last day of a shorter month. */
function shiftMonth(iso, step) {
  const d = dateOf(iso);
  const last = new Date(d.getFullYear(), d.getMonth() + step + 1, 0).getDate();
  return isoOf(new Date(d.getFullYear(), d.getMonth() + step, Math.min(d.getDate(), last)));
}

/**
 * The app's calendar: one month of days, "YYYY-MM-DD" in and out. Tap the month's name to jump to
 * another month or year. Arrow keys move by day, Page Up / Page Down by month.
 * start and end mark the chosen day (the same date twice) or the chosen range.
 */
export default function MonthCalendar({ start, end = start, min, max, onPick }) {
  const todayIso = isoOf(new Date());
  const from = start && end && end < start ? end : start;
  const to = start && end && end < start ? start : end;
  const [cursor, setCursor] = useState(() => to || (max && max < todayIso ? max : todayIso)); // the day the keyboard is on
  const [view, setView] = useState(() => { const d = dateOf(cursor); return { year: d.getFullYear(), month: d.getMonth() }; });
  const [choosingMonth, setChoosingMonth] = useState(false);
  const gridRef = useRef(null);
  const keyMoved = useRef(false);
  const { year, month } = view;

  useEffect(() => {
    if (!keyMoved.current) return;
    keyMoved.current = false;
    gridRef.current?.querySelector(`[data-day="${cursor}"]`)?.focus();
  }, [cursor]);

  const blocked = (iso) => Boolean((max && iso > max) || (min && iso < min));
  const monthBlocked = (y, m) => Boolean((max && isoOf(new Date(y, m, 1)) > max) || (min && isoOf(new Date(y, m + 1, 0)) < min));
  const canStep = (step) => (choosingMonth
    ? !monthBlocked(year + step, step > 0 ? 0 : 11)
    : !monthBlocked(year, month + step));
  const step = (by) => {
    const d = choosingMonth ? new Date(year + by, month, 1) : new Date(year, month + by, 1);
    setView({ year: d.getFullYear(), month: d.getMonth() });
  };

  const onKeyDown = (e) => {
    let next = null;
    if (DAY_KEYS[e.key]) { const d = dateOf(cursor); next = isoOf(new Date(d.getFullYear(), d.getMonth(), d.getDate() + DAY_KEYS[e.key])); }
    else if (e.key === 'PageUp') next = shiftMonth(cursor, -1);
    else if (e.key === 'PageDown') next = shiftMonth(cursor, 1);
    if (!next) return;
    e.preventDefault();
    if (max && next > max) next = max;
    if (min && next < min) next = min;
    if (next === cursor) return;
    const d = dateOf(next);
    keyMoved.current = true;
    setCursor(next);
    setView({ year: d.getFullYear(), month: d.getMonth() });
  };

  // Whole weeks, Monday first, with the neighbouring months' days filling the ends
  const lead = (new Date(year, month, 1).getDay() + 6) % 7;
  const cells = Math.ceil((lead + new Date(year, month + 1, 0).getDate()) / 7) * 7;
  const days = Array.from({ length: cells }, (_, i) => new Date(year, month, i - lead + 1));
  const tabStop = days.some(d => isoOf(d) === cursor) ? cursor : isoOf(new Date(year, month, 1));

  const arrow = 'w-11 h-11 md:w-8 md:h-8 flex items-center justify-center rounded-md text-[var(--text-secondary)] hover:bg-[var(--bg-tertiary)] hover:text-[var(--text-primary)] transition-colors cursor-pointer disabled:opacity-25 disabled:cursor-not-allowed';
  const unit = choosingMonth ? 'year' : 'month';
  return (
    <div className="flex flex-col gap-2.5">
      <div className="flex items-center justify-between">
        <button
          type="button"
          onClick={() => setChoosingMonth(v => !v)}
          aria-expanded={choosingMonth}
          title={choosingMonth ? 'Back to the days' : 'Choose a month or year'}
          className="h-11 md:h-8 px-2 inline-flex items-center gap-1 rounded-md text-sm font-semibold hover:bg-[var(--bg-tertiary)] cursor-pointer"
        >
          {choosingMonth ? year : `${MONTHS[month]} ${year}`}
          <ChevronDown className={`w-3.5 h-3.5 text-[var(--text-tertiary)] ${choosingMonth ? 'rotate-180' : ''}`} aria-hidden="true" />
        </button>
        <div className="flex items-center gap-1">
          <button type="button" onClick={() => step(-1)} disabled={!canStep(-1)} className={arrow} title={`Previous ${unit}`} aria-label={`Previous ${unit}`}>
            <ChevronLeft className="w-4 h-4" aria-hidden="true" />
          </button>
          <button type="button" onClick={() => step(1)} disabled={!canStep(1)} className={arrow} title={`Next ${unit}`} aria-label={`Next ${unit}`}>
            <ChevronRight className="w-4 h-4" aria-hidden="true" />
          </button>
        </div>
      </div>

      {choosingMonth ? (
        <div className="grid grid-cols-3 gap-2">
          {MONTHS.map((name, m) => (
            <button
              key={name}
              type="button"
              disabled={monthBlocked(year, m)}
              aria-pressed={m === month}
              onClick={() => { setView({ year, month: m }); setChoosingMonth(false); }}
              className={`h-12 md:h-10 rounded-md text-sm font-semibold cursor-pointer disabled:opacity-25 disabled:cursor-not-allowed ${m === month ? 'bg-[var(--color-accent-solid)] text-[var(--text-on-solid)]' : 'hover:bg-[var(--bg-tertiary)]'}`}
            >
              {name}
            </button>
          ))}
        </div>
      ) : (
        <div>
          <div className="grid grid-cols-7 text-center mb-1" aria-hidden="true">
            {['Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa', 'Su'].map(d => (
              <span key={d} className="text-2xs font-semibold uppercase text-[var(--text-tertiary)]">{d}</span>
            ))}
          </div>
          <div ref={gridRef} className="grid grid-cols-7 md:gap-y-1" onKeyDown={onKeyDown}>
            {days.map((date) => {
              const iso = isoOf(date);
              const isEdge = iso === from || iso === to;
              const inRange = Boolean(from && to && iso > from && iso < to);
              const isToday = iso === todayIso;
              const look = isEdge
                ? 'rounded-md bg-[var(--color-accent-solid)] text-[var(--text-on-solid)]'
                : inRange
                  ? 'bg-[var(--color-accent-border)]'
                  : 'rounded-md hover:bg-[var(--bg-tertiary)]';
              return (
                <button
                  key={iso}
                  type="button"
                  data-day={iso}
                  data-picker-focus={iso === tabStop ? '' : undefined}
                  tabIndex={iso === tabStop ? 0 : -1}
                  disabled={blocked(iso)}
                  aria-label={date.toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })}
                  aria-pressed={isEdge || inRange}
                  aria-current={isToday ? 'date' : undefined}
                  onClick={() => { setCursor(iso); onPick(iso); }}
                  className={`relative h-11 short:h-9 md:h-8 flex items-center justify-center text-sm font-semibold transition-colors cursor-pointer disabled:cursor-not-allowed disabled:opacity-25 ${date.getMonth() === month ? '' : 'opacity-40'} ${look}`}
                >
                  {date.getDate()}
                  {isToday && !isEdge && <span className="absolute bottom-1 w-1 h-1 rounded-full bg-[var(--color-accent-solid)]" />}
                </button>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
