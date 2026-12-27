import { X } from 'lucide-react';

const SIZES = { md: 'w-8 h-8', sm: 'w-6 h-6' };

/**
 * The one close button of the app: a red box with a white X, the same in both themes.
 * For closing something (pop-up, camera, menu, message). Clearing a search box or cancelling an
 * edit is not closing, so those keep their neutral X.
 *  size: md for pop-ups, sm for small messages
 */
export default function CloseButton({ onClick, label = 'Close', title = label, size = 'md', className = '' }) {
  const position = /(^|\s)(absolute|fixed)(\s|$)/.test(className) ? '' : 'relative';
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={label}
      title={title}
      className={`tap-area ${position} ${SIZES[size]} flex items-center justify-center shrink-0 rounded-md text-[var(--text-on-solid)] bg-[var(--color-error-solid)] hover:bg-[var(--color-error-solid-hover)] transition-colors cursor-pointer ${className}`}
    >
      <X className="w-4 h-4" strokeWidth={2.5} aria-hidden="true" />
    </button>
  );
}
