import { Banknote, QrCode, Split, Store } from 'lucide-react';

// How a bill was paid: one small icon plus a short word, in a quiet neutral pill so it reads
// at a glance next to the amount without competing with it. Only the icon carries the
// method's colour. Every pill is the same width so a list of bills lines up.
// Plain icons only (no payment brand logos).
const KINDS = {
  CASH: { label: 'Cash', Icon: Banknote, color: 'var(--color-success)' },
  UPI: { label: 'UPI', Icon: QrCode, color: 'var(--color-accent)' },
  SPLIT: { label: 'Split', Icon: Split, color: 'var(--color-warning)', title: 'Split: part cash, part UPI' },
  SHOWROOM: { label: 'Showroom', Icon: Store, color: 'var(--text-secondary)' },
};

export default function PaymentBadge({ method, className = '' }) {
  if (!method) return null;
  const kind = KINDS[method] || { label: method, Icon: null, color: 'var(--text-secondary)' };
  const { Icon } = kind;
  return (
    <span
      className={`inline-flex items-center justify-center gap-1.5 h-6 min-w-[4.5rem] px-2 rounded-md border border-[var(--border-medium)] bg-[var(--bg-tertiary)] text-xs font-medium text-[var(--text-secondary)] whitespace-nowrap ${className}`}
      title={kind.title || kind.label}
    >
      {Icon && <Icon className="w-3.5 h-3.5 shrink-0" strokeWidth={2} style={{ color: kind.color }} aria-hidden="true" />}
      <span>{kind.label}</span>
    </span>
  );
}
