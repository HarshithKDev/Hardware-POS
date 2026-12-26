import { CheckCircle2 } from 'lucide-react';
import { formatINR } from '../../utils';

const METHOD = { CASH: 'Cash', UPI: 'UPI', SPLIT: 'UPI + Cash', SHOWROOM: 'Showroom' };

/** What the cashier needs right after a sale: that it is saved, and how much money to hand back. */
export default function SaleSummary({ receipt }) {
  if (!receipt) return null;
  const change = Number(receipt.changeDue || 0);
  const isShowroom = receipt.paymentMethod === 'SHOWROOM';
  return (
    <div className="p-5 short:p-3 text-center" role="status">
      <p className="flex items-center justify-center gap-2 text-base font-semibold text-[var(--color-success)]">
        <CheckCircle2 className="w-5 h-5" aria-hidden="true" />
        {isShowroom ? 'Sent to showroom' : 'Sale complete'}
      </p>
      {change > 0 && (
        <div className="mt-3 py-3 px-4 rounded-lg border border-[var(--color-success-border)] bg-[var(--color-success-bg)]">
          <p className="text-sm font-semibold text-[var(--color-success)]">Change to return</p>
          <p className="text-5xl short:text-4xl font-bold tabular-nums text-[var(--color-success)]">₹{formatINR(change, 2)}</p>
        </div>
      )}
      <p className="mt-3 text-sm text-[var(--text-secondary)] tabular-nums">
        Bill #{receipt.id} · {METHOD[receipt.paymentMethod] || receipt.paymentMethod} ·{' '}
        <strong className="font-semibold text-[var(--text-primary)]">₹{formatINR(receipt.total, 2)}</strong>
      </p>
    </div>
  );
}
