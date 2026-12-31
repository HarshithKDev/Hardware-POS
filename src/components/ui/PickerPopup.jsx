import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useMediaQuery } from '../../hooks/useMediaQuery';
import CloseButton from './CloseButton';
import { useBackToClose } from '../../hooks/useBackToClose';

const FOCUSABLE = 'button:not([disabled]):not([tabindex="-1"]), input:not([disabled])';
const GAP = 4;
const EDGE = 8;
const stop = (e) => e.stopPropagation();

/**
 * The window a dropdown or date box opens: a sheet from the bottom on phones, and a small box
 * under (or above) the field everywhere else.
 *  - Drawn at the top of the page, so no list or pop-up can cut it off.
 *  - Taps and keys inside it never reach the screen behind (row taps, shortcuts, a pop-up's Esc).
 *  - Tapping outside or Esc closes it, and focus goes back to the field.
 * An element with data-picker-focus gets focus when it opens.
 */
export default function PickerPopup({ anchorRef, onClose, title, align = 'left', width, children, onKeyDown }) {
  const isPhone = useMediaQuery('(max-width: 639px)');
  const titleId = useId();
  const panelRef = useRef(null);
  const [place, setPlace] = useState(null);
  useBackToClose(true, onClose);

  useLayoutEffect(() => {
    const update = () => {
      const anchor = anchorRef.current;
      const panel = panelRef.current;
      if (!anchor || !panel) return;
      if (isPhone) {
        // The on-screen keyboard covers the bottom of the page: lift the sheet above it.
        const view = window.visualViewport;
        const covered = view ? Math.max(0, Math.round(window.innerHeight - view.height - view.offsetTop)) : 0;
        setPlace({ sheet: true, covered, maxHeight: Math.round((view?.height || window.innerHeight) * 0.85) });
        return;
      }
      const box = anchor.getBoundingClientRect();
      const below = window.innerHeight - box.bottom - GAP - EDGE;
      const above = box.top - GAP - EDGE;
      const needs = Math.min(panel.scrollHeight, 440);
      const opensUp = needs > below && above > below;
      const room = opensUp ? above : below;
      const wide = Math.min(width || Math.max(box.width, 180), window.innerWidth - 2 * EDGE);
      const alignRight = align === 'right' || box.left + wide > window.innerWidth - EDGE;
      setPlace({
        width: wide,
        left: Math.max(EDGE, Math.min(alignRight ? box.right - wide : box.left, window.innerWidth - wide - EDGE)),
        ...(room < Math.min(needs, 260)
          // A phone held sideways has too little room on either side: use the full height instead
          ? { top: Math.max(EDGE, Math.min(box.bottom + GAP, window.innerHeight - needs - EDGE)), maxHeight: window.innerHeight - 2 * EDGE }
          : { maxHeight: Math.min(room, 440), ...(opensUp ? { bottom: window.innerHeight - box.top + GAP } : { top: box.bottom + GAP }) }),
      });
    };
    update();
    window.addEventListener('resize', update);
    window.visualViewport?.addEventListener('resize', update);
    return () => {
      window.removeEventListener('resize', update);
      window.visualViewport?.removeEventListener('resize', update);
    };
  }, [isPhone, anchorRef, align, width]);

  useEffect(() => {
    const panel = panelRef.current;
    const anchor = anchorRef.current;
    (panel?.querySelector('[data-picker-focus]') || panel)?.focus({ preventScroll: true });
    return () => { if (anchor?.isConnected) anchor.focus({ preventScroll: true }); };
  }, [anchorRef]);

  const handleKeyDown = (e) => {
    onKeyDown?.(e);
    e.stopPropagation();
    if (e.key === 'Escape') { e.preventDefault(); onClose(); return; }
    if (e.key !== 'Tab' || e.defaultPrevented) return;
    const items = [...panelRef.current.querySelectorAll(FOCUSABLE)];
    const at = items.indexOf(document.activeElement);
    e.preventDefault();
    if (items.length) items[(at + (e.shiftKey ? -1 : 1) + items.length) % items.length].focus();
  };

  const { sheet, covered, ...panelStyle } = place || {};
  return createPortal(
    <div
      className={`fixed inset-0 print:hidden ${isPhone ? 'flex items-end bg-[var(--overlay-bg)] animate-fade-in' : ''}`}
      style={{ zIndex: 'var(--z-picker)', paddingBottom: covered || undefined }}
      role="presentation"
      onClick={(e) => { stop(e); if (e.target === e.currentTarget) onClose(); }}
      onKeyDown={handleKeyDown}
      onMouseDown={stop}
      onMouseUp={stop}
      onPointerDown={stop}
      onPointerUp={stop}
      onTouchStart={stop}
      onTouchMove={stop}
      onTouchEnd={stop}
      onContextMenu={stop}
    >
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        className={`flex flex-col overflow-hidden outline-none bg-[var(--bg-secondary)] text-[var(--text-primary)] border border-[var(--border-medium)] shadow-2xl animate-scale-in ${isPhone ? 'w-full rounded-t-2xl' : 'absolute rounded-lg'}`}
        style={{ ...panelStyle, opacity: place ? undefined : 0, /* not visibility: a hidden box cannot take focus */ paddingBottom: sheet ? 'env(safe-area-inset-bottom)' : undefined }}
      >
        <div className={isPhone ? 'flex items-center justify-between gap-3 px-5 py-3 border-b border-[var(--border-light)] shrink-0' : 'sr-only'}>
          <h3 id={titleId} className="text-base font-semibold min-w-0 break-words">{title}</h3>
          {isPhone && <CloseButton onClick={onClose} title="Close" className="-mr-1.5" />}
        </div>
        {children}
      </div>
    </div>,
    document.body,
  );
}
