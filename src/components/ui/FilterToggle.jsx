import { SlidersHorizontal } from 'lucide-react';

/**
 * Phone-only button that opens the dropdown filters and sorting of a list, so they don't push
 * the list down the screen. Laptops always show the filters, so the button is hidden there:
 * give the filter box `max-md:hidden` while `open` is false.
 *  count: how many filters are active (shown on the button, so a filtered list is never a surprise)
 */
export default function FilterToggle({ open, onToggle, count = 0, controls, className = '' }) {
  const active = open || count > 0;
  return (
    <button
      type="button"
      onClick={onToggle}
      aria-expanded={open}
      aria-controls={controls}
      aria-label={`Filter and sort${count > 0 ? `, ${count} active` : ''}`}
      className={`md:hidden shrink-0 h-11 px-3 inline-flex items-center justify-center gap-1.5 rounded-md border text-sm font-semibold cursor-pointer transition-colors bg-[var(--bg-input)] ${active ? 'border-[var(--color-accent)] text-[var(--color-accent)]' : 'border-[var(--border-input)] text-[var(--text-secondary)]'} ${className}`}
    >
      <SlidersHorizontal className="w-4 h-4" aria-hidden="true" />
      <span>Filter{count > 0 ? ` (${count})` : ''}</span>
    </button>
  );
}
