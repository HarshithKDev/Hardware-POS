import { createPortal } from 'react-dom';
import { formatINR, stockUnit } from '../utils';
import { stockBatches } from '../services/batchStock';

function BatchRows({ rows, unit }) {
  return (
    <ul className="space-y-1">
      {rows.map(r => (
        <li key={r.key} className="flex items-center justify-between gap-4 text-xs tabular-nums">
          <span className="font-mono text-[var(--color-accent)]">{r.label}</span>
          <span className="text-[var(--text-secondary)] tabular-nums">MRP ₹{formatINR(r.mrp, 2)}</span>
          <span className={`font-bold ${r.qty > 0 ? 'text-[var(--text-primary)]' : 'text-[var(--text-secondary)]'} min-w-[4.5rem] text-right tabular-nums`}>{r.qty} {unit}</span>
        </li>
      ))}
    </ul>
  );
}

/** Always-visible list, for phone cards (no hover on touch screens). */
export function BatchStockList({ item, field }) {
  const rows = stockBatches(item, field);
  if (rows.length < 2) return null;
  return (
    <div className="pt-2 border-t border-[var(--border-medium)]">
      <span className="text-2xs text-[var(--text-secondary)] block mb-1">Stock by batch</span>
      <BatchRows rows={rows} unit={stockUnit(item.unit)} />
    </div>
  );
}

/**
 * Card shown while a table row is hovered or focused. It is placed on the page (not inside
 * the scrolling table) so the table cannot cut it off.
 * @param {{ item: object, field: string, rect: DOMRect }} props  rect: the hovered row's box
 */
export function BatchHoverCard({ item, field, rect }) {
  const rows = stockBatches(item, field);
  if (rows.length < 1 || !rect) return null;
  const width = 340;
  const estHeight = 52 + rows.length * 22;
  const below = rect.bottom + 6 + estHeight <= window.innerHeight;
  const style = {
    position: 'fixed',
    width,
    left: Math.max(8, Math.min(rect.right - width - 8, window.innerWidth - width - 8)),
    top: below ? rect.bottom + 6 : Math.max(8, rect.top - 6 - estHeight),
    zIndex: 'var(--z-panel-tooltip)',
  };
  const total = rows.reduce((s, r) => s + r.qty, 0);
  return createPortal(
    <div role="tooltip" style={style} className="pointer-events-none rounded-lg border border-[var(--border-light)] bg-[var(--bg-tertiary)] shadow-2xl p-3">
      <div className="flex items-center justify-between mb-2 text-xs font-semibold text-[var(--text-secondary)] uppercase">
        <span>{rows.length === 1 ? '1 batch' : `${rows.length} batches`}</span>
        <span className="tabular-nums">Total {total} {stockUnit(item.unit)}</span>
      </div>
      <BatchRows rows={rows} unit={stockUnit(item.unit)} />
    </div>,
    document.body
  );
}
