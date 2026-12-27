import { useState } from 'react';
import { RotateCcw } from 'lucide-react';

/**
 * Reusable page title with an optional Reset button beside it.
 * The button resets page filters, searches, and states to their initial defaults.
 *
 * @param {string} title - The title text (e.g. "Store Inventory", "Sales & Returns"): the same words as the menu entry
 * @param {Function} [onReset] - Callback invoked to reset page state. Leave it out on pages with
 *   nothing to reset: the title then looks the same, without the Reset button.
 * @param {boolean} [canReset=true] - False while everything is already at its default: phones then
 *   leave the button out, so it only takes up room when it does something
 * @param {string} [subtitle] - Optional subtitle text rendered underneath
 * @param {string} [className] - Optional custom CSS classes for the container
 * @param {string} [tag="h1"] - HTML heading tag ("h1" or "h2")
 * @param {string} [resetLabel="Reset"] - Words on the button, where "Reset" is not what it does ("Clear form")
 * @param {string} [tooltip] - Custom tooltip text
 */
export default function PageTitleReset({
  title,
  onReset,
  canReset = true,
  subtitle,
  className = '',
  tag: HeadingTag = 'h1',
  tooltip = 'Reset this page to its default view',
  resetLabel = 'Reset',
  extra
}) {
  const [isRotating, setIsRotating] = useState(false);

  const handleClick = (e) => {
    e.preventDefault();
    setIsRotating(true);
    setTimeout(() => setIsRotating(false), 500);
    if (onReset) onReset();
  };

  return (
    <div className={`flex flex-col ${className}`}>
      {/* Same row height on every page, so titles line up whether or not a button sits beside them */}
      <div className="flex items-center gap-2 min-h-10">
        {/* The title is plain text; resetting is done only with the visible Reset button */}
        <HeadingTag className="text-xl sm:text-2xl font-semibold m-0 leading-tight" style={{ color: 'var(--text-primary)' }}>
          {title}
        </HeadingTag>
        {onReset && (
          <button
            type="button"
            onClick={handleClick}
            title={tooltip}
            aria-label={resetLabel === 'Reset' ? 'Reset filters' : resetLabel}
            className={`${canReset ? '' : 'max-md:hidden'} tap-area relative inline-flex items-center gap-1 h-8 px-1.5 rounded-md bg-transparent text-xs font-medium text-[var(--text-tertiary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-accent)] transition-colors`}
          >
            <RotateCcw className={`w-3.5 h-3.5 transition-transform duration-300 ${isRotating ? '-rotate-180' : ''}`} aria-hidden="true" />
            <span>{resetLabel}</span>
          </button>
        )}
        {extra}
      </div>
      {subtitle && (
        <p className="text-xs text-[var(--text-secondary)] mt-1">
          {subtitle}
        </p>
      )}
    </div>
  );
}
