import DayBar from '../DayBar';
import { formatINR } from '../../utils';

/**
 * Phones: the day bar above the Sales list, with that day's total.
 *  status: shown in place of the number of sales while they are loading or could not be loaded
 */
export default function LedgerDayBar({ count, total, status = '', ...dayBar }) {
  return (
    // Fully returned bills are still listed, but not counted as sales or in the total
    <DayBar {...dayBar} title="Total of this day's sales (returned bills excluded)">
      <span className="text-[var(--text-secondary)]">{status || `Total (${count} ${count === 1 ? 'sale' : 'sales'})`}</span>
      {!status && <span className="text-lg font-bold tabular-nums text-[var(--text-primary)]">₹{formatINR(total, 2)}</span>}
    </DayBar>
  );
}
