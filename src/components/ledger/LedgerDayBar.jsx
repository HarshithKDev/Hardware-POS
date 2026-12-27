import { ChevronLeft, ChevronRight } from 'lucide-react';
import { DateField, buttonClass } from '../ui';
import { formatDayHeader, formatINR } from '../../utils';

/**
 * Phones: the day being shown, above the list, with its total. Tap the date for the calendar, or
 * step a day at a time (left is the day before, right the day after, like the buttons under the laptop table).
 *  status: shown in place of the number of sales while they are loading or could not be loaded
 */
export default function LedgerDayBar({ day, onPick, onNewer, onOlder, hasNewer, hasOlder, count, total, status = '' }) {
  const arrow = buttonClass({ variant: 'secondary', size: 'md', className: 'w-11 h-11! px-0!' });
  return (
    <div className="w-full flex flex-col tablet:flex-row tablet:items-center gap-2 tablet:gap-4">
      <div className="flex items-center gap-2 tablet:flex-1">
        <button type="button" onClick={onOlder} disabled={!hasOlder} className={arrow} aria-label="Previous day" title="Previous day">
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
        <button type="button" onClick={onNewer} disabled={!hasNewer} className={arrow} aria-label="Next day" title="Next day">
          <ChevronRight className="w-5 h-5" aria-hidden="true" />
        </button>
      </div>
      {/* Fully returned bills are still listed, but not counted as sales or in the total */}
      <div className="flex items-baseline justify-between gap-3 text-sm" title="Total of this day's sales (returned bills excluded)">
        <span className="text-[var(--text-secondary)]">{status || `Total (${count} ${count === 1 ? 'sale' : 'sales'})`}</span>
        {!status && <span className="text-lg font-bold tabular-nums text-[var(--text-primary)]">₹{formatINR(total, 2)}</span>}
      </div>
    </div>
  );
}
