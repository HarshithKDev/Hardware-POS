import { useMemo, useState, useCallback } from 'react';
import { ArrowUpDown, ChevronDown, ChevronUp } from 'lucide-react';
import Select from './Select';

const collator = new Intl.Collator('en-IN', { numeric: true, sensitivity: 'base' });

/**
 * Click-to-sort for a list that is already loaded (sorting happens in the browser only;
 * nothing is re-fetched or saved).
 *   const { sorted, sort, toggleSort } = useSort(rows, { total: r => r.total_amount }, { key: 'date', dir: 'desc' })
 * With no active key, rows keep their original order.
 */
export function useSort(rows, accessors, initial = { key: null, dir: 'desc' }) {
  const [sort, setSort] = useState(initial);
  const toggleSort = useCallback((key) => {
    setSort(prev => (prev.key === key
      ? { key, dir: prev.dir === 'asc' ? 'desc' : 'asc' }
      // numbers/dates usually wanted biggest/newest first; text A→Z first
      : { key, dir: accessors?.[key]?.textual ? 'asc' : 'desc' }));
  }, [accessors]);
  const sorted = useMemo(() => {
    const list = Array.isArray(rows) ? rows : [];
    const acc = sort.key ? accessors?.[sort.key] : null;
    const get = typeof acc === 'function' ? acc : acc?.get;
    if (!get) return list;
    const factor = sort.dir === 'asc' ? 1 : -1;
    return list
      .map((row, index) => ({ row, index, value: get(row) }))
      .sort((a, b) => {
        const av = a.value, bv = b.value;
        const aEmpty = av === null || av === undefined || av === '';
        const bEmpty = bv === null || bv === undefined || bv === '';
        if (aEmpty || bEmpty) return aEmpty && bEmpty ? a.index - b.index : aEmpty ? 1 : -1;
        const cmp = (typeof av === 'number' && typeof bv === 'number') ? av - bv : collator.compare(String(av), String(bv));
        return cmp === 0 ? a.index - b.index : cmp * factor;
      })
      .map(x => x.row);
  }, [rows, accessors, sort]);
  return { sorted, sort, toggleSort, setSort };
}

/**
 * A table header cell that sorts its column when clicked. Shows an up/down arrow for the active column
 * and sets aria-sort for screen readers. Extra props (style, className) go on the <th>.
 */
export function SortTh({ label, sortKey, sort, onSort, className = '', align = 'center', ...rest }) {
  const active = sort?.key === sortKey;
  const dir = active ? sort.dir : null;
  return (
    <th
      className={className}
      aria-sort={active ? (dir === 'asc' ? 'ascending' : 'descending') : 'none'}
      {...rest}
    >
      <button
        type="button"
        onClick={() => onSort(sortKey)}
        className={`inline-flex items-center gap-1 uppercase tracking-wider font-semibold cursor-pointer transition-colors hover:text-[var(--text-primary)] ${align === 'center' ? 'justify-center' : ''} ${active ? 'text-[var(--text-primary)]' : ''}`}
        title={`Sort by ${label}`}
      >
        <span>{label}</span>
        {dir === 'asc'
          ? <ChevronUp className="w-4 h-4 shrink-0 text-[var(--color-accent)]" aria-hidden="true" />
          : dir === 'desc'
            ? <ChevronDown className="w-4 h-4 shrink-0 text-[var(--color-accent)]" aria-hidden="true" />
            : <ArrowUpDown className="w-3.5 h-3.5 shrink-0 opacity-70" aria-hidden="true" />}
      </button>
    </th>
  );
}

/**
 * Sort picker for phones (and anywhere a list has no clickable column headers): choose what
 * to sort by, and flip between ascending and descending with the button next to it.
 *   <SortControl options={[{ key: 'name', label: 'Name' }, …]} sort={sort} onChange={setSort} />
 * options[].textual: text column (starts A→Z); others start highest first.
 * defaultLabel: shows a "default order" choice (sort.key null) with that label.
 */
export function SortControl({ options, sort, onChange, defaultLabel = null, label = 'Sort', className = '', selectClassName = '' }) {
  const key = sort?.key || '';
  const dir = sort?.dir === 'asc' ? 'asc' : 'desc';
  const current = options.find(o => o.key === key);
  const textual = Boolean(current?.textual);
  const dirLabel = dir === 'asc'
    ? (textual ? 'A → Z' : 'Low → High')
    : (textual ? 'Z → A' : 'High → Low');
  const fieldStyle = { border: '1px solid var(--border-input)', backgroundColor: 'var(--bg-input)', color: 'var(--text-primary)' };
  return (
    <div className={`flex items-center gap-2 min-w-0 ${className}`}>
      <Select
        value={key}
        onChange={(e) => {
          const nextKey = e.target.value || null;
          const opt = options.find(o => o.key === nextKey);
          onChange({ key: nextKey, dir: nextKey ? (opt?.dir || (opt?.textual ? 'asc' : 'desc')) : dir });
        }}
        className={`flex-1 min-w-0 h-11 md:h-10 pl-3 pr-8 text-sm focus:outline-none rounded-md cursor-pointer truncate ${selectClassName}`}
        style={fieldStyle}
        aria-label={`${label} by`}
      >
        {defaultLabel !== null && <option value="">{`${label}: ${defaultLabel}`}</option>}
        {options.map(o => <option key={o.key} value={o.key}>{`${label}: ${o.label}`}</option>)}
      </Select>
      {/* Nothing to reverse until something is picked, so the button only shows then */}
      {key && (
        <button
          type="button"
          onClick={() => onChange({ key, dir: dir === 'asc' ? 'desc' : 'asc' })}
          className="shrink-0 h-11 md:h-10 px-3 inline-flex items-center gap-1.5 text-sm font-semibold rounded-md cursor-pointer"
          style={fieldStyle}
          aria-label={`${dir === 'asc' ? 'Ascending' : 'Descending'} (${dirLabel}). Tap to reverse the order`}
          title="Reverse the order"
        >
          {dir === 'asc'
            ? <ChevronUp className="w-4 h-4 text-[var(--color-accent)]" aria-hidden="true" />
            : <ChevronDown className="w-4 h-4 text-[var(--color-accent)]" aria-hidden="true" />}
          <span className="whitespace-nowrap">{dirLabel}</span>
        </button>
      )}
    </div>
  );
}
