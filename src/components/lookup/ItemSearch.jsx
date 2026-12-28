import { useEffect, useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { ChevronRight, Search } from 'lucide-react';
import { getInventoryByQuery } from '../../services/db';
import { debounce } from '../../utils';
import { buttonClass } from '../ui';

const SHOWN = 20;
const search = (text) => getInventoryByQuery({ search: text, limit: SHOWN, offset: 0 });

/**
 * Find an item by typing its barcode or name, for when there is no camera or the label is damaged.
 * Uses the products saved on this device, so it also works offline.
 *  onPick(barcode): called with the item to show
 */
export default function ItemSearch({ onPick, showStock }) {
  const [text, setText] = useState('');
  const [query, setQuery] = useState('');
  const settle = useMemo(() => debounce(setQuery, 250), []);
  useEffect(() => () => settle.cancel(), [settle]);

  const { data, isFetching, isError } = useQuery({
    queryKey: ['inventory', 'lookup-search', query],
    queryFn: () => search(query),
    enabled: query.length > 0,
  });
  const items = query ? data?.items || [] : [];

  const handleChange = (e) => {
    setText(e.target.value);
    settle(e.target.value.trim());
  };

  // Enter (or a barcode reader typing into the box) opens the item straight away when it is clear which one
  const handleSubmit = async (e) => {
    e.preventDefault();
    const typed = text.trim();
    if (!typed) return;
    settle.cancel();
    setQuery(typed);
    let found = [];
    try { found = (await search(typed)).items; } catch { /* the list below says it did not load */ }
    const exact = found.find(i => String(i.barcode).toLowerCase() === typed.toLowerCase());
    if (exact) onPick(String(exact.barcode));
    else if (/^\d+-\d+/.test(typed)) onPick(typed); // a batch label: barcode-batch
    else if (found.length === 1) onPick(String(found[0].barcode));
  };

  return (
    <div className="flex flex-col gap-2">
      <form onSubmit={handleSubmit} className="flex gap-2" role="search">
        <div className="relative flex-1 min-w-0">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 pointer-events-none text-[var(--text-tertiary)]" aria-hidden="true" />
          <input
            type="text"
            value={text}
            onChange={handleChange}
            placeholder="Search barcode or name…"
            aria-label="Search items by barcode or name"
            autoComplete="off"
            enterKeyHint="search"
            className="w-full h-11 md:h-10 pl-9 pr-3 text-base md:text-sm rounded-md border border-[var(--border-input)] bg-[var(--bg-input)] text-[var(--text-input)] focus:outline-none focus:border-[var(--color-accent)]"
          />
        </div>
        <button type="submit" disabled={!text.trim()} className={buttonClass({ variant: 'secondary', size: 'md', className: 'max-md:h-11' })}>Find</button>
      </form>

      {query && (items.length > 0 ? (
        <ul className="rounded-lg border border-[var(--border-light)] bg-[var(--bg-secondary)] divide-y divide-[var(--border-light)] overflow-hidden" aria-label="Matching items">
          {items.map(item => (
            <li key={item.barcode}>
              <button
                type="button"
                onClick={() => onPick(String(item.barcode))}
                className="w-full min-h-14 px-3 py-2.5 flex items-center gap-3 text-left cursor-pointer hover:bg-[var(--bg-hover)] transition-colors"
              >
                <span className="flex-1 min-w-0">
                  <span className="block text-sm font-semibold leading-snug text-[var(--text-primary)]">{item.name}</span>
                  <span className="block text-xs text-[var(--color-accent)] tabular-nums">{item.barcode}</span>
                </span>
                {showStock && (
                  <span className="shrink-0 text-xs text-[var(--text-secondary)]">{showStock(item)}</span>
                )}
                <ChevronRight className="w-4 h-4 shrink-0 text-[var(--text-tertiary)]" aria-hidden="true" />
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="py-3 text-sm text-center text-[var(--text-secondary)]" role="status">
          {isFetching ? 'Searching…'
            : isError || data?.catalogUnavailable ? 'The product list couldn’t be loaded. Check the internet connection.'
              : `No items found for “${query}”.`}
        </p>
      ))}
    </div>
  );
}
