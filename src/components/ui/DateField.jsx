import { useRef, useState } from 'react';
import { Calendar } from 'lucide-react';
import MonthCalendar from './MonthCalendar';
import PickerPopup from './PickerPopup';

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** "2026-11-10" -> "10 Nov 2026" (no timezone shifts: the string is read as-is). */
export function formatDayLabel(value) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(value || ''));
  if (!m) return '';
  return `${Number(m[3])} ${MONTHS[Number(m[2]) - 1]} ${m[1]}`;
}

/**
 * Date box that always shows the date as "10 Nov 2026" and opens the app's own calendar.
 * `label` replaces the words shown ("Fri, 25 Dec 2026"). onChange gets { target: { value: "YYYY-MM-DD" } },
 * like a normal date input.
 */
export default function DateField({ value, onChange, min, max, placeholder = 'Pick a date', label: labelText, className = '', 'aria-label': ariaLabel, ...rest }) {
  const buttonRef = useRef(null);
  const [isOpen, setIsOpen] = useState(false);
  const shown = labelText || formatDayLabel(value) || placeholder;
  const pick = (iso) => {
    setIsOpen(false);
    if (iso !== value) onChange?.({ target: { value: iso } });
  };
  return (
    <>
      <button
        {...rest}
        ref={buttonRef}
        type="button"
        onClick={() => setIsOpen(true)}
        aria-haspopup="dialog"
        aria-expanded={isOpen}
        aria-label={ariaLabel ? `${ariaLabel}: ${shown}` : undefined}
        className={`relative inline-flex items-center gap-2 h-11 md:h-9 px-3 rounded-md border border-[var(--border-medium)] bg-[var(--bg-input)] text-[var(--text-input)] text-sm font-semibold hover:border-[var(--border-heavy)] transition-colors cursor-pointer ${className}`}
      >
        <Calendar className="w-4 h-4 shrink-0 text-[var(--color-accent)]" aria-hidden="true" />
        <span className="truncate tabular-nums">{shown}</span>
      </button>
      {isOpen && (
        <PickerPopup anchorRef={buttonRef} onClose={() => setIsOpen(false)} title="Pick a date" width={320}>
          <div className="p-3.5 overflow-y-auto">
            <MonthCalendar start={value || undefined} min={min} max={max} onPick={pick} />
          </div>
        </PickerPopup>
      )}
    </>
  );
}
