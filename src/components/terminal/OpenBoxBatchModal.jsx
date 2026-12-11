import { useState } from 'react';
import { Modal, Button } from '../ui';
import { formatINR } from '../../utils';

const batchCode = (item, batch) => `${item.barcode}-${String(batch.batch_number || 1).padStart(2, '0')}`;

const formatAdded = (value) => {
  if (!value) return null;
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return null;
  return d.toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' });
};

const plural = (n) => `${n} ${n === 1 ? 'box' : 'boxes'}`;

/**
 * Staff pick which batch a screw box is opened from. Nothing is chosen for them: the button
 * stays off until a batch is picked (unless only one batch has a box in the store).
 * Shows MRP, MSP and stock per batch. Cost prices are never shown here.
 */
export default function OpenBoxBatchModal({ item, isWarehouseDisabled = false, isOpening = false, onClose, onConfirm }) {
  const batches = [...(item?.batches || [])]
    .filter(b => b.is_active !== false)
    .sort((a, b) => Number(a.batch_number || 0) - Number(b.batch_number || 0))
    .map(b => {
      const store = Number(b.stock_store || 0);
      const warehouse = Number(b.stock_warehouse || 0);
      return { batch: b, store, warehouse, openable: store + (isWarehouseDisabled ? warehouse : 0) };
    });
  const withBoxes = batches.filter(b => b.openable >= 1);
  const [selectedId, setSelectedId] = useState(withBoxes.length === 1 ? withBoxes[0].batch.batch_id : null);
  const selected = batches.find(b => b.batch.batch_id === selectedId) || null;

  return (
    <Modal
      isOpen
      onClose={isOpening ? undefined : onClose}
      closeOnEsc={!isOpening}
      title={`Open 1 box of ${item.name}`}
      subtitle="Choose the batch the box comes from. It is removed from store stock. This is not a sale."
      titleId="open-box-batch-title"
      footer={(
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={onClose} disabled={isOpening}>Cancel</Button>
          <Button variant="success" onClick={() => selected && onConfirm(selected.batch)} disabled={!selected} loading={isOpening}>
            {selected ? `Open 1 Box from ${batchCode(item, selected.batch)}` : 'Choose a batch'}
          </Button>
        </div>
      )}
    >
      {batches.length === 0 ? (
        <p className="text-sm text-[var(--text-secondary)]">This product has no batches. Ask the owner to add a batch.</p>
      ) : (
        <div role="radiogroup" aria-label="Batch to open a box from" className="flex flex-col gap-2">
          {batches.map(({ batch, store, warehouse, openable }) => {
            const isSelected = batch.batch_id === selectedId;
            const disabled = openable < 1;
            const mrp = batch.selling_price ?? item.price;
            const msp = batch.msp ?? item.msp;
            const added = formatAdded(batch.created_at);
            return (
              <button
                key={batch.batch_id}
                type="button"
                role="radio"
                aria-checked={isSelected}
                aria-label={`Batch ${batchCode(item, batch)}, ${plural(openable)} in store`}
                disabled={disabled || isOpening}
                onClick={() => setSelectedId(batch.batch_id)}
                className={`w-full text-left p-3 rounded-lg border transition-colors cursor-pointer disabled:cursor-not-allowed disabled:opacity-50 ${
                  isSelected
                    ? 'border-[var(--color-accent)] bg-[var(--color-accent)]/10'
                    : 'border-[var(--border-light)] bg-[var(--bg-secondary)] hover:border-[var(--border-heavy)]'
                }`}
              >
                <div className="flex items-center justify-between gap-3">
                  <span className="flex items-center gap-2 min-w-0">
                    <span aria-hidden="true" className={`w-4 h-4 shrink-0 rounded-full border-2 ${isSelected ? 'border-[var(--color-accent)] bg-[var(--color-accent)] shadow-[inset_0_0_0_2px_var(--bg-secondary)]' : 'border-[var(--border-heavy)]'}`} />
                    <span className="font-mono font-semibold text-sm text-[var(--text-primary)]">Batch {batchCode(item, batch)}</span>
                  </span>
                  <span className={`text-sm font-semibold ${disabled ? 'text-[var(--color-error)]' : 'text-[var(--text-primary)]'}`}>
                    {plural(openable)} in store
                  </span>
                </div>
                <div className="mt-1.5 pl-6 flex flex-wrap gap-x-4 gap-y-1 text-xs text-[var(--text-secondary)]">
                  {mrp != null && <span>MRP <span className="text-[var(--text-primary)] font-medium">₹{formatINR(Number(mrp), 2)}</span></span>}
                  {msp != null && <span>MSP <span className="text-[var(--text-primary)] font-medium">₹{formatINR(Number(msp), 2)}</span></span>}
                  {!isWarehouseDisabled && <span>Warehouse {plural(warehouse)}</span>}
                  <span>Total {plural(store + warehouse)}</span>
                  {added && <span>Added {added}</span>}
                </div>
              </button>
            );
          })}
        </div>
      )}
    </Modal>
  );
}
