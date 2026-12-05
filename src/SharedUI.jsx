import { useState, useRef, useEffect } from 'react';

import { Archive, ChevronDown, Eye, EyeOff, Search } from 'lucide-react';
// Shared UI primitives — import from here, never redefine elsewhere.

export const Spinner = ({ className = "" }) => (
  <div className={`premium-wave-loader !h-auto !gap-[2px] ${className}`}>
    <span className="!w-[3px] !h-[12px] !bg-current"></span>
    <span className="!w-[3px] !h-[12px] !bg-current"></span>
    <span className="!w-[3px] !h-[12px] !bg-current"></span>
  </div>
);

export const PageLoader = ({ text = "Loading…" }) => (
  <div className="flex flex-col items-center justify-center p-8 w-full">
    <div className="premium-wave-loader mb-6">
      <span></span>
      <span></span>
      <span></span>
      <span></span>
      <span></span>
    </div>
    {text && (
      <p className="text-xs font-semibold uppercase tracking-widest" style={{ color: 'var(--text-tertiary)' }}>
        {text}
      </p>
    )}
  </div>
);

export const EmptyState = ({ message = "No items found", icon = "search" }) => (
  <div className="flex flex-col items-center justify-center p-12 text-center h-full">
    <div className="mb-4 text-[var(--border-heavy)]">
      {icon === 'search' ? (
        <Search className="w-12 h-12" strokeWidth={1.5} aria-hidden="true" />
      ) : (
        <Archive className="w-12 h-12" strokeWidth={1.5} aria-hidden="true" />
      )}
    </div>
    <p className="text-sm font-medium" style={{ color: 'var(--text-tertiary)' }}>{message}</p>
  </div>
);

/**
 * A list could not be loaded (no connection, server busy). Shown instead of the "nothing here"
 * message, so a failed load never looks like the shop has no sales, staff or items.
 */
export const LoadFailed = ({ what = 'this list', onRetry }) => (
  <div className="flex flex-col items-center justify-center gap-3 p-12 text-center h-full" role="alert">
    <p className="text-sm font-medium" style={{ color: 'var(--text-secondary)' }}>
      Could not load {what}. Check the internet connection and try again.
    </p>
    {onRetry && (
      <button
        type="button"
        onClick={onRetry}
        className="inline-flex items-center justify-center gap-2 h-9 px-4 rounded-md text-sm font-semibold border border-[var(--border-medium)] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] transition-colors"
      >
        Try Again
      </button>
    )}
  </div>
);

export const EyeIcon = () => (
  <Eye className="w-5 h-5" strokeWidth={1.5} aria-hidden="true" />
);

export const EyeSlashIcon = () => (
  <EyeOff className="w-5 h-5" strokeWidth={1.5} aria-hidden="true" />
);

export function CreatableDropdown({ value, onChange, options = [], placeholder, onCreate, disabled, required, label }) {
  const [isOpen, setIsOpen] = useState(false);
  const [search, setSearch] = useState(value || '');
  const [prevValue, setPrevValue] = useState(value);
  const wrapperRef = useRef(null);

  if (value !== prevValue) {
    setPrevValue(value);
    setSearch(value || '');
  }

  useEffect(() => {
    function handleClickOutside(event) {
      if (wrapperRef.current && !wrapperRef.current.contains(event.target)) {
        setIsOpen(false);
      }
    }
    document.addEventListener("mousedown", handleClickOutside);
    return () => document.removeEventListener("mousedown", handleClickOutside);
  }, [wrapperRef]);

  // Robust options parsing: accept strings or objects with .name, filter out nil/empty
  const safeOptions = (Array.isArray(options) ? options : [])
    .map(opt => (typeof opt === 'string' ? opt : (opt?.name || '')))
    .filter(Boolean);

  const cleanSearch = (search || '').trim().toLowerCase();
  const filteredOptions = safeOptions.filter(opt => opt.toLowerCase().includes(cleanSearch));
  const exactMatch = safeOptions.find(opt => opt.toLowerCase() === cleanSearch);

  return (
    <div className="relative" ref={wrapperRef}>
      <input
        type="text"
        value={search}
        onChange={(e) => {
           setSearch(e.target.value);
           setIsOpen(true);
           if (!e.target.value) onChange('');
        }}
        onFocus={() => setIsOpen(true)}
        disabled={disabled}
        required={required}
        placeholder={placeholder}
        aria-label={label}
        className="w-full h-10 pl-3 pr-10 text-sm focus:outline-none disabled:opacity-50 rounded-md"
        style={{ border: '1px solid var(--border-input)', backgroundColor: 'var(--bg-input)', color: 'var(--text-input)' }}
      />
      <div className="pointer-events-none absolute inset-y-0 right-0 flex items-center pr-3" style={{ color: 'var(--text-tertiary)' }}>
         <ChevronDown className="w-5 h-5 opacity-80" aria-hidden="true" />
      </div>

      {isOpen && !disabled && (
        <div className="absolute z-50 w-full mt-1 max-h-96 overflow-y-auto rounded-md border border-[var(--border-light)] shadow-lg" style={{ backgroundColor: 'var(--bg-secondary)' }}>
          {filteredOptions.map(opt => (
            <div
              key={opt}
              className="px-3 py-2 text-sm cursor-pointer transition-colors bg-[var(--bg-secondary)] text-[var(--text-primary)] hover:bg-[var(--color-accent)] hover:text-white"
              onClick={() => {
                onChange(opt);
                setSearch(opt);
                setIsOpen(false);
              }}
            >
              {opt}
            </div>
          ))}
          {search.trim() && !exactMatch && (
            <div
              className="px-3 py-2 text-sm cursor-pointer font-bold transition-colors bg-[var(--bg-tertiary)] text-[var(--color-accent)] hover:bg-[var(--color-accent)] hover:text-white"
              onClick={() => {
                onCreate(search.trim());
                setIsOpen(false);
              }}
            >
              + Create "{search.trim()}"
            </div>
          )}
          {filteredOptions.length === 0 && !search.trim() && (
            <div className="px-3 py-2 text-sm" style={{ color: 'var(--text-tertiary)' }}>Type to search…</div>
          )}
        </div>
      )}
    </div>
  );
}