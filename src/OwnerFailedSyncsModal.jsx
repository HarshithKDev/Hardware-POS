import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useApp } from './AppContext';
import { deleteOfflineTransaction, getOfflineQueue, requeueTransaction } from './services/db';
import { flushOfflineQueue } from './services/sync';
import { usePhoneLayout } from './hooks/useMediaQuery';
import { formatDateTime, formatINR } from './utils';
import { buttonClass } from './components/ui';

/** Sales saved on this device that the server refused. Anyone may retry; only the owner discards. */
export default function OwnerFailedSyncsModal({ failedSyncs, onChanged }) {
  const { showAlert, showConfirm, userRole } = useApp();
  const queryClient = useQueryClient();
  const isPhone = usePhoneLayout();

  const refresh = () => {
    queryClient.invalidateQueries({ queryKey: ['dashboard-stats'] });
    queryClient.invalidateQueries({ queryKey: ['dashboard-inventory-stats'] });
    onChanged?.();
  };

  const retryMutation = useMutation({
    mutationFn: async (id) => {
      await requeueTransaction(id);
      await flushOfflineQueue(userRole || 'worker');
      return (await getOfflineQueue()).find(tx => tx.id === id) || null;
    },
    onSuccess: (left) => {
      refresh();
      if (!left) showAlert('The sale has been saved.', 'Success');
      else if (left.status === 'failed') showAlert(`The sale still could not be saved: ${left.error_message || 'unknown reason'}`, "Couldn't save the sale");
      else showAlert('The sale will be sent as soon as there is a connection.', 'Waiting to send');
    },
    onError: (error) => {
      showAlert(`The sale could not be sent again: ${error.message}`, "Couldn't retry sale");
    }
  });

  const discardMutation = useMutation({
    mutationFn: async (id) => {
      await deleteOfflineTransaction(id);
    },
    onSuccess: () => {
      refresh();
      showAlert('The sale has been discarded.', 'Discarded');
    },
    onError: (error) => {
      showAlert(`The sale could not be discarded: ${error.message}`, "Couldn't discard sale");
    }
  });

  const handleRetry = (id) => {
    retryMutation.mutate(id);
  };

  const handleDiscard = (id) => {
    showConfirm('Discard this sale? It will not be saved, and this cannot be undone.', () => {
      discardMutation.mutate(id);
    }, 'Discard Sale', 'Discard Sale', 'Keep Sale', true);
  };

  const itemsLine = (tx) => `${tx.p_items?.length || 0} item${tx.p_items?.length === 1 ? '' : 's'} (${tx.p_items?.map(i => `${i.billable_quantity ?? i.actual_quantity ?? i.quantity ?? 1}x ${i.name || i.barcode}`).join(', ') || 'No item data'})`;
  const buttons = (tx) => (
    <>
      <button onClick={() => handleRetry(tx.id)} disabled={retryMutation.isPending} className={buttonClass({ variant: 'primary', size: 'sm', className: 'max-md:h-10 max-md:flex-1' })}>
        {retryMutation.isPending && retryMutation.variables === tx.id ? 'Sending…' : 'Retry'}
      </button>
      {userRole === 'owner' && (
        <button onClick={() => handleDiscard(tx.id)} disabled={retryMutation.isPending} className={buttonClass({ variant: 'danger-outline', size: 'sm', className: 'max-md:h-10 max-md:flex-1' })}>
          Discard
        </button>
      )}
    </>
  );

  // Phones: one card per sale, like the other lists
  if (isPhone && failedSyncs.length > 0) {
    return (
      <div className="p-3 grid grid-cols-1 tablet:grid-cols-2 gap-3">
        {failedSyncs.map(tx => (
          <div key={tx.id} className="p-3.5 flex flex-col gap-2 rounded-lg border border-[var(--border-light)] bg-[var(--bg-tertiary)]">
            <div className="flex items-baseline justify-between gap-3">
              <span className="text-xs text-[var(--text-secondary)]">{formatDateTime(tx.queued_at).full}</span>
              {Number(tx.p_total_amount) > 0 && <span className="text-base font-bold tabular-nums text-[var(--text-primary)]">₹{formatINR(Number(tx.p_total_amount), 2)}</span>}
            </div>
            <p className="text-sm break-words text-[var(--text-primary)]">{itemsLine(tx)}</p>
            <p className="text-xs text-[var(--text-secondary)]">{tx.p_cashier_name}</p>
            <p className="text-sm font-medium whitespace-pre-wrap break-words text-[var(--color-error)]">{tx.error_message || 'Unknown Error'}</p>
            <div className="mt-1 flex gap-2">{buttons(tx)}</div>
          </div>
        ))}
      </div>
    );
  }

  return (
    <div className="w-full overflow-x-auto">
      <table className="w-full text-center border-collapse">
        <thead className="sticky top-0 z-20 shadow-sm" style={{ backgroundColor: 'var(--bg-tertiary)', borderBottom: '1px solid var(--border-medium)' }}>
          <tr className="h-10 text-2xs font-semibold uppercase tracking-wider" style={{ color: 'var(--text-tertiary)' }}>
            <th className="p-3 w-40" style={{ borderRight: '1px solid var(--border-medium)' }}>Timestamp</th>
            <th className="p-3" style={{ borderRight: '1px solid var(--border-medium)' }}>Transaction Details</th>
            <th className="p-3" style={{ borderRight: '1px solid var(--border-medium)' }}>Error Reason</th>
            <th className="p-3 w-40 text-center">Actions</th>
          </tr>
        </thead>
        <tbody>
          {failedSyncs.length === 0 ? (
            <tr><td colSpan="4" className="h-[50vh] supports-[height:100dvh]:h-[50dvh] align-middle text-center text-sm font-semibold" style={{ color: 'var(--color-success)' }}>No failed transactions</td></tr>
          ) : (
            failedSyncs.map(tx => (
              <tr key={tx.id} style={{ borderBottom: '1px solid var(--border-medium)' }}>
                <td className="p-3 text-xs " style={{ color: 'var(--text-secondary)', borderRight: '1px solid var(--border-medium)' }}>
                  {formatDateTime(tx.queued_at).full}
                </td>
                <td className="p-3 text-sm" style={{ color: 'var(--text-primary)', borderRight: '1px solid var(--border-medium)' }}>
                  <div className="font-bold mb-1 text-[var(--color-accent)]">{tx.p_action} ({tx.p_location})</div>
                  <div className="text-xs">Cashier: {tx.p_cashier_name}</div>
                  <div className="text-xs mt-1 text-[var(--text-secondary)]">
                    {itemsLine(tx)}
                  </div>
                </td>
                <td className="p-3 text-xs  font-medium" style={{ color: 'var(--color-error)', borderRight: '1px solid var(--border-medium)', whiteSpace: 'pre-wrap' }}>
                  {tx.error_message || 'Unknown Error'}
                </td>
                <td className="p-3 text-center">
                  <div className="flex flex-col gap-2">
                    {buttons(tx)}
                  </div>
                </td>
              </tr>
            ))
          )}
        </tbody>
      </table>
    </div>
  );
}
