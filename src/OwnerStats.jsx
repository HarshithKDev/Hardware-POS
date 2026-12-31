import { useCallback, useState, useEffect, useLayoutEffect, useRef, useMemo } from 'react';
import { localToUtcIso, formatINR, unitText, stockUnit } from './utils';
import { createPortal } from 'react-dom';
import { supabase } from './supabaseClient';
import { useQuery, keepPreviousData } from '@tanstack/react-query';
import { useApp } from './AppContext';
import { PageLoader } from './SharedUI';
import { BatchHoverCard, BatchStockList } from './components/BatchStockBreakdown';
import { hasBatchBreakdown, hasBatchCard, stockBatches } from './services/batchStock';
import OwnerFailedSyncsModal from './OwnerFailedSyncsModal';
import { getFailedTransactions, getInventoryByQuery } from './services/db';
import {
  STORE_LOW_STOCK_THRESHOLD,
  WAREHOUSE_LOW_STOCK_THRESHOLD,
  STALE_TIME_5MIN,
} from './constants';
import { AlertTriangle, Calendar, ArrowUpRight, TrendingDown, TrendingUp, RotateCcw, ChevronDown, ChevronLeft, ChevronRight } from 'lucide-react';
import { useSessionState } from './hooks/useSessionState';
import PageTitleReset from './components/PageTitleReset';
import { useDialogFocus } from './hooks/useDialogFocus';
import { billPaymentSplit } from './services/dayClosing';
import { fetchAllRows, chunk, mapWithLimit } from './services/fetchAll';
import { buttonClass, useSort, SortTh, SortControl, FilterToggle, ModalCloseButton } from './components/ui';
import { isMissingFunctionError } from './services/posRpc';
import { readStockFigures } from './services/stockFigures';
import {
  billPoints, returnPoints, lineFigures, isScrewItem, resolveSelection, previousDay, compareWithPreviousDay, hourlyBuckets, dailyBuckets, compactINR,
} from './services/salesAnalytics';

const PROFIT_SORT = {
  name: { get: (i) => i.name || '', textual: true },
  qty: (i) => Number(i.qty) || 0,
  cost: (i) => Number(i.lineCost) || 0,
  revenue: (i) => Number(i.lineRev) || 0,
  profit: (i) => Number(i.lineProfit) || 0,
};
const PROFIT_SORT_OPTIONS = [
  { key: 'profit', label: 'Profit' },
  { key: 'revenue', label: 'Sold for' },
  { key: 'cost', label: 'Cost' },
  { key: 'qty', label: 'Quantity' },
  { key: 'name', label: 'Item name', textual: true },
];
const LOW_STOCK_SORT = { key: 'qty', dir: 'asc' }; // least stock first, as staff see it
const DEAD_STOCK_SORT = {
  barcode: { get: (i) => String(i.barcode || ''), textual: true },
  category: { get: (i) => `${i.category || '~'} ${i.sub_category || '~'} ${i.name || ''}`, textual: true },
  name: { get: (i) => i.name || '', textual: true },
  qty: (i) => Number(i.totalQty) || 0,
  value: (i) => Number(i.deadValue) || 0,
};

function formatDateLabel(dStr, includeYear = false) {
  if (!dStr) return '';
  const parts = dStr.split('-');
  if (parts.length !== 3) return dStr;
  const year = Number(parts[0]);
  const month = Number(parts[1]) - 1;
  const day = Number(parts[2]);
  const d = new Date(year, month, day);
  return d.toLocaleDateString('en-GB', {
    day: 'numeric',
    month: 'short',
    ...(includeYear ? { year: 'numeric' } : {}),
  });
}

// ---------------------------------------------------------------
// Extracted sub-components (Phase 5 decomposition)
// ---------------------------------------------------------------

/** Animates a number counting up from previous value */
function AnimatedNumber({ valueStr, duration = 250 }) {
  const [displayValue, setDisplayValue] = useState(valueStr);
  const [prevValueStr, setPrevValueStr] = useState(valueStr);

  useEffect(() => {
    let prefix = '';
    let numStr = String(valueStr);
    
    if (numStr.startsWith('₹')) {
      prefix = '₹';
      numStr = numStr.substring(1);
    }
    // Amounts are shown with Indian commas (1,00,000.00); remove them before parsing
    const hasGrouping = numStr.includes(',');
    numStr = numStr.replace(/,/g, '');
    
    const target = parseFloat(numStr);
    if (isNaN(target)) return; // shown as it is (see below)

    let prevNum = target;
    if (prevValueStr && prevValueStr !== valueStr) {
      let pStr = String(prevValueStr);
      if (pStr.startsWith('₹')) pStr = pStr.substring(1);
      const parsed = parseFloat(pStr.replace(/,/g, ''));
      if (!isNaN(parsed)) prevNum = parsed;
    }
    
    const hasDecimals = numStr.includes('.');
    const decimals = hasDecimals ? numStr.split('.')[1].length : 0;
    
    let startTimestamp = null;
    let animationFrameId;

    const step = (timestamp) => {
      if (!startTimestamp) startTimestamp = timestamp;
      const progress = Math.min((timestamp - startTimestamp) / duration, 1);
      
      const easeProgress = progress === 1 ? 1 : 1 - Math.pow(2, -10 * progress);
      const currentVal = prevNum + (target - prevNum) * easeProgress;
      
      setDisplayValue(`${prefix}${(prefix || hasGrouping) ? formatINR(currentVal, decimals) : currentVal.toFixed(decimals)}`);
      
      if (progress < 1) {
        animationFrameId = window.requestAnimationFrame(step);
      } else {
        setDisplayValue(valueStr);
        setPrevValueStr(valueStr);
      }
    };
    
    animationFrameId = window.requestAnimationFrame(step);

    return () => window.cancelAnimationFrame(animationFrameId);
  }, [valueStr, duration, prevValueStr]);

  // Text that is not a number is never animated
  const isNumber = !isNaN(parseFloat(String(valueStr).replace(/^₹/, '').replace(/,/g, '')));
  return <>{isNumber ? (displayValue || valueStr) : valueStr}</>;
}

/** A profit or loss: "₹1,200.00", or "−₹1,200.00" for a loss. */
const signedINR = (value, decimals = 2) => {
  const text = formatINR(Math.abs(value), decimals);
  return `${isLoss(value, decimals) ? '−' : ''}₹${text}`;
};
/** Below zero once rounded to what is shown (so a hair under zero is not "−₹0.00"). */
const isLoss = (value, decimals = 2) => Math.round(Number(value) * 10 ** decimals) < 0;
const profitColor = (value, decimals) => (isLoss(value, decimals) ? 'var(--color-error)' : 'var(--color-success)');

/** "▲ 12% from yesterday" under a figure. */
function DayChange({ figure, isToday }) {
  if (!figure) return null;
  const { current, previous } = figure;
  const than = isToday ? 'yesterday by this time' : 'the day before';
  const amount = signedINR(previous, 0);
  const pct = previous > 0 ? Math.round(((current - previous) / previous) * 100) : null;
  const Icon = current > previous ? TrendingUp : TrendingDown;
  return (
    <p className="text-xs font-normal mt-1 text-[var(--text-secondary)] tabular-nums">
      {pct !== null && pct !== 0 && (
        <span className={`font-semibold ${pct > 0 ? 'text-[var(--color-success)]' : 'text-[var(--color-error)]'}`}>
          <Icon className="inline w-3.5 h-3.5 mr-0.5 align-[-2px]" aria-hidden="true" />
          {pct > 0 ? 'Up' : 'Down'} {Math.abs(pct) > 999 ? 'over 999' : Math.abs(pct)}%{' · '}
        </span>
      )}
      {previous === 0 ? `Nothing ${than}` : `${amount} ${than}`}
    </p>
  );
}

/** Reusable stat card */
function StatCard({ title, value, accentColor, onClick, clickLabel, children, className = '', sizeFor, hero = false }) {
  const Tag = onClick ? 'button' : 'div';
  const strVal = String(value ?? '');
  // Cards in one row are sized by the row's longest amount (sizeFor), so a big Revenue doesn't
  // end up in smaller type than a ₹0.00 next to it
  const valLen = Math.max(strVal.length, Number(sizeFor) || 0);

  // Responsive scalable font sizing based on character length so numbers scale cleanly without dots
  const fontSizeClass = hero
    ? 'text-2xl md:text-3xl xl:text-4xl'
    : valLen > 12
    ? 'text-base sm:text-lg xl:text-xl'
    : valLen > 9
      ? 'text-lg sm:text-xl xl:text-2xl'
      : valLen > 6
        ? 'text-xl sm:text-2xl 2xl:text-3xl'
        : 'text-2xl sm:text-3xl 2xl:text-4xl';

  return (
    <Tag
      onClick={onClick}
      className={`${className} relative p-3 sm:p-4 lg:py-3 xl:py-3.5 rounded-lg border border-[var(--border-light)] text-left w-full flex flex-col justify-between h-full transition-all ${onClick ? 'cursor-pointer group hover:border-[var(--color-accent)]' : ''}`}
      style={{
        backgroundColor: 'var(--bg-secondary)',
      }}
      aria-label={onClick ? clickLabel : undefined}
    >
      {/* Title Header with View action in top right */}
      <div className="w-full mb-1.5 flex items-start justify-between gap-1 min-h-[1.75rem]">
        <p className="text-2xs sm:text-xs font-semibold uppercase tracking-wider leading-snug break-words text-[var(--text-secondary)]">
          {title}
        </p>
        {onClick && (
          <ArrowUpRight
            className="w-3.5 h-3.5 text-[var(--text-tertiary)] group-hover:text-[var(--color-accent)] transition-colors shrink-0 mt-0.5"
            aria-hidden="true"
          />
        )}
      </div>

      {/* Value Row - Scalable, responsive, never truncated with dots */}
      <div className="w-full mt-auto min-w-0 @container">
        <p 
          className={`${fontSizeClass} font-bold tracking-tight whitespace-nowrap overflow-visible tabular-nums leading-tight`} 
          style={{ color: accentColor || 'var(--text-primary)' }} 
          title={strVal}
        >
          {/* Shrinks below the size above only when the box is too narrow for the amount */}
          <span style={{ fontSize: `min(1em, ${(100 / (Math.max(valLen, 4) * 0.64)).toFixed(2)}cqw)` }}>
            <AnimatedNumber valueStr={value} duration={250} />
          </span>
        </p>
      </div>
      {children}
    </Tag>
  );
}


/** Small two-option switch (Revenue | Profit, By hour | By day) */
function Segmented({ label, options, value, onChange, activeColor = 'var(--color-accent-solid)' }) {
  return (
    <div className="inline-flex p-0.5 rounded-lg text-xs font-semibold bg-[var(--bg-tertiary)]" role="group" aria-label={label}>
      {options.map(o => {
        const active = o.value === value;
        return (
          <button
            key={o.value}
            type="button"
            onClick={() => onChange(o.value)}
            aria-pressed={active}
            className="tap-area relative px-2.5 py-1 rounded-md transition-colors cursor-pointer whitespace-nowrap"
            style={{
              backgroundColor: active ? activeColor : 'transparent',
              color: active ? 'var(--text-on-solid)' : 'var(--text-secondary)',
            }}
          >
            {o.label}
          </button>
        );
      })}
    </div>
  );
}

// Width in pixels of a chart amount label (12px semibold in the app's font), measured with a canvas
let labelCanvas = null;
function labelTextWidth(text) {
  if (typeof document === 'undefined') return 0;
  try {
    labelCanvas = labelCanvas || document.createElement('canvas');
    const ctx = labelCanvas.getContext('2d');
    if (!ctx) return 0;
    ctx.font = `600 12px ${getComputedStyle(document.body).fontFamily || 'sans-serif'}`;
    return ctx.measureText(text).width;
  } catch {
    return 0;
  }
}

/** Revenue / profit bar chart, by hour or by day */
function SalesTrendChart({ buckets, isLoading, metric, setMetric, view, setView, title, subtitle }) {
  const bars = buckets || [];
  // Amount labels above every bar when there is room (wide screens fit up to 16 bars);
  // otherwise tap / hover a bar
  const showBarLabels = bars.length <= 16;
  const labelsOnWideOnly = bars.length > 12;
  const thinLabels = bars.length > 12;
  const maxAbs = bars.reduce((m, b) => Math.max(m, Math.abs(b.value)), 0);
  const hasHighlight = bars.some(b => b.highlight);
  const isEmpty = !isLoading && bars.every(b => !b.value);
  const [isAnimated, setIsAnimated] = useState(false);

  // Amount labels must not run into each other: measure the space each bar gets. If the longest
  // label doesn't fit, label only the tallest bar (every bar still shows its amount on hover /
  // tap). Text is not made smaller: phones keep 12px as the smallest size.
  const barsRef = useRef(null);
  const [barsBox, setBarsBox] = useState({ width: 0, gap: 4 });
  useEffect(() => {
    const el = barsRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return undefined;
    const ro = new ResizeObserver(([entry]) => {
      const gap = parseFloat(getComputedStyle(el).columnGap) || 0;
      setBarsBox(prev => (prev.width === entry.contentRect.width && prev.gap === gap ? prev : { width: entry.contentRect.width, gap }));
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const barsWidth = barsBox.width;
  const widestLabel = bars.reduce((m, b) => Math.max(m, labelTextWidth(`${b.value < 0 ? '−' : ''}${compactINR(Math.abs(b.value))}`)), 0);
  // Neighbouring labels are centred one bar plus one gap apart; they collide when wider than that
  const labelSpacing = bars.length ? (barsWidth + barsBox.gap) / bars.length : 0;
  const labelFit = !barsWidth || !widestLabel || widestLabel <= labelSpacing ? 'normal' : 'tallest';
  const tallestKey = bars.reduce((best, b) => (Math.abs(b.value) > Math.abs(best?.value ?? -1) ? b : best), null)?.key;

  useEffect(() => {
    if (bars.length > 0) {
      queueMicrotask(() => setIsAnimated(false));
      const timer = setTimeout(() => setIsAnimated(true), 50);
      return () => clearTimeout(timer);
    }
  }, [buckets]); // eslint-disable-line react-hooks/exhaustive-deps

  const money = (v) => signedINR(v, 0);

  return (
    <div className="p-4 sm:p-5 rounded-lg border border-[var(--border-light)] flex flex-col h-[300px] sm:h-[340px] lg:h-auto lg:min-h-0 lg:col-span-2 min-w-0 overflow-hidden bg-[var(--bg-secondary)]">
      <div className="flex flex-wrap justify-between items-start gap-3 mb-4">
        <div className="min-w-0">
          <p className="text-xs font-semibold uppercase tracking-wider text-[var(--text-secondary)]">{title}</p>
          {subtitle && <p className="text-xs mt-0.5 text-[var(--text-tertiary)]">{subtitle}</p>}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Segmented label="Chart figure" value={metric} onChange={setMetric} activeColor={metric === 'profit' ? 'var(--color-success-solid)' : undefined} options={[{ value: 'rev', label: 'Revenue' }, { value: 'profit', label: 'Profit' }]} />
          <Segmented label="Chart grouping" value={view} onChange={setView} options={[{ value: 'hours', label: 'By hour' }, { value: 'days', label: 'By day' }]} />
        </div>
      </div>

      <div ref={barsRef} className={`relative flex flex-1 items-end min-h-0 gap-1 ${bars.length > 16 ? 'md:gap-1.5' : 'md:gap-3'} w-full px-2 mb-4 ${showBarLabels ? 'pt-6' : 'pt-2'}`} role="img" aria-label={`${title}${subtitle ? `, ${subtitle}` : ''}`}>
        {isLoading ? (
          <div className="w-full h-full flex items-center justify-center">
            <div className="premium-wave-loader scale-75">
              <span></span><span></span><span></span><span></span><span></span>
            </div>
          </div>
        ) : bars.map((point, i) => {
          const heightPct = maxAbs === 0 ? 0 : (Math.abs(point.value) / maxAbs) * 85;
          const negative = point.value < 0;
          return (
            <div key={point.key} tabIndex={0} aria-label={`${point.fullLabel || point.label}: ${point.future ? 'not yet' : money(point.value)}`} className="flex-1 min-w-0 flex flex-col items-center gap-2 h-full justify-end group cursor-crosshair relative outline-none">
              <div
                className={`w-full relative rounded-t-md transition-all duration-300 ${!isAnimated ? 'ease-in' : 'ease-out'}`}
                style={{
                  height: isAnimated ? `${heightPct}%` : '0%',
                  minHeight: (isAnimated && point.value !== 0) ? '4px' : '0px',
                }}
              >
                {/* The colour is its own layer: other days are lighter, their amounts stay readable */}
                <span
                  aria-hidden="true"
                  className={`absolute inset-0 rounded-t-md transition-opacity group-hover:opacity-100 group-focus:opacity-100 ${hasHighlight && !point.highlight ? 'opacity-45' : 'opacity-85'}`}
                  style={{ backgroundColor: negative ? 'var(--color-error)' : (metric === 'profit' ? 'var(--color-success)' : 'var(--color-accent-solid)') }}
                />
                {showBarLabels && point.value !== 0 && (labelFit !== 'tallest' || point.key === tallestKey) && (
                  <span className={`${labelsOnWideOnly ? 'hidden xl:block' : ''} absolute -top-5 left-1/2 -translate-x-1/2 text-xs font-semibold tabular-nums whitespace-nowrap pointer-events-none transition-opacity group-hover:opacity-0 group-focus:opacity-0 ${isAnimated ? 'opacity-100' : 'opacity-0'}`} style={{ color: negative ? 'var(--color-error)' : 'var(--text-secondary)' }}>
                    {negative ? '−' : ''}{compactINR(Math.abs(point.value))}
                  </span>
                )}
                <span className={`absolute -top-6 text-xs font-semibold opacity-0 group-hover:opacity-100 group-focus:opacity-100 transition-opacity whitespace-nowrap z-10 shadow-sm flex items-center gap-1 pointer-events-none ${i < bars.length / 3 ? 'left-0' : i > (bars.length * 2) / 3 ? 'right-0' : 'left-1/2 -translate-x-1/2'}`} style={{ color: 'var(--text-primary)', backgroundColor: 'var(--bg-tertiary)', padding: '2px 6px', borderRadius: '4px', border: '1px solid var(--border-light)' }}>
                  {point.future ? 'Not yet' : money(point.value)} <span className="font-medium text-xs text-[var(--text-tertiary)]">({point.fullLabel || point.label})</span>
                </span>
              </div>
              <span
                className={`absolute -bottom-4 left-1/2 -translate-x-1/2 text-2xs uppercase whitespace-nowrap text-center font-semibold ${thinLabels && i % 2 === 1 ? 'max-sm:invisible' : ''}`}
                style={{ color: 'var(--text-tertiary)', opacity: point.future ? 0.5 : 1 }}
              >
                {point.label}
              </span>
            </div>
          );
        })}
        {isEmpty && (
          <p className="absolute inset-0 flex items-center justify-center text-sm pointer-events-none text-[var(--text-tertiary)]">
            No sales in this period
          </p>
        )}
      </div>
    </div>
  );
}


/** Top products list */
function TopProductsList({ products }) {
  return (
    <div className="p-4 sm:p-5 rounded-lg border border-[var(--border-light)] flex flex-col lg:min-h-0 min-w-0 bg-[var(--bg-secondary)]">
      <p className="text-xs font-semibold uppercase tracking-wider mb-3 pb-2 shrink-0 flex items-center justify-between text-[var(--text-secondary)] border-b border-b-[var(--border-light)]">
        <span>Top 10 Profit Makers</span>
        {products.length > 0 && (
          <span className="text-xs font-semibold text-[var(--color-success)]">{products.length} {products.length === 1 ? 'Item' : 'Items'}</span>
        )}
      </p>
      <ul className="flex-1 min-h-0 lg:overflow-y-auto modal-scroll pr-1 divide-y divide-[var(--border-light)]">
        {products.length === 0 ? (
          <li className="text-sm py-4 text-center text-[var(--text-tertiary)]">Not enough data.</li>
        ) : products.map((p, idx) => (
          <li key={p.name} className="py-1.5 sm:py-2 flex justify-between items-center hover:bg-[var(--bg-hover)] px-1 rounded-md transition-colors">
            <div className="flex items-center gap-2.5 overflow-hidden pr-2 min-w-0">
              <span className="text-xs font-semibold w-5 shrink-0 text-right text-[var(--text-tertiary)]">{idx + 1}.</span>
              <span className="text-xs sm:text-sm font-medium max-md:line-clamp-2 md:truncate text-[var(--text-primary)]" title={p.name}>{p.name}</span>
            </div>
            <span className="text-xs sm:text-sm font-bold shrink-0 tabular-nums ml-2" style={{ color: profitColor(p.profit, 0) }}>
              <AnimatedNumber valueStr={signedINR(p.profit, 0)} duration={250} />
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

// ---------------------------------------------------------------
// Unified Dashboard Date Filter Component with Interactive Calendar
// ---------------------------------------------------------------
function DashboardDateFilter({
  timeframe,
  setTimeframe,
  customDate,
  setCustomDate,
  startDate,
  setStartDate,
  endDate,
  setEndDate,
}) {
  const [isOpen, setIsOpen] = useState(false);
  // Two tabs: a single day (today is just the default day) or a date range
  const tabFor = (tf) => (tf === 'range' ? 'range' : 'date');
  const [activeTab, setActiveTab] = useState(tabFor(timeframe));
  const popoverRef = useRef(null);
  // Keep the calendar inside the screen: on phones the button can sit at either edge, and a
  // calendar pinned to one side of it ran off the screen.
  const calendarRef = useRef(null);
  const [calendarShift, setCalendarShift] = useState(0);
  useLayoutEffect(() => {
    if (!isOpen) return undefined;
    const place = () => {
      const el = calendarRef.current;
      const anchor = el?.offsetParent;
      if (!el || !anchor) return;
      // offsetLeft / offsetWidth ignore the opening animation and any shift already applied
      const naturalLeft = anchor.getBoundingClientRect().left + el.offsetLeft;
      const margin = 8;
      const maxLeft = Math.max(margin, window.innerWidth - el.offsetWidth - margin);
      setCalendarShift(Math.round(Math.min(Math.max(naturalLeft, margin), maxLeft) - naturalLeft));
    };
    place();
    window.addEventListener('resize', place);
    return () => window.removeEventListener('resize', place);
  }, [isOpen]);

  // Calendar view navigation (month and year)
  const [viewDate, setViewDate] = useState(() => {
    const dStr = timeframe === 'date' ? customDate : (timeframe === 'range' ? endDate : new Date().toLocaleDateString('en-CA'));
    const [y, m] = (dStr || '').split('-');
    return y && m ? new Date(Number(y), Number(m) - 1, 1) : new Date();
  });

  // Local range selection state while picker is open
  const [rangeStart, setRangeStart] = useState(startDate);
  const [rangeEnd, setRangeEnd] = useState(endDate);
  const [rangeSelecting, setRangeSelecting] = useState(false);

  // Opening the picker starts from the current selection (done when it opens, so the first
  // frame already shows it)
  const openPicker = () => {
    setActiveTab(tabFor(timeframe));
    setRangeStart(startDate);
    setRangeEnd(endDate);
    setRangeSelecting(false);
    const dStr = timeframe === 'date' ? customDate : (timeframe === 'range' ? endDate : new Date().toLocaleDateString('en-CA'));
    const [y, m] = (dStr || '').split('-');
    if (y && m) setViewDate(new Date(Number(y), Number(m) - 1, 1));
    setIsOpen(true);
  };

  // Click outside to close; Esc closes too and puts keyboard focus back on the date button
  const triggerRef = useRef(null);
  useEffect(() => {
    if (!isOpen) return;
    const handleClickOutside = (e) => {
      if (popoverRef.current && !popoverRef.current.contains(e.target)) {
        setIsOpen(false);
      }
    };
    const handleEscape = (e) => {
      if (e.key !== 'Escape') return;
      e.stopPropagation();
      setIsOpen(false);
      triggerRef.current?.focus();
    };
    document.addEventListener('mousedown', handleClickOutside);
    document.addEventListener('keydown', handleEscape);
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
      document.removeEventListener('keydown', handleEscape);
    };
  }, [isOpen]);

  const todayIso = new Date().toLocaleDateString('en-CA');

  const selectedDay = timeframe === 'today' ? todayIso : (customDate || todayIso);
  const isTodaySelected = timeframe !== 'range' && selectedDay === todayIso;

  const getTriggerLabel = () => {
    if (timeframe !== 'range') {
      if (isTodaySelected) return 'Today';
      const [y, m, d] = selectedDay.split('-').map(Number);
      return new Date(y, m - 1, d).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });
    }
    if (timeframe === 'range') {
      const s = formatDateLabel(startDate, false);
      const e = formatDateLabel(endDate, true);
      if (s && e) return s === e ? e : `${s} – ${e}`;
      return 'Date Range';
    }
    return 'Today';
  };

  const today = new Date();
  const currentYear = today.getFullYear();
  const currentMonth = today.getMonth();

  const isCurrentOrFutureMonth = 
    viewDate.getFullYear() > currentYear || 
    (viewDate.getFullYear() === currentYear && viewDate.getMonth() >= currentMonth);

  const prevMonth = () => {
    setViewDate(new Date(viewDate.getFullYear(), viewDate.getMonth() - 1, 1));
  };
  const nextMonth = () => {
    if (isCurrentOrFutureMonth) return;
    setViewDate(new Date(viewDate.getFullYear(), viewDate.getMonth() + 1, 1));
  };

  const year = viewDate.getFullYear();
  const month = viewDate.getMonth();
  const monthName = viewDate.toLocaleDateString('en-US', { month: 'short', year: 'numeric' });

  const firstDay = new Date(year, month, 1).getDay();
  const startOffset = (firstDay + 6) % 7;
  const daysInMonth = new Date(year, month + 1, 0).getDate();
  const daysInPrevMonth = new Date(year, month, 0).getDate();

  const calendarDays = [];
  for (let i = startOffset - 1; i >= 0; i--) {
    const day = daysInPrevMonth - i;
    const prevMonthDate = new Date(year, month - 1, day);
    calendarDays.push({
      day,
      dateIso: prevMonthDate.toLocaleDateString('en-CA'),
      isCurrentMonth: false,
    });
  }
  for (let d = 1; d <= daysInMonth; d++) {
    const curDate = new Date(year, month, d);
    calendarDays.push({
      day: d,
      dateIso: curDate.toLocaleDateString('en-CA'),
      isCurrentMonth: true,
    });
  }
  const remaining = (7 - (calendarDays.length % 7)) % 7;
  for (let d = 1; d <= remaining; d++) {
    const nextMonthDate = new Date(year, month + 1, d);
    calendarDays.push({
      day: d,
      dateIso: nextMonthDate.toLocaleDateString('en-CA'),
      isCurrentMonth: false,
    });
  }

  const handleSelectToday = () => {
    setTimeframe('today');
    setIsOpen(false);
  };

  const handleDayClick = (dateIso) => {
    if (dateIso > todayIso) return;
    if (activeTab === 'date') {
      if (dateIso === todayIso) {
        setTimeframe('today');
      } else {
        setCustomDate(dateIso);
        setTimeframe('date');
      }
      setIsOpen(false);
    } else if (activeTab === 'range') {
      if (!rangeSelecting || !rangeStart) {
        setRangeStart(dateIso);
        setRangeEnd(dateIso);
        setRangeSelecting(true);
      } else {
        if (dateIso < rangeStart) {
          setRangeStart(dateIso);
          setRangeEnd(rangeStart);
        } else {
          setRangeEnd(dateIso);
        }
        setRangeSelecting(false);
      }
    }
  };

  const handleApplyRange = () => {
    let s = rangeStart || todayIso;
    let e = rangeEnd || todayIso;
    if (s > todayIso) s = todayIso;
    if (e > todayIso) e = todayIso;
    if (s > e) [s, e] = [e, s];
    setStartDate(s);
    setEndDate(e);
    setTimeframe('range');
    setIsOpen(false);
  };

  return (
    <div className="relative inline-flex items-center gap-2 self-start sm:self-auto" ref={popoverRef}>
      {!isTodaySelected && (
        <button
          type="button"
          onClick={handleSelectToday}
          className={buttonClass({ variant: 'ghost', size: 'md' })}
          title="Back to today"
          aria-label="Back to today"
        >
          <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />
          <span className="hidden sm:inline">Today</span>
        </button>
      )}
      {/* Trigger Button: ALWAYS ONE SINGLE BOX */}
      <button
        ref={triggerRef}
        type="button"
        onClick={() => (isOpen ? setIsOpen(false) : openPicker())}
        className={buttonClass({ variant: 'secondary', size: 'md', className: 'bg-[var(--bg-secondary)]' })}
        aria-expanded={isOpen}
        aria-haspopup="dialog"
      >
        <Calendar className="w-3.5 h-3.5 text-[var(--color-accent)] shrink-0" />
        <span>{getTriggerLabel()}</span>
        <ChevronDown className={`w-3.5 h-3.5 text-[var(--text-tertiary)] transition-transform duration-200 ${isOpen ? 'rotate-180' : ''}`} aria-hidden="true" />
      </button>

      {/* Calendar Popover Modal */}
      {isOpen && (
        <div
          ref={calendarRef}
          className="absolute left-0 sm:left-auto sm:right-0 top-full mt-2 w-[calc(100vw-2rem)] max-w-[320px] sm:w-84 rounded-lg shadow-2xl p-3.5 z-50 flex flex-col gap-3 animate-scale-in"
          style={{
            translate: `${calendarShift}px 0`,
            backgroundColor: 'var(--bg-secondary)',
            border: '1px solid var(--border-medium)',
            color: 'var(--text-primary)',
          }}
        >
          {/* Day or date range */}
          <div
            className="grid grid-cols-2 p-1 rounded-lg gap-1 text-xs font-semibold bg-[var(--bg-tertiary)]"
            role="tablist"
          >
            {[{ key: 'date', label: 'Day' }, { key: 'range', label: 'Date Range' }].map(t => (
              <button
                key={t.key}
                type="button"
                role="tab"
                aria-selected={activeTab === t.key}
                onClick={() => setActiveTab(t.key)}
                className="tap-area relative py-1.5 max-md:h-10 px-2 rounded-md transition-all cursor-pointer text-center"
                style={{
                  backgroundColor: activeTab === t.key ? 'var(--color-accent-solid)' : 'transparent',
                  color: activeTab === t.key ? 'var(--text-on-solid)' : 'var(--text-secondary)',
                }}
              >
                {t.label}
              </button>
            ))}
          </div>

          {/* Calendar for a day or a date range */}
            <div className="flex flex-col gap-2.5">
              {/* Calendar Month Header & Nav */}
              <div className="flex items-center justify-between px-1">
                <span className="text-xs font-semibold uppercase tracking-wider text-[var(--text-primary)]">
                  {monthName}
                </span>
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    onClick={prevMonth}
                    className="p-1 max-md:w-11 max-md:h-11 flex items-center justify-center rounded-md hover:bg-[var(--bg-tertiary)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] transition-colors cursor-pointer"
                    title="Previous month"
                  >
                    <ChevronLeft className="w-4 h-4" aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    onClick={nextMonth}
                    disabled={isCurrentOrFutureMonth}
                    className={`p-1 max-md:w-11 max-md:h-11 flex items-center justify-center rounded-md transition-colors ${
                      isCurrentOrFutureMonth
                        ? 'opacity-20 cursor-not-allowed text-[var(--text-tertiary)]'
                        : 'hover:bg-[var(--bg-tertiary)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer'
                    }`}
                    title={isCurrentOrFutureMonth ? 'Future months unavailable' : 'Next month'}
                  >
                    <ChevronRight className="w-4 h-4" aria-hidden="true" />
                  </button>
                </div>
              </div>

              {/* Day of Week Header */}
              <div className="grid grid-cols-7 text-center">
                {['Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa', 'Su'].map((d) => (
                  <span key={d} className="text-2xs font-semibold uppercase text-[var(--text-tertiary)]">
                    {d}
                  </span>
                ))}
              </div>

              {/* Calendar Days Grid */}
              <div className="grid grid-cols-7 md:gap-y-1">
                {calendarDays.map((item, idx) => {
                  const { day, dateIso, isCurrentMonth } = item;
                  const isToday = dateIso === todayIso;
                  const isFuture = dateIso > todayIso;

                  let isSelected = false;
                  let isInRange = false;
                  let isRangeStart = false;
                  let isRangeEnd = false;

                  if (activeTab === 'date') {
                    isSelected = dateIso === selectedDay;
                  } else if (activeTab === 'range') {
                    const s = rangeStart;
                    const e = rangeEnd;
                    if (s && e) {
                      const minD = s < e ? s : e;
                      const maxD = s < e ? e : s;
                      isInRange = dateIso >= minD && dateIso <= maxD;
                      isRangeStart = dateIso === minD;
                      isRangeEnd = dateIso === maxD;
                      isSelected = isRangeStart || isRangeEnd;
                    } else if (s) {
                      isSelected = dateIso === s;
                    }
                  }

                  let cellBg = 'transparent';
                  let cellColor = isCurrentMonth ? 'var(--text-primary)' : 'var(--text-tertiary)';
                  let borderRadius = 'rounded-md';

                  if (isSelected) {
                    cellBg = 'var(--color-accent-solid)';
                    cellColor = 'var(--text-on-solid)';
                  } else if (isInRange) {
                    cellBg = 'var(--color-accent-border)';
                    cellColor = 'var(--text-primary)';
                    borderRadius = isRangeStart ? 'rounded-l-md' : isRangeEnd ? 'rounded-r-md' : 'rounded-none';
                  }

                  return (
                    <button
                      key={idx}
                      type="button"
                      disabled={isFuture}
                      onClick={() => !isFuture && handleDayClick(dateIso)}
                      className={`h-11 short:h-9 md:h-8 text-sm md:text-xs font-semibold flex items-center justify-center transition-colors relative ${borderRadius} ${
                        isFuture
                          ? 'cursor-not-allowed opacity-20 select-none'
                          : `cursor-pointer ${!isSelected && !isInRange ? 'hover:bg-[var(--bg-tertiary)]' : ''}`
                      }`}
                      style={{
                        backgroundColor: cellBg,
                        color: isFuture ? 'var(--text-tertiary)' : cellColor,
                        opacity: isFuture ? 0.25 : (isCurrentMonth ? 1 : 0.4),
                      }}
                      title={isFuture ? 'Future dates are unselectable' : undefined}
                    >
                      {day}
                      {isToday && !isSelected && (
                        <span
                          className="absolute bottom-1 w-1 h-1 rounded-full bg-[var(--color-accent-solid)]"
                        />
                      )}
                    </button>
                  );
                })}
              </div>

              {/* Range Information & Apply button */}
              {activeTab === 'range' && (
                <div
                  className="flex items-center justify-between pt-2 border-t mt-1 border-[var(--border-light)]"
                >
                  <div className="text-xs font-semibold text-[var(--text-secondary)]">
                    {rangeStart && rangeEnd ? (
                      rangeStart === rangeEnd ? (
                        formatDateLabel(rangeStart, false)
                      ) : (
                        `${formatDateLabel(rangeStart < rangeEnd ? rangeStart : rangeEnd, false)} – ${formatDateLabel(rangeStart < rangeEnd ? rangeEnd : rangeStart, false)}`
                      )
                    ) : (
                      'Click start & end date'
                    )}
                  </div>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => setIsOpen(false)}
                      className={buttonClass({ variant: 'ghost', size: 'sm' })}
                    >
                      Cancel
                    </button>
                    <button
                      type="button"
                      onClick={handleApplyRange}
                      className={buttonClass({ variant: 'primary', size: 'sm' })}
                    >
                      Apply
                    </button>
                  </div>
                </div>
              )}
            </div>
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------
// Loading sales for a period
// ---------------------------------------------------------------

/**
 * Barcodes and (cleaned, lower-case) names of everything sold since a time, for dead stock.
 * Uses the pos_sold_since database function; falls back to reading every bill and line.
 */
async function loadSoldSince(shopId, sinceUtcIso) {
  const barcodes = new Set();
  const names = new Set();
  const { data, error } = await supabase.rpc('pos_sold_since', { p_since: sinceUtcIso });
  if (!error) {
    (data || []).forEach(r => {
      if (r.barcode) barcodes.add(r.barcode);
      if (r.name) names.add(r.name);
    });
    return { barcodes, names };
  }
  if (!isMissingFunctionError(error, 'pos_sold_since')) {
    console.warn('[Stats] Products sold this year could not be loaded:', error.message);
  }
  const { data: bills, error: billsErr } = await fetchAllRows(() => {
    let q = supabase
      .from('bills')
      .select('id')
      .gte('created_at', sinceUtcIso)
      .eq('location', 'Store')
      .neq('status', 'voided')
      .neq('status', 'showroom_pending')
      .neq('status', 'showroom')
      .neq('payment_method', 'SHOWROOM');
    if (shopId) q = q.eq('shop_id', shopId);
    return q.order('created_at', { ascending: true }).order('id', { ascending: true });
  });
  if (billsErr) console.warn('[Stats] Past-year bills could not be fully loaded:', billsErr.message);
  const ids = (bills || []).map(b => b.id);
  const results = await mapWithLimit(chunk(ids, 100), 6, (batch) => fetchAllRows(() => {
    let q = supabase.from('bill_items').select('id, barcode, name').in('bill_id', batch);
    if (shopId) q = q.eq('shop_id', shopId);
    return q.order('id', { ascending: true });
  }));
  results.flatMap(r => r.data || []).forEach(it => {
    if (it.barcode) barcodes.add(it.barcode);
    const clean = (it.name || '').split(' (Cut from ')[0].trim().toLowerCase();
    if (clean) names.add(clean);
  });
  return { barcodes, names };
}

/**
 * Every completed store sale between two dates and its lines. Throws if anything could not be
 * read, so the dashboard shows an error instead of totals that are silently too low.
 */
async function loadSalesData(shopId, startIso, endIso) {
  const { data: bills, error: billsErr } = await fetchAllRows(() => {
    let q = supabase
      .from('bills')
      .select('id, total_amount, total_profit, cash_amount, upi_amount, payment_method, created_at')
      .gte('created_at', localToUtcIso(`${startIso}T00:00:00`))
      .lte('created_at', localToUtcIso(`${endIso}T23:59:59.999`))
      .eq('location', 'Store')
      .neq('status', 'voided')
      .neq('status', 'showroom_pending')
      .neq('status', 'showroom')
      .neq('payment_method', 'SHOWROOM');
    if (shopId) q = q.eq('shop_id', shopId);
    return q.order('created_at', { ascending: true }).order('id', { ascending: true });
  });
  if (billsErr) throw new Error(`Sales could not be loaded: ${billsErr.message}`);

  const ids = Array.from(new Set((bills || []).map(b => b.id)));
  let items = [];
  if (ids.length > 0) {
    // 100 bills per request, at most 6 requests at a time
    const results = await mapWithLimit(chunk(ids, 100), 6, (batch) => fetchAllRows(() => {
      let q = supabase.from('bill_items')
        .select('name, barcode, quantity, price_at_sale, cost_at_sale, unit, bill_id, profit, cost_allocated, billable_quantity, system_price')
        .in('bill_id', batch);
      if (shopId) q = q.eq('shop_id', shopId);
      return q.order('id', { ascending: true });
    }));
    const failed = results.find(r => r.error);
    if (failed) throw new Error(`Sale details could not be loaded: ${failed.error.message}`);
    items = results.flatMap(r => r.data || []);
  }
  return { bills: bills || [], items };
}

// Returns since a day, with what each took off its bill. Empty until the database script that
// records it (20261231_final_fixes.sql) has been run: returns then count on the day of the sale.
async function loadReturnAdjustments(startIso) {
  const { data, error } = await fetchAllRows(() => supabase
    .rpc('pos_return_adjustments', { p_since: localToUtcIso(`${startIso}T00:00:00`) }));
  if (!error) return data || [];
  if (isMissingFunctionError(error, 'pos_return_adjustments')) return [];
  throw new Error(`Returns could not be loaded: ${error.message}`);
}

// ---------------------------------------------------------------
// Main OwnerStats component
// ---------------------------------------------------------------
export default function OwnerStats({ isActive }) {
  const { shopSettings, isWarehouseDisabled } = useApp();
  const shopId = shopSettings?.id || localStorage.getItem('shop_id');
  const [globalTimeframe, setGlobalTimeframe] = useSessionState(`pos_stats_timeframe_${shopId}`, 'today');
  const [customDate, setCustomDate] = useSessionState(`pos_stats_date_${shopId}`, () => new Date().toLocaleDateString('en-CA'));
  const [startDate, setStartDate] = useSessionState(`pos_stats_start_${shopId}`, () => {
    const d = new Date();
    d.setDate(d.getDate() - 6);
    return d.toLocaleDateString('en-CA');
  });
  const [endDate, setEndDate] = useSessionState(`pos_stats_end_${shopId}`, () => new Date().toLocaleDateString('en-CA'));
  // Chart: Revenue or Profit, grouped by hour or by day
  const [chartMetric, setChartMetric] = useSessionState(`pos_stats_chart_metric_${shopId}`, 'rev');
  const [chartView, setChartView] = useSessionState(`pos_stats_chart_view_${shopId}`, 'days');

  const handleResetStats = () => {
    setGlobalTimeframe('today');
    const todayStr = new Date().toLocaleDateString('en-CA');
    setCustomDate(todayStr);
    const d = new Date();
    d.setDate(d.getDate() - 6);
    setStartDate(d.toLocaleDateString('en-CA'));
    setEndDate(todayStr);
    try {
      window.sessionStorage.removeItem(`pos_stats_timeframe_${shopId}`);
      window.sessionStorage.removeItem(`pos_stats_date_${shopId}`);
      window.sessionStorage.removeItem(`pos_stats_start_${shopId}`);
      window.sessionStorage.removeItem(`pos_stats_end_${shopId}`);
    } catch (e) {}
  };

  // 1. Sales for the chosen day / range (plus the rest of that week, for the "By day" chart)
  const fetchSalesStats = useCallback(async () => {
    const sel = resolveSelection(globalTimeframe, customDate, startDate, endDate);
    // The day before is needed for the "up / down from yesterday" line (on a Monday it is not in the week)
    const dayBefore = sel.kind === 'day' ? previousDay(sel.day) : null;
    const loadStart = dayBefore && dayBefore < sel.loadStart ? dayBefore : sel.loadStart;
    const [{ bills: billsData, items: rawItemsData }, returnRows] = await Promise.all([
      loadSalesData(shopId, loadStart, sel.loadEnd),
      loadReturnAdjustments(loadStart),
    ]);
    const points = [...billPoints(billsData, rawItemsData), ...returnPoints(returnRows)];

    // Bills of the chosen period (the loaded window can be wider: the whole week of the day)
    const tfStartMs = new Date(`${sel.start}T00:00:00`).getTime();
    const tfEndMs = new Date(`${sel.end}T23:59:59.999`).getTime();
    const tfBills = billsData.filter(b => {
      const t = new Date(b.created_at).getTime();
      return t >= tfStartMs && t <= tfEndMs;
    });
    const tfBillIds = new Set(tfBills.map(b => b.id));
    const tfPoints = points.filter(p => p.t >= tfStartMs && p.t <= tfEndMs);

    // Money received by payment mode (same split as the day closing report)
    let tfCashCents = 0, tfUpiCents = 0;
    tfBills.forEach(bill => {
      const { cash, upi } = billPaymentSplit(bill);
      tfCashCents += Math.round(cash * 100);
      tfUpiCents += Math.round(upi * 100);
    });
    const tfReturns = tfPoints.filter(p => p.isReturn);
    tfReturns.forEach(p => {
      tfCashCents += Math.round(p.cash * 100);
      tfUpiCents += Math.round(p.upi * 100);
    });

    // Revenue = what customers paid, screws left out (same per-bill figures as the chart)
    const sumCents = (key) => tfPoints.reduce((s, p) => s + Math.round(p[key] * 100), 0);
    const tfTrueRevenue = sumCents('rev') / 100;
    const tfScrews = sumCents('screws') / 100;
    const tProfitCents = sumCents('profit');
    const tListedCents = sumCents('listed');

    // Cost and the per-product breakdown come from the bill lines
    let tCostCents = 0;
    const salesMap = {};
    rawItemsData.filter(it => tfBillIds.has(it.bill_id)).forEach(item => {
      // Screws are left out of dashboard profit, discount and the leaderboard
      if (isScrewItem(item)) return;
      const cleanName = (item.name || item.item_name || 'Item').split(' (Cut from ')[0];
      const { qty, rev: lineRev, cost: lineCost, profit: lineProfit } = lineFigures(item);
      tCostCents += Math.round(lineCost * 100);
      const row = salesMap[cleanName] || (salesMap[cleanName] = { name: cleanName, unit: item.unit, qty: 0, lineCost: 0, lineRev: 0, lineProfit: 0 });
      row.qty += qty;
      row.lineCost += lineCost;
      row.lineRev += lineRev;
      row.lineProfit += lineProfit;
    });

    tfReturns.forEach(p => { tCostCents += Math.round((p.rev - p.profit) * 100); });

    const tfSalesDetails = Object.values(salesMap).sort((a, b) => b.lineProfit - a.lineProfit);
    const topProducts = tfSalesDetails.slice(0, 10).map(r => ({ name: r.name, profit: r.lineProfit, qty: r.qty, unit: r.unit }));

    // Expenses for the same period, so profit can be shown after expenses (best effort)
    let tfExpenses = 0;
    try {
      const { data: expData, error: expErr } = await fetchAllRows(() => supabase
        .from('expenses')
        .select('*')
        .gte('created_at', localToUtcIso(`${sel.start}T00:00:00`))
        .lte('created_at', localToUtcIso(`${sel.end}T23:59:59.999`))
        .order('created_at', { ascending: true })
        .order('id', { ascending: true }));
      if (!expErr && expData) {
        let shopWorkerIds = new Set();
        if (shopId) {
          const { data: wData } = await supabase.from('workers').select('id').eq('shop_id', shopId);
          (wData || []).forEach(w => shopWorkerIds.add(w.id));
        }
        expData
          .filter(e => !shopId || (e.shop_id ? e.shop_id === shopId : (e.notes === `shop:${shopId}` || (e.worker_id && shopWorkerIds.has(e.worker_id)))))
          .forEach(e => { tfExpenses += Number(e.amount) || 0; });
      }
    } catch (e) {
      console.warn('Could not load expenses for stats:', e?.message);
    }

    return {
      tfTrueRevenue,
      tfGrossProfit: tProfitCents / 100,
      tfTotalCost: tCostCents / 100,
      // Listed price of what was sold minus what customers paid for it
      tfTotalDiscount: Math.max(0, (tListedCents - Math.round(tfTrueRevenue * 100)) / 100),
      tfScrews,
      tfCash: tfCashCents / 100,
      tfUpi: tfUpiCents / 100,
      tfBillCount: tfBills.length,
      tfExpenses: Math.round(tfExpenses * 100) / 100,
      tfSalesDetails,
      topProducts,
      points,
      selection: sel,
      comparison: compareWithPreviousDay(points, sel),
    };
  }, [shopId, globalTimeframe, customDate, startDate, endDate]);

  // 2. Separate Inventory Query — runs ONCE on load, never re-runs on date change
  const fetchInventoryStats = useCallback(async () => {
    const now = new Date();
    const oneYearAgo = new Date(now);
    oneYearAgo.setFullYear(oneYearAgo.getFullYear() - 1);
    const deadStockStartIso = `${oneYearAgo.toLocaleDateString('en-CA')}T00:00:00`;

    // Products sold in the past year (so they are not dead stock): one small answer from the
    // database. Before the speed-up SQL is run, fall back to reading every bill and line.
    const soldPromise = loadSoldSince(shopId, localToUtcIso(deadStockStartIso));

    // Capital and dead stock need real batch costs. This device's local catalog can be
    // missing them (a staff login on the same device downloads it without costs, and owner
    // logout strips them), which made the dashboard fall back to "70% of MRP" estimates.
    // So when online, read stock + costs straight from the database; local copy only offline.
    let allStats = [];
    if (typeof navigator === 'undefined' || navigator.onLine) {
      try {
        allStats = await readStockFigures(shopId);
      } catch (remoteErr) {
        console.warn('[Stats] Could not load inventory costs from the server, using this device copy:', remoteErr?.message);
        allStats = [];
      }
    }

    if (!allStats || allStats.length === 0) {
      try {
        const localResult = await getInventoryByQuery({ limit: 1000000, status: 'active' });
        allStats = localResult?.items || [];
      } catch (localErr) {
        console.warn('[Stats] Local inventory query note:', localErr?.message);
      }
    }

    const sold = await soldPromise;

    let lowStoreItems = [], lowWarehouseItems = [], deadStockItems = [];
    let totalInventoryValue = 0, warehouseCapital = 0, storeCapital = 0, deadStockValue = 0;

    allStats.forEach(item => {
      if (item.is_deleted) return;
      let wQty = 0, sQty = 0, wCap = 0, sCap = 0;
      const batches = item.inventory_batches || item.batches;
      if (batches && batches.length > 0) {
        batches.forEach(b => {
          if (b.is_active !== false) {
            const bWQty = Number(b.stock_warehouse || 0);
            const bSQty = Number(b.stock_store || 0);
            const bCost = Number(b.purchase_cost || item.cost_price || item.price * 0.7);
            wQty += bWQty;
            sQty += bSQty;
            wCap += bCost * bWQty;
            sCap += bCost * bSQty;
          }
        });
      } else {
        wQty = Number(item.stock_warehouse || 0);
        sQty = Number(item.stock_store || 0);
        const legacyCost = Number(item.cost_price || item.price * 0.7);
        wCap = legacyCost * wQty;
        sCap = legacyCost * sQty;
      }
      const totalQty = wQty + sQty;
      item.stock_store = sQty;
      item.stock_warehouse = wQty;

      if (sQty < (item.min_quantity_store ?? STORE_LOW_STOCK_THRESHOLD)) lowStoreItems.push(item);
      if (wQty < (item.min_quantity_warehouse ?? WAREHOUSE_LOW_STOCK_THRESHOLD)) lowWarehouseItems.push(item);

      totalInventoryValue += (wCap + sCap);
      warehouseCapital += wCap;
      storeCapital += sCap;

      const inventoryItemCleanName = (item.name || '').trim().toLowerCase();
      const soldThisYear = sold.barcodes.has(item.barcode) || sold.names.has(inventoryItemCleanName);
      if (totalQty > 0 && !soldThisYear) {
        const itemDeadValue = wCap + sCap;
        deadStockValue += itemDeadValue;
        deadStockItems.push({ ...item, totalQty, deadValue: itemDeadValue });
      }
    });

    return {
      lowStoreItems: lowStoreItems.sort((a, b) => a.name.localeCompare(b.name)),
      lowWarehouseItems: lowWarehouseItems.sort((a, b) => a.name.localeCompare(b.name)),
      deadStockItems: deadStockItems.sort((a, b) => b.deadValue - a.deadValue),
      deadStockValue,
      totalInventoryValue,
      warehouseCapital,
      storeCapital,
      failedSyncs: await getFailedTransactions(shopId),
    };
  }, [shopId]);

  // "Today" follows the clock: a new day loads fresh figures
  const todayKey = new Date().toLocaleDateString('en-CA');
  const { data: salesData, isLoading: isSalesLoading, error: salesError } = useQuery({
    queryKey: ['dashboard-sales-stats', shopId, isActive, globalTimeframe, customDate, startDate, endDate, todayKey],
    queryFn: fetchSalesStats,
    placeholderData: keepPreviousData,
    staleTime: STALE_TIME_5MIN,
    enabled: isActive,
    refetchOnWindowFocus: true,
  });

  // Chart bars for the chosen figure and grouping (no reload when switching)
  const chart = useMemo(() => {
    const sel = salesData?.selection;
    const points = salesData?.points || [];
    if (!sel) return { buckets: [], title: '', subtitle: '' };
    const figure = chartMetric === 'profit' ? 'Profit' : 'Revenue';
    const metricKey = chartMetric === 'profit' ? 'profit' : 'rev';
    const label = (iso, withYear) => formatDateLabel(iso, withYear);
    const startMs = new Date(`${sel.start}T00:00:00`).getTime();
    const endMs = new Date(`${sel.end}T23:59:59.999`).getTime();
    const inPeriod = points.filter(p => p.t >= startMs && p.t <= endMs);
    const periodLabel = sel.kind === 'day'
      ? (sel.isToday ? 'Today' : label(sel.day, true))
      : `${label(sel.start, false)} – ${label(sel.end, true)}`;

    if (chartView === 'hours') {
      return {
        buckets: hourlyBuckets(inPeriod, metricKey),
        title: `${figure} by hour`,
        // For a range each bar is that hour's sales on all the days added together
        subtitle: sel.kind === 'day' ? periodLabel : `${periodLabel} · each bar adds up that hour across all days`,
      };
    }
    if (sel.kind === 'day') {
      return {
        buckets: dailyBuckets(points, metricKey, sel.weekStart, sel.weekEnd, sel.todayIso, sel.day),
        title: `${figure} by day`,
        subtitle: `Week of ${label(sel.weekStart, false)} – ${label(sel.weekEnd, true)}`,
      };
    }
    const days = Math.round((new Date(`${sel.end}T00:00:00`) - new Date(`${sel.start}T00:00:00`)) / 86400000) + 1;
    return {
      buckets: dailyBuckets(inPeriod, metricKey, sel.start, sel.end, sel.todayIso),
      title: `${figure} by ${days > 31 ? 'week' : 'day'}`,
      subtitle: periodLabel,
    };
  }, [salesData, chartMetric, chartView]);

  const { data: invData, isLoading: isInvLoading, error: invError } = useQuery({
    queryKey: ['dashboard-inventory-stats', shopId, isActive],
    queryFn: fetchInventoryStats,
    staleTime: STALE_TIME_5MIN,
    enabled: isActive,
    refetchOnWindowFocus: true,
  });

  // Modal state (local — only used here)
  const [activeModal, setActiveModal] = useState(null);
  // Low stock row being hovered: its batches are shown in a card ({ item, field, rect })
  const [batchHover, setBatchHover] = useState(null);
  useEffect(() => { setBatchHover(null); }, [activeModal]);
  const batchRowProps = (item, field) => (hasBatchCard(item, field) ? {
    tabIndex: 0,
    onMouseEnter: (e) => setBatchHover({ item, field, rect: e.currentTarget.getBoundingClientRect() }),
    onMouseLeave: () => setBatchHover(null),
    onFocus: (e) => setBatchHover({ item, field, rect: e.currentTarget.getBoundingClientRect() }),
    onBlur: () => setBatchHover(null),
  } : {});

  useEffect(() => {
    const handleKeyDown = (e) => {
      if (e.key === 'Escape') setActiveModal(null);
    };
    if (activeModal) {
      window.addEventListener('keydown', handleKeyDown);
      return () => window.removeEventListener('keydown', handleKeyDown);
    }
  }, [activeModal]);

  // Click-to-sort for the Profit and Dead stock tables (must run before the early returns below)
  const { sorted: sortedSalesDetails, sort: profitSort, toggleSort: toggleProfitSort, setSort: setProfitSort } = useSort(salesData?.tfSalesDetails, PROFIT_SORT);
  const { sorted: sortedDeadStock, sort: deadSort, toggleSort: toggleDeadSort, setSort: setDeadSort } = useSort(invData?.deadStockItems, DEAD_STOCK_SORT);
  // Keyboard focus moves into the breakdown window and back to the card when it closes
  const statsModalRef = useDialogFocus(Boolean(activeModal));
  // Low stock lists (store / warehouse): click-to-sort, also by how far below the minimum
  const isLowModal = activeModal === 'low-store' || activeModal === 'low-warehouse';
  const lowIsStore = activeModal !== 'low-warehouse';
  const lowSource = lowIsStore ? invData?.lowStoreItems : invData?.lowWarehouseItems;
  const lowAccessors = useMemo(() => {
    const qty = (i) => Number(lowIsStore ? i.stock_store : i.stock_warehouse) || 0;
    const min = (i) => Number(lowIsStore ? (i.min_quantity_store ?? 10) : (i.min_quantity_warehouse ?? 50)) || 0;
    return {
      barcode: { get: (i) => String(i.barcode || ''), textual: true },
      name: { get: (i) => i.name || '', textual: true },
      category: DEAD_STOCK_SORT.category,
      qty,
      shortfall: (i) => min(i) - qty(i),
    };
  }, [lowIsStore]);
  const { sorted: sortedLow, sort: lowSort, toggleSort: toggleLowSort, setSort: setLowSort } = useSort(lowSource, lowAccessors, LOW_STOCK_SORT);

  // Stock lists (low stock, dead stock): narrow down by category / sub-category
  const [stockCat, setStockCat] = useState('');
  const [stockFiltersOpen, setStockFiltersOpen] = useState(false); // phones only: laptops always show them
  const [stockSub, setStockSub] = useState('');
  const stockListItems = isLowModal ? lowSource : invData?.deadStockItems;
  const stockCategories = useMemo(() => {
    const cats = new Map();
    (stockListItems || []).forEach(i => {
      const c = i.category || '';
      if (!cats.has(c)) cats.set(c, new Set());
      if (i.sub_category) cats.get(c).add(i.sub_category);
    });
    return cats;
  }, [stockListItems]);
  const stockSubOptions = useMemo(() => {
    const subs = new Set();
    stockCategories.forEach((set, cat) => { if (!stockCat || cat === stockCat) set.forEach(sc => subs.add(sc)); });
    return [...subs].sort((a, b) => a.localeCompare(b));
  }, [stockCategories, stockCat]);
  // A choice that is no longer in the data (e.g. after a refresh) counts as "All", so the
  // dropdown and the list always agree
  const activeStockCat = stockCat && stockCategories.has(stockCat) ? stockCat : '';
  const activeStockSub = stockSub && stockSubOptions.includes(stockSub) ? stockSub : '';
  const inStockFilter = useCallback((i) =>
    (!activeStockCat || (i.category || '') === activeStockCat) && (!activeStockSub || i.sub_category === activeStockSub), [activeStockCat, activeStockSub]);
  const filteredDeadStock = useMemo(() => sortedDeadStock.filter(inStockFilter), [sortedDeadStock, inStockFilter]);
  const filteredLowStock = useMemo(() => sortedLow.filter(inStockFilter), [sortedLow, inStockFilter]);
  const openStockList = (kind) => { setStockCat(''); setStockSub(''); setLowSort(LOW_STOCK_SORT); setActiveModal(kind); };
  const filteredDeadValue = filteredDeadStock.reduce((s, i) => s + (Number(i.deadValue) || 0), 0);

  if ((!salesData && isSalesLoading) || (!invData && isInvLoading)) {
    return (
      <div className="h-full flex flex-col items-center justify-center min-h-[300px]">
        <PageLoader text="Loading dashboard…" />
      </div>
    );
  }

  if (salesError || invError) {
    return (
      <div className="h-full flex items-center justify-center min-h-[300px]">
        <p className="text-sm font-semibold text-[var(--color-error)]">Failed to load dashboard stats. Please try again.</p>
      </div>
    );
  }

  const tfTrueRevenue = salesData?.tfTrueRevenue ?? 0;
  const tfScrews = salesData?.tfScrews ?? 0;
  const tfGrossProfit = salesData?.tfGrossProfit ?? 0;
  const tfExpenses = salesData?.tfExpenses ?? 0;
  const tfTotalCost = salesData?.tfTotalCost ?? 0;
  const tfTotalDiscount = salesData?.tfTotalDiscount ?? 0;
  const tfCash = salesData?.tfCash ?? 0;
  const tfUpi = salesData?.tfUpi ?? 0;
  const tfSalesDetails = salesData?.tfSalesDetails ?? [];
  const topProducts = salesData?.topProducts ?? [];

  const lowStoreItems = invData?.lowStoreItems ?? [];
  const lowWarehouseItems = invData?.lowWarehouseItems ?? [];
  const deadStockItems = invData?.deadStockItems ?? [];
  const deadStockValue = invData?.deadStockValue ?? 0;
  const totalInventoryValue = invData?.totalInventoryValue ?? 0;
  const warehouseCapital = invData?.warehouseCapital ?? 0;
  const storeCapital = invData?.storeCapital ?? 0;
  const failedSyncs = invData?.failedSyncs ?? [];
  const comparison = salesData?.comparison;
  // One type size for the amounts that sit side by side (see StatCard)
  const stockRowSize = Math.max(...[deadStockValue, totalInventoryValue].map(v => `₹${formatINR(v, 2)}`.length));

  return (
    <div className="flex flex-col relative lg:flex-1 lg:min-h-0">
      <div className="flex flex-wrap justify-between items-center mb-3 lg:mb-4 shrink-0 gap-x-3 gap-y-2">
        <PageTitleReset
          title="Overview"
          onReset={handleResetStats}
          canReset={globalTimeframe !== 'today'}
          tooltip="Reset overview timeframe to Today"
        />
        <div className="flex items-center gap-2.5 flex-wrap">
          <DashboardDateFilter
            timeframe={globalTimeframe}
            setTimeframe={setGlobalTimeframe}
            customDate={customDate}
            setCustomDate={setCustomDate}
            startDate={startDate}
            setStartDate={setStartDate}
            endDate={endDate}
            setEndDate={setEndDate}
          />
        </div>
      </div>

      {failedSyncs && failedSyncs.length > 0 && (
        <div className="mb-6 p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-4 rounded-lg bg-[var(--color-error-bg)] border border-[var(--color-error)]">
          <div className="flex items-center gap-4">
            <AlertTriangle className="w-8 h-8 text-[var(--color-error)] shrink-0" />
            <div>
              <p className="text-sm font-semibold mb-1 text-[var(--color-error)]">{failedSyncs.length} offline {failedSyncs.length === 1 ? 'transaction' : 'transactions'} failed to sync</p>
              <p className="text-xs font-medium text-[var(--text-secondary)]">These transactions encountered errors when uploading to the cloud and require manual review to resolve.</p>
            </div>
          </div>
          <button onClick={() => setActiveModal('failed-syncs')} className={buttonClass({ variant: 'danger', size: 'md' })}>
            Review Issues
          </button>
        </div>
      )}

      {/* ROW 1: how the day is going, biggest first, then how the money came in */}
      <div className="grid grid-cols-2 lg:grid-cols-3 gap-3 lg:gap-4 mb-3 lg:mb-4 shrink-0">
        <StatCard hero title="Revenue" value={signedINR(tfTrueRevenue)}>
          <DayChange figure={comparison?.rev} isToday={comparison?.isToday} />
          {tfScrews > 0 && (
            <p className="text-2xs mt-0.5 truncate text-[var(--text-tertiary)] tabular-nums" title="Screws are counted in Cash/UPI received but not in Revenue or Profit">
              + ₹{formatINR(tfScrews, 0)} screws
            </p>
          )}
        </StatCard>
        <StatCard
          hero
          title="Profit"
          value={signedINR(tfGrossProfit)}
          accentColor={profitColor(tfGrossProfit)}
          onClick={() => setActiveModal('profit')}
          clickLabel="View profit details"
        >
          <DayChange figure={comparison?.profit} isToday={comparison?.isToday} />
        </StatCard>
        <dl className="col-span-2 lg:col-span-1 px-3 sm:px-4 py-1.5 rounded-lg border border-[var(--border-light)] bg-[var(--bg-secondary)] flex flex-col justify-center divide-y divide-[var(--border-light)]">
          {[['Cash received', tfCash], ['UPI received', tfUpi], ['Discount given', tfTotalDiscount || 0]].map(([label, amount]) => (
            <div key={label} className="py-2 lg:py-1.5 flex items-baseline justify-between gap-3">
              <dt className="text-sm text-[var(--text-secondary)]">{label}</dt>
              <dd className="text-base font-semibold tabular-nums whitespace-nowrap text-[var(--text-primary)]">₹{formatINR(amount, 2)}</dd>
            </div>
          ))}
        </dl>
      </div>

      {/* ROW 2: stock. Phones show it before the chart, so low stock is seen without much scrolling */}
      <section aria-label="Stock" className="mb-3 lg:mb-0 lg:order-1 shrink-0">
      <div className={`grid grid-cols-2 ${isWarehouseDisabled ? 'md:grid-cols-3' : 'lg:grid-cols-[1fr_1fr_1.1fr_1.7fr]'} gap-3 lg:gap-4`}>
        <StatCard
          title={isWarehouseDisabled ? "Low Stock" : "Store Low Stock"}
          sizeFor={stockRowSize}
          value={lowStoreItems.length}
          onClick={() => openStockList('low-store')}
          clickLabel="View low stock items"
        />
        {!isWarehouseDisabled && (
          <StatCard
            title="Warehouse Low Stock"
            sizeFor={stockRowSize}
            value={lowWarehouseItems.length}
            onClick={() => openStockList('low-warehouse')}
            clickLabel="View warehouse low stock"
          />
        )}
        <StatCard
          title="Dead Stock Value"
          sizeFor={stockRowSize}
          value={`₹${formatINR(deadStockValue, 2)}`}
          onClick={() => openStockList('dead-stock')}
          clickLabel="View dead stock items"
        />
        {isWarehouseDisabled ? (
          // Without a warehouse, all stock is in the store, so asset value and stock capital are the same figure
          <StatCard className="max-md:col-span-2" title="Stock Capital" sizeFor={stockRowSize} value={`₹${formatINR(totalInventoryValue, 2)}`} />
        ) : (
          <StatCard title="Total Asset Value" sizeFor={stockRowSize} value={`₹${formatINR(totalInventoryValue, 2)}`}>
            <dl className="mt-1.5 text-xs tabular-nums flex flex-wrap gap-x-4 gap-y-0.5 text-[var(--text-secondary)]">
              {[['Warehouse', warehouseCapital], ['Store', storeCapital]].map(([label, amount]) => (
                <div key={label} className="flex gap-1.5">
                  <dt>{label}</dt>
                  <dd className="font-semibold text-[var(--text-primary)]">₹{formatINR(amount, 0)}</dd>
                </div>
              ))}
            </dl>
          </StatCard>
        )}
      </div>
      </section>

      {/* ROW 3: TRENDS & LEADERBOARD */}
      <div className="grid grid-cols-1 lg:grid-cols-3 lg:grid-rows-1 gap-3 lg:gap-4 mb-3 lg:mb-4 shrink-0 lg:shrink lg:flex-1 lg:min-h-[210px] min-w-0">
        <SalesTrendChart
          buckets={chart.buckets}
          title={chart.title}
          subtitle={chart.subtitle}
          isLoading={isSalesLoading}
          metric={chartMetric}
          setMetric={setChartMetric}
          view={chartView}
          setView={setChartView}
        />
        <TopProductsList products={topProducts} />
      </div>

      {/* MODALS */}
      {activeModal && batchHover && <BatchHoverCard {...batchHover} />}
      {activeModal && createPortal(
        <div
          className="fixed inset-0 flex items-center justify-center z-(--z-panel) p-0 md:p-8 bg-[var(--overlay-bg)] animate-fade-in"
          onClick={() => setActiveModal(null)}
          role="presentation"
        >
          <div
            ref={statsModalRef}
            tabIndex={-1}
            role="dialog"
            aria-modal="true"
            aria-labelledby="stats-modal-title"
            className="outline-none w-full max-w-4xl flex flex-col max-md:max-w-none max-md:h-full max-md:border-0 md:h-[70vh] md:supports-[height:100dvh]:h-[70dvh] md:max-h-[620px] md:rounded-2xl overflow-hidden shadow-2xl border border-[var(--border-light)] animate-scale-in sm:my-auto bg-[var(--bg-secondary)]"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-3 px-5 py-3.5 short:py-2 max-md:pt-[max(0.875rem,env(safe-area-inset-top))] shrink-0 border-b border-[var(--border-light)]">
              <div className="min-w-0">
                <h3 id="stats-modal-title" className="text-base font-semibold text-[var(--text-primary)] break-words">
                  {activeModal === 'profit' && 'Profit & Sales Breakdown'}
                  {activeModal === 'low-store' && (isWarehouseDisabled ? 'Low Stock' : 'Store Low Stock')}
                  {activeModal === 'low-warehouse' && 'Warehouse Low Stock'}
                  {activeModal === 'dead-stock' && `Dead Stock`}
                  {activeModal === 'failed-syncs' && 'Failed Offline Transactions'}
                </h3>
              </div>
              <ModalCloseButton onClick={() => setActiveModal(null)} />
            </div>

            <div className="flex-1 min-h-0 flex flex-col overflow-hidden">
              {activeModal === 'profit' && (
                <>
                  <div className="grid grid-cols-3 p-3 sm:p-4 shrink-0 text-center border-b border-b-[var(--border-medium)]" style={{ backgroundColor: isLoss(tfGrossProfit) ? 'var(--color-error-bg)' : 'var(--color-success-bg)' }}>
                    <div className="pr-1 sm:pr-2 border-r border-r-[var(--border-medium)]">
                      <p className="text-2xs sm:text-xs font-bold uppercase mb-0.5 sm:mb-1 truncate text-[var(--text-secondary)]">Total Cost</p>
                      <p className="text-sm sm:text-xl font-medium tabular-nums text-[var(--text-primary)]">₹{formatINR(tfTotalCost, 2)}</p>
                    </div>
                    <div className="px-1 sm:px-2 border-r border-r-[var(--border-medium)]">
                      <p className="text-2xs sm:text-xs font-bold uppercase mb-0.5 sm:mb-1 truncate text-[var(--text-secondary)]">Total Sold</p>
                      <p className="text-sm sm:text-xl font-medium tabular-nums text-[var(--text-primary)]">{signedINR(tfTrueRevenue)}</p>
                    </div>
                    <div className="pl-1 sm:pl-2">
                      <p className="text-2xs sm:text-xs font-semibold uppercase mb-0.5 sm:mb-1 truncate" style={{ color: profitColor(tfGrossProfit) }}>Gross Profit</p>
                      <p className="text-sm sm:text-xl font-bold tabular-nums" style={{ color: profitColor(tfGrossProfit) }}>{signedINR(tfGrossProfit)}</p>
                    </div>
                  </div>
                  <div className="flex justify-between items-center px-3 sm:px-4 py-2 text-xs sm:text-sm shrink-0 border-b border-b-[var(--border-medium)] text-[var(--text-secondary)]">
                    <span>Expenses in this period: <strong className="tabular-nums text-[var(--text-primary)]">₹{formatINR(tfExpenses, 2)}</strong></span>
                    <span>Profit after expenses: <strong className="tabular-nums whitespace-nowrap" style={{ color: profitColor(tfGrossProfit - tfExpenses) }}>{signedINR(tfGrossProfit - tfExpenses)}</strong></span>
                  </div>
                  <div className="flex-1 min-h-0 overflow-y-auto w-full modal-scroll">
                    {/* MOBILE PROFIT CARD LIST */}
                    <div className="max-md:grid tablet:grid-cols-2 tablet:[&>*:only-child]:col-span-2 gap-2 md:hidden p-2.5">
                      {tfSalesDetails.length > 1 && (
                        <SortControl
                          className="tablet:col-span-2"
                          options={PROFIT_SORT_OPTIONS}
                          sort={profitSort}
                          onChange={setProfitSort}
                          defaultLabel="Default order"
                        />
                      )}
                      {tfSalesDetails.length === 0 ? (
                        <div className="h-48 flex items-center justify-center text-sm font-medium text-[var(--text-tertiary)]">
                          No sales recorded.
                        </div>
                      ) : (
                        sortedSalesDetails.map((item, idx) => (
                          <div key={idx} className="p-3 bg-[var(--bg-primary)] rounded-lg border border-[var(--border-light)] shadow-sm space-y-2">
                            <div className="flex items-start justify-between gap-2">
                              <span className="font-semibold text-sm text-[var(--text-primary)] leading-tight">{item.name}</span>
                              <span className={`shrink-0 whitespace-nowrap text-xs font-bold tabular-nums px-2 py-0.5 rounded-md border ${isLoss(item.lineProfit) ? 'text-[var(--color-error)] bg-[var(--color-error-bg)] border-[var(--color-error-border)]' : 'text-[var(--color-success)] bg-[var(--color-success-bg)] border-[var(--color-success-border)]'}`}>
                                {isLoss(item.lineProfit) ? '' : '+'}{signedINR(item.lineProfit)}
                              </span>
                            </div>
                            <div className="grid grid-cols-3 gap-2 pt-2 border-t border-[var(--border-medium)] text-center text-xs">
                              <div className="bg-[var(--bg-tertiary)]/50 p-1.5 rounded-md">
                                <span className="text-2xs text-[var(--text-secondary)] uppercase block">Qty</span>
                                <span className="font-semibold text-[var(--text-primary)] tabular-nums">{item.qty} {unitText(item.unit)}</span>
                              </div>
                              <div className="bg-[var(--bg-tertiary)]/50 p-1.5 rounded-md">
                                <span className="text-2xs text-[var(--text-secondary)] uppercase block">Cost</span>
                                <span className="font-semibold text-[var(--text-secondary)] tabular-nums">₹{formatINR(item.lineCost, 2)}</span>
                              </div>
                              <div className="bg-[var(--bg-tertiary)]/50 p-1.5 rounded-md">
                                <span className="text-2xs text-[var(--text-secondary)] uppercase block">Sold For</span>
                                <span className="font-semibold text-[var(--text-primary)] tabular-nums">₹{formatINR(item.lineRev, 2)}</span>
                              </div>
                            </div>
                          </div>
                        ))
                      )}
                    </div>

                    {/* DESKTOP PROFIT TABLE */}
                    <table className="hidden md:table w-full text-center border-collapse">
                      <thead className="sticky top-0 z-20 shadow-sm" style={{ backgroundColor: 'var(--bg-tertiary)', borderBottom: '1px solid var(--border-medium)' }}>
                        <tr className="h-10 text-2xs font-semibold uppercase tracking-wider" style={{ color: 'var(--text-secondary)' }}>
                          <SortTh label="Item Sold" sortKey="name" sort={profitSort} onSort={toggleProfitSort} className="p-3" style={{ borderRight: '1px solid var(--border-medium)' }} />
                          <SortTh label="Total Qty" sortKey="qty" sort={profitSort} onSort={toggleProfitSort} className="p-3 text-center" style={{ borderRight: '1px solid var(--border-medium)' }} />
                          <SortTh label="Total Cost" sortKey="cost" sort={profitSort} onSort={toggleProfitSort} className="p-3 text-center" style={{ borderRight: '1px solid var(--border-medium)' }} />
                          <SortTh label="Total Sold For" sortKey="revenue" sort={profitSort} onSort={toggleProfitSort} className="p-3 text-center" style={{ borderRight: '1px solid var(--border-medium)' }} />
                          <SortTh label="Profit Generated" sortKey="profit" sort={profitSort} onSort={toggleProfitSort} className="p-3 text-center" />
                        </tr>
                      </thead>
                      <tbody>
                        {tfSalesDetails.length === 0 ? (
                          <tr style={{ border: 'none', borderBottom: 'none' }} className="border-none hover:bg-transparent">
                            <td colSpan="5" className="h-64 align-middle text-center text-sm font-medium border-none" style={{ color: 'var(--text-tertiary)', border: 'none' }}>
                              No sales recorded.
                            </td>
                          </tr>
                        ) : sortedSalesDetails.map((item, idx) => (
                          <tr key={idx} className="hover:bg-[var(--bg-hover)] transition-colors" style={{ borderBottom: '1px solid var(--border-medium)' }}>
                            <td className="p-3 text-sm font-medium" style={{ color: 'var(--text-primary)', borderRight: '1px solid var(--border-medium)' }}>{item.name}</td>
                            <td className="p-3 text-sm text-center tabular-nums" style={{ borderRight: '1px solid var(--border-medium)' }}>{item.qty} {unitText(item.unit)}</td>
                            <td className="p-3 text-sm text-center tabular-nums" style={{ borderRight: '1px solid var(--border-medium)' }}>₹{formatINR(item.lineCost, 2)}</td>
                            <td className="p-3 text-sm text-center tabular-nums" style={{ borderRight: '1px solid var(--border-medium)' }}>₹{formatINR(item.lineRev, 2)}</td>
                            <td className="p-3 text-sm text-center font-bold tabular-nums" style={{ color: profitColor(item.lineProfit) }}>{signedINR(item.lineProfit)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </>
              )}

              {((activeModal === 'dead-stock' && deadStockItems.length > 0) || (isLowModal && (lowSource || []).length > 0)) && (() => {
                // Narrow down by category / sub-category, and choose the order (also on phones,
                // where the list has no column headers to click)
                const isDead = activeModal === 'dead-stock';
                const listName = isDead ? 'dead stock' : 'low stock';
                const sortState = isDead ? deadSort : lowSort;
                const setSortState = isDead ? setDeadSort : setLowSort;
                const options = isDead ? [
                  { key: 'value', label: 'Capital tied up' },
                  { key: 'qty', label: 'Locked qty' },
                  { key: 'name', label: 'Name', textual: true },
                  { key: 'category', label: 'Category', textual: true },
                  { key: 'barcode', label: 'Barcode', textual: true },
                ] : [
                  { key: 'qty', label: 'Current qty', dir: 'asc' },
                  { key: 'shortfall', label: 'Below minimum by' },
                  { key: 'name', label: 'Name', textual: true },
                  { key: 'category', label: 'Category', textual: true },
                  { key: 'barcode', label: 'Barcode', textual: true },
                ];
                const defaultSort = isDead ? { key: 'value', dir: 'desc' } : LOW_STOCK_SORT;
                const current = sortState.key ? sortState : defaultSort;
                const shown = isDead ? filteredDeadStock : filteredLowStock;
                return (
                <div className="shrink-0 p-2.5 md:px-4 md:py-3 grid grid-cols-2 items-center md:flex md:items-center gap-2 border-b border-[var(--border-medium)]">
                  <select
                    value={activeStockCat}
                    onChange={(e) => { setStockCat(e.target.value); setStockSub(''); }}
                    className={`${stockFiltersOpen ? '' : 'max-md:hidden'} max-sm:col-span-2 w-full md:w-52 h-11 md:h-10 pl-3 pr-8 text-sm focus:outline-none rounded-md cursor-pointer truncate`}
                    style={{ border: '1px solid var(--border-input)', backgroundColor: 'var(--bg-input)', color: 'var(--text-primary)' }}
                    aria-label={`Filter ${listName} by category`}
                  >
                    <option value="">All Categories</option>
                    {[...stockCategories.keys()].sort((a, b) => a.localeCompare(b)).map(c => (
                      <option key={c || '_none'} value={c}>{c || 'No category'}</option>
                    ))}
                  </select>
                  <select
                    value={activeStockSub}
                    onChange={(e) => setStockSub(e.target.value)}
                    disabled={stockSubOptions.length === 0}
                    className={`${stockFiltersOpen ? '' : 'max-md:hidden'} max-sm:col-span-2 w-full md:w-52 h-11 md:h-10 pl-3 pr-8 text-sm focus:outline-none rounded-md cursor-pointer truncate disabled:opacity-50`}
                    style={{ border: '1px solid var(--border-input)', backgroundColor: 'var(--bg-input)', color: 'var(--text-primary)' }}
                    aria-label={`Filter ${listName} by sub-category`}
                  >
                    <option value="">All Sub-categories</option>
                    {stockSubOptions.map(sc => <option key={sc} value={sc}>{sc}</option>)}
                  </select>
                  <SortControl
                    options={options}
                    sort={current}
                    onChange={setSortState}
                    label="Sort"
                    className={`${stockFiltersOpen ? '' : 'max-md:hidden'} col-span-2 w-full md:w-80`}
                  />
                  <span className="max-md:order-first md:ml-auto text-sm md:text-xs font-semibold text-[var(--text-secondary)] tabular-nums">
                    {shown.length} {shown.length === 1 ? 'item' : 'items'}{isDead ? ` • ₹${formatINR(filteredDeadValue, 2)}` : ''}
                  </span>
                  <FilterToggle className="max-md:order-first justify-self-end" open={stockFiltersOpen} onToggle={() => setStockFiltersOpen(v => !v)} count={(activeStockCat ? 1 : 0) + (activeStockSub ? 1 : 0)} />
                </div>
                );
              })()}

              {(activeModal === 'low-store' || activeModal === 'low-warehouse' || activeModal === 'dead-stock') && (
                <div className="flex-1 min-h-0 overflow-y-auto w-full modal-scroll" onScroll={() => batchHover && setBatchHover(null)}>
                  {/* MOBILE STOCK CARD VIEW */}
                  <div className="max-md:grid tablet:grid-cols-2 tablet:[&>*:only-child]:col-span-2 gap-2 md:hidden p-2.5">
                    {activeModal === 'low-store' && lowStoreItems.length === 0 && (
                      <div className="h-48 flex items-center justify-center text-sm font-semibold text-[var(--color-success)]">
                        Nothing in low stock.
                      </div>
                    )}
                    {activeModal === 'low-store' && lowStoreItems.length > 0 && filteredLowStock.length === 0 && (
                      <div className="h-32 flex items-center justify-center text-sm text-[var(--text-tertiary)] text-center px-4">No low stock in this category</div>
                    )}
                    {activeModal === 'low-store' && filteredLowStock.map(item => (
                      <div key={item.barcode} className="p-3 bg-[var(--bg-primary)] rounded-lg border border-[var(--border-light)] shadow-sm space-y-2">
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0">
                            <span className="font-semibold text-sm text-[var(--text-primary)] leading-tight block">{item.name}</span>
                            {(item.category || item.sub_category) && (
                              <span className="text-xs text-[var(--text-secondary)]">{[item.category, item.sub_category].filter(Boolean).join(' › ')}</span>
                            )}
                          </div>
                          <span className="text-xs font-mono text-[var(--color-accent)] bg-[var(--bg-tertiary)] px-2 py-0.5 rounded-md border border-[var(--border-medium)]">
                            {item.barcode}
                          </span>
                        </div>
                        <div className="grid grid-cols-2 gap-2 pt-2 border-t border-[var(--border-medium)] text-center text-xs">
                          <div className="bg-[var(--bg-tertiary)]/50 p-1.5 rounded-md">
                            <span className="text-2xs text-[var(--text-secondary)] uppercase block">Min Alert</span>
                            <span className="font-bold text-[var(--text-tertiary)] tabular-nums">{item.min_quantity_store ?? STORE_LOW_STOCK_THRESHOLD} {stockUnit(item.unit)}</span>
                          </div>
                          <div className="bg-[var(--color-error-bg)] border border-[var(--color-error-border)] p-1.5 rounded-md">
                            <span className="text-2xs text-[var(--color-error)] uppercase block font-semibold">Current Stock</span>
                            <span className="font-bold text-[var(--color-error)] tabular-nums">{item.stock_store} {stockUnit(item.unit)}</span>
                          </div>
                        </div>
                        <BatchStockList item={item} field="stock_store" />
                      </div>
                    ))}

                    {activeModal === 'low-warehouse' && lowWarehouseItems.length === 0 && (
                      <div className="h-48 flex items-center justify-center text-sm font-semibold text-[var(--color-success)]">
                        Nothing in low stock.
                      </div>
                    )}
                    {activeModal === 'low-warehouse' && lowWarehouseItems.length > 0 && filteredLowStock.length === 0 && (
                      <div className="h-32 flex items-center justify-center text-sm text-[var(--text-tertiary)] text-center px-4">No low stock in this category</div>
                    )}
                    {activeModal === 'low-warehouse' && filteredLowStock.map(item => (
                      <div key={item.barcode} className="p-3 bg-[var(--bg-primary)] rounded-lg border border-[var(--border-light)] shadow-sm space-y-2">
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0">
                            <span className="font-semibold text-sm text-[var(--text-primary)] leading-tight block">{item.name}</span>
                            {(item.category || item.sub_category) && (
                              <span className="text-xs text-[var(--text-secondary)]">{[item.category, item.sub_category].filter(Boolean).join(' › ')}</span>
                            )}
                          </div>
                          <span className="text-xs font-mono text-[var(--color-accent)] bg-[var(--bg-tertiary)] px-2 py-0.5 rounded-md border border-[var(--border-medium)]">
                            {item.barcode}
                          </span>
                        </div>
                        <div className="grid grid-cols-2 gap-2 pt-2 border-t border-[var(--border-medium)] text-center text-xs">
                          <div className="bg-[var(--bg-tertiary)]/50 p-1.5 rounded-md">
                            <span className="text-2xs text-[var(--text-secondary)] uppercase block">Min Alert</span>
                            <span className="font-bold text-[var(--text-tertiary)] tabular-nums">{item.min_quantity_warehouse ?? WAREHOUSE_LOW_STOCK_THRESHOLD} {stockUnit(item.unit)}</span>
                          </div>
                          <div className="bg-[var(--color-error-bg)] border border-[var(--color-error-border)] p-1.5 rounded-md">
                            <span className="text-2xs text-[var(--color-error)] uppercase block font-semibold">In Warehouse</span>
                            <span className="font-bold text-[var(--color-error)] tabular-nums">{item.stock_warehouse} {stockUnit(item.unit)}</span>
                          </div>
                        </div>
                        <BatchStockList item={item} field="stock_warehouse" />
                      </div>
                    ))}

                    {activeModal === 'dead-stock' && deadStockItems.length === 0 && (
                      <div className="h-48 flex items-center justify-center text-sm font-semibold text-[var(--color-success)] text-center px-4">
                        No dead stock. Every item in stock has sold in the last year.
                      </div>
                    )}
                    {activeModal === 'dead-stock' && deadStockItems.length > 0 && filteredDeadStock.length === 0 && (
                      <div className="h-32 flex items-center justify-center text-sm text-[var(--text-tertiary)] text-center px-4">No dead stock in this category</div>
                    )}
                    {activeModal === 'dead-stock' && filteredDeadStock.map(item => (
                      <div key={item.barcode} className="p-3 bg-[var(--bg-primary)] rounded-lg border border-[var(--border-light)] shadow-sm space-y-2">
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0">
                            <span className="font-semibold text-sm text-[var(--text-primary)] leading-tight block">{item.name}</span>
                            {(item.category || item.sub_category) && (
                              <span className="text-xs text-[var(--text-secondary)]">{[item.category, item.sub_category].filter(Boolean).join(' › ')}</span>
                            )}
                          </div>
                          <span className="text-xs font-mono text-[var(--color-accent)] bg-[var(--bg-tertiary)] px-2 py-0.5 rounded-md border border-[var(--border-medium)]">
                            {item.barcode}
                          </span>
                        </div>
                        <div className="grid grid-cols-2 gap-2 pt-2 border-t border-[var(--border-medium)] text-center text-xs">
                          <div className="bg-[var(--bg-tertiary)]/50 p-1.5 rounded-md">
                            <span className="text-2xs text-[var(--text-secondary)] uppercase block">Locked Qty</span>
                            <span className="font-bold text-[var(--color-warning)] tabular-nums">{item.totalQty}</span>
                          </div>
                          <div className="bg-[var(--color-error-bg)] border border-[var(--color-error-border)] p-1.5 rounded-md">
                            <span className="text-2xs text-[var(--color-error)] block font-semibold">Capital Tied Up</span>
                            <span className="font-bold text-[var(--color-error)] tabular-nums">₹{formatINR(item.deadValue, 2)}</span>
                          </div>
                        </div>
                      </div>
                    ))}
                  </div>

                  {/* DESKTOP STOCK TABLE */}
                  <table className="hidden md:table w-full text-center border-collapse">
                    <thead className="sticky top-0 z-20 shadow-sm" style={{ backgroundColor: 'var(--bg-tertiary)', borderBottom: '1px solid var(--border-medium)' }}>
                      <tr className="h-10 text-2xs font-semibold uppercase tracking-wider" style={{ color: 'var(--text-secondary)' }}>
                        {activeModal === 'dead-stock' ? (
                          <>
                            <SortTh label="Barcode" sortKey="barcode" sort={deadSort} onSort={toggleDeadSort} className="p-3 w-32" style={{ borderRight: '1px solid var(--border-medium)' }} />
                            <SortTh label="Item Name" sortKey="name" sort={deadSort} onSort={toggleDeadSort} className="p-3" style={{ borderRight: '1px solid var(--border-medium)' }} />
                          </>
                        ) : (
                          <>
                            <SortTh label="Barcode" sortKey="barcode" sort={lowSort} onSort={toggleLowSort} className="p-3 w-32" style={{ borderRight: '1px solid var(--border-medium)' }} />
                            <SortTh label="Item Name" sortKey="name" sort={lowSort} onSort={toggleLowSort} className="p-3" style={{ borderRight: '1px solid var(--border-medium)' }} />
                          </>
                        )}
                        {activeModal === 'dead-stock' ? (
                          <>
                            <SortTh label="Locked Qty" sortKey="qty" sort={deadSort} onSort={toggleDeadSort} className="p-3 text-center w-32" style={{ borderRight: '1px solid var(--border-medium)' }} />
                            <SortTh label="Capital Tied Up" sortKey="value" sort={deadSort} onSort={toggleDeadSort} className="p-3 text-center whitespace-nowrap" />
                          </>
                        ) : (
                          <>
                            <th className="p-3 text-center w-32" style={{ borderRight: '1px solid var(--border-medium)' }}>Min Qty</th>
                            <SortTh label="Current Qty" sortKey="qty" sort={lowSort} onSort={toggleLowSort} className="p-3 text-center w-32" />
                          </>
                        )}
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[var(--border-medium)]">
                      {activeModal === 'low-store' && lowStoreItems.length === 0 && (
                        <tr style={{ border: 'none', borderBottom: 'none' }} className="border-none hover:bg-transparent">
                          <td colSpan="4" className="h-64 align-middle text-center text-sm font-semibold border-none" style={{ color: 'var(--color-success)', border: 'none' }}>
                            Nothing in low stock.
                          </td>
                        </tr>
                      )}
                      {activeModal === 'low-store' && lowStoreItems.length > 0 && filteredLowStock.length === 0 && (
                        <tr className="border-none hover:bg-transparent">
                          <td colSpan="4" className="h-40 align-middle text-center text-sm text-[var(--text-tertiary)]">No low stock in this category</td>
                        </tr>
                      )}
                      {activeModal === 'low-store' && filteredLowStock.map(item => (
                        <tr key={item.barcode} {...batchRowProps(item, 'stock_store')} className="hover:bg-[var(--bg-hover)] transition-colors outline-none focus-visible:bg-[var(--bg-hover)]" style={{ borderBottom: '1px solid var(--border-medium)' }}>
                          <td className="font-mono p-3 text-sm font-semibold" style={{ color: 'var(--color-accent)', borderRight: '1px solid var(--border-medium)' }}>{item.barcode}</td>
                          <td className="p-3 text-sm font-medium" style={{ color: 'var(--text-primary)', borderRight: '1px solid var(--border-medium)' }}>
                            {item.name}
                            {(item.category || item.sub_category) && (
                              <span className="block text-xs font-normal text-[var(--text-secondary)]">{[item.category, item.sub_category].filter(Boolean).join(' › ')}</span>
                            )}
                          </td>
                          <td className="p-3 text-sm text-center font-bold tabular-nums" style={{ color: 'var(--text-tertiary)', borderRight: '1px solid var(--border-medium)' }}>{item.min_quantity_store ?? STORE_LOW_STOCK_THRESHOLD} {stockUnit(item.unit)}</td>
                          <td className="p-3 text-sm text-center font-bold tabular-nums" style={{ color: 'var(--color-error)' }}>
                            {item.stock_store} {stockUnit(item.unit)}
                            {hasBatchBreakdown(item, 'stock_store') && (
                              <span className="block text-2xs font-medium text-[var(--text-tertiary)] cursor-help tabular-nums">{stockBatches(item, 'stock_store').length} batches</span>
                            )}
                          </td>
                        </tr>
                      ))}
                      {activeModal === 'low-warehouse' && lowWarehouseItems.length === 0 && (
                        <tr style={{ border: 'none', borderBottom: 'none' }} className="border-none hover:bg-transparent">
                          <td colSpan="4" className="h-64 align-middle text-center text-sm font-semibold border-none" style={{ color: 'var(--color-success)', border: 'none' }}>
                            Nothing in low stock.
                          </td>
                        </tr>
                      )}
                      {activeModal === 'low-warehouse' && lowWarehouseItems.length > 0 && filteredLowStock.length === 0 && (
                        <tr className="border-none hover:bg-transparent">
                          <td colSpan="4" className="h-40 align-middle text-center text-sm text-[var(--text-tertiary)]">No low stock in this category</td>
                        </tr>
                      )}
                      {activeModal === 'low-warehouse' && filteredLowStock.map(item => (
                        <tr key={item.barcode} {...batchRowProps(item, 'stock_warehouse')} className="hover:bg-[var(--bg-hover)] transition-colors outline-none focus-visible:bg-[var(--bg-hover)]" style={{ borderBottom: '1px solid var(--border-medium)' }}>
                          <td className="font-mono p-3 text-sm font-semibold" style={{ color: 'var(--color-accent)', borderRight: '1px solid var(--border-medium)' }}>{item.barcode}</td>
                          <td className="p-3 text-sm font-medium" style={{ color: 'var(--text-primary)', borderRight: '1px solid var(--border-medium)' }}>
                            {item.name}
                            {(item.category || item.sub_category) && (
                              <span className="block text-xs font-normal text-[var(--text-secondary)]">{[item.category, item.sub_category].filter(Boolean).join(' › ')}</span>
                            )}
                          </td>
                          <td className="p-3 text-sm text-center font-bold tabular-nums" style={{ color: 'var(--text-tertiary)', borderRight: '1px solid var(--border-medium)' }}>{item.min_quantity_warehouse ?? WAREHOUSE_LOW_STOCK_THRESHOLD} {stockUnit(item.unit)}</td>
                          <td className="p-3 text-sm text-center font-bold tabular-nums" style={{ color: 'var(--color-error)' }}>
                            {item.stock_warehouse} {stockUnit(item.unit)}
                            {hasBatchBreakdown(item, 'stock_warehouse') && (
                              <span className="block text-2xs font-medium text-[var(--text-tertiary)] cursor-help tabular-nums">{stockBatches(item, 'stock_warehouse').length} batches</span>
                            )}
                          </td>
                        </tr>
                      ))}
                      {activeModal === 'dead-stock' && deadStockItems.length === 0 && (
                        <tr style={{ border: 'none', borderBottom: 'none' }} className="border-none hover:bg-transparent">
                          <td colSpan="4" className="h-64 align-middle text-center text-sm font-semibold border-none" style={{ color: 'var(--color-success)', border: 'none' }}>
                            No dead stock. Every item in stock has sold in the last year.
                          </td>
                        </tr>
                      )}
                      {activeModal === 'dead-stock' && deadStockItems.length > 0 && filteredDeadStock.length === 0 && (
                        <tr className="border-none hover:bg-transparent">
                          <td colSpan="4" className="h-40 align-middle text-center text-sm text-[var(--text-tertiary)]">No dead stock in this category</td>
                        </tr>
                      )}
                      {activeModal === 'dead-stock' && filteredDeadStock.map(item => (
                        <tr key={item.barcode} className="hover:bg-[var(--bg-hover)] transition-colors" style={{ borderBottom: '1px solid var(--border-medium)' }}>
                          <td className="font-mono p-3 text-sm font-semibold" style={{ color: 'var(--color-accent)', borderRight: '1px solid var(--border-medium)' }}>{item.barcode}</td>
                          <td className="p-3 text-sm font-medium" style={{ color: 'var(--text-primary)', borderRight: '1px solid var(--border-medium)' }}>
                            {item.name}
                            {(item.category || item.sub_category) && (
                              <span className="block text-xs font-normal text-[var(--text-secondary)]">{[item.category, item.sub_category].filter(Boolean).join(' › ')}</span>
                            )}
                          </td>
                          <td className="p-3 text-sm text-center font-semibold tabular-nums" style={{ color: 'var(--text-primary)', borderRight: '1px solid var(--border-medium)' }}>{item.totalQty}</td>
                          <td className="p-3 text-sm text-center font-bold tabular-nums" style={{ color: 'var(--text-primary)' }}>₹{formatINR(item.deadValue, 2)}</td>
                        </tr>
                      ))}
                    </tbody>
                    {activeModal === 'dead-stock' && deadStockItems.length > 0 && (
                      <tfoot className="sticky bottom-0 bg-[var(--bg-tertiary)] border-t border-t-[var(--border-medium)]">
                        <tr className="h-11">
                          <td colSpan={3} className="px-3 text-right text-2xs font-semibold uppercase tracking-wider" style={{ color: 'var(--text-secondary)', borderRight: '1px solid var(--border-medium)' }}>
                            Total ({filteredDeadStock.length} {filteredDeadStock.length === 1 ? 'item' : 'items'})
                          </td>
                          <td className="px-3 text-center text-sm font-bold tabular-nums" style={{ color: 'var(--text-primary)' }}>
                            ₹{formatINR(filteredDeadValue, 2)}
                          </td>
                        </tr>
                      </tfoot>
                    )}
                  </table>
                </div>
              )}

              {activeModal === 'failed-syncs' && (
                <div className="flex-1 min-h-0 overflow-y-auto overflow-x-auto w-full modal-scroll">
                  <OwnerFailedSyncsModal failedSyncs={failedSyncs} onClose={() => setActiveModal(null)} />
                </div>
              )}
            </div>

          </div>
        </div>,
        document.body
      )}
    </div>
  );
}