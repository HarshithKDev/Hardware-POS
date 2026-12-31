
import { Archive, Eye, EyeOff, Search } from 'lucide-react';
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
      <p className="text-xs font-semibold uppercase tracking-widest text-[var(--text-tertiary)]">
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
    <p className="text-sm font-medium text-[var(--text-tertiary)]">{message}</p>
  </div>
);

/**
 * A list could not be loaded (no connection, server busy). Shown instead of the "nothing here"
 * message, so a failed load never looks like the shop has no sales, staff or items.
 */
export const LoadFailed = ({ what = 'this list', onRetry }) => (
  <div className="flex flex-col items-center justify-center gap-3 p-12 text-center h-full" role="alert">
    <p className="text-sm font-medium text-[var(--text-secondary)]">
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
