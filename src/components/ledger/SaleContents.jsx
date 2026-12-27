import { Phone } from 'lucide-react';
import { summariseSale } from '../../services/saleItems';

const SHOWN = 2;

/**
 * Who bought and what they bought, for one row of the Sales list. The customer is on top, only
 * when one was entered; then the first items and how many more there are.
 *  lines: the sale's items, or undefined while they are not known
 */
export default function SaleContents({ bill, lines, isLoading = false, failed = false, searchText = '', centred = false }) {
  const { customer_name: name, customer_phone: phone } = bill;
  const items = summariseSale(lines, searchText);
  const more = items.length - SHOWN;
  const row = `flex items-baseline gap-1.5 min-w-0 max-w-full ${centred ? 'justify-center' : ''}`;

  return (
    <div className={`flex flex-col gap-0.5 min-w-0 ${centred ? 'text-xs items-center' : 'text-sm'}`}>
      {(name || phone) && (
        <div className={`${row} font-semibold text-[var(--text-primary)]`}>
          {name && <span className="truncate" title={name}>{name}</span>}
          {phone && (
            <span className={`shrink-0 inline-flex items-center gap-1 tabular-nums ${name ? 'font-medium text-[var(--text-secondary)]' : ''}`}>
              <Phone className="w-3 h-3 text-[var(--color-accent)]" aria-hidden="true" />
              <span>{phone}</span>
            </span>
          )}
        </div>
      )}
      {items.length > 0 ? (
        <ul className="flex flex-col gap-0.5 min-w-0 max-w-full text-[var(--text-secondary)]" title={items.map(i => `${i.name} ${i.quantity}`).join('\n')}>
          {items.slice(0, SHOWN).map((item, index) => (
            <li key={item.key} className={row}>
              <span className="truncate">{item.name}</span>
              <span className="shrink-0 font-semibold tabular-nums text-[var(--text-primary)]">{item.quantity}</span>
              {index === SHOWN - 1 && more > 0 && <span className="shrink-0 text-[var(--color-accent)] font-medium">+{more} more</span>}
            </li>
          ))}
        </ul>
      ) : !lines && isLoading ? (
        <span className="h-3 w-32 max-w-full my-0.5 rounded bg-[var(--bg-hover)] animate-pulse" role="status" aria-label="Loading items" />
      ) : !lines && failed ? (
        <span className="text-[var(--text-tertiary)]">Items didn’t load. Open the bill to see them.</span>
      ) : !name && !phone ? (
        <span className="text-[var(--text-tertiary)]">—</span>
      ) : null}
    </div>
  );
}
