import { ChevronLeft, ChevronRight } from 'lucide-react';
import { DateField, buttonClass } from './ui';
import { formatDayHeader } from '../utils';

/**
 * Phones: the day being shown, above the list. Tap the date for the calendar, or step a day at a
 * time (right / Next is older, left / Previous is newer, as on every list in the app).
 *  children: the line about that day (its total, how many entries)
 */
export default function DayBar({ day, onPick, onNewer, onOlder, hasNewer, hasOlder, title, children }) {
  const arrow = buttonClass({ variant: 'secondary', size: 'md', className: 'w-11 h-11! px-0!' });
  return (
    <div className="w-full flex flex-col tablet:flex-row tablet:items-center gap-2 tablet:gap-4">
      <div className="flex items-center gap-2 tablet:flex-1">
        <button type="button" onClick={onNewer} disabled={!hasNewer} className={arrow} aria-label="Newer day" title="Newer day">
          <ChevronLeft className="w-5 h-5" aria-hidden="true" />
        </button>
        <DateField
          className="flex-1 min-w-0 justify-center"
          value={day}
          label={formatDayHeader(day)}
          max={new Date().toLocaleDateString('en-CA')}
          onChange={onPick}
          aria-label="Date filter"
          title="Jump to date"
        />
        <button type="button" onClick={onOlder} disabled={!hasOlder} className={arrow} aria-label="Older day" title="Older day">
          <ChevronRight className="w-5 h-5" aria-hidden="true" />
        </button>
      </div>
      <div className="flex items-baseline justify-between gap-3 text-sm" title={title}>
        {children}
      </div>
    </div>
  );
}
