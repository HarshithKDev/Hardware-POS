import { useState } from 'react';
import { billLabel, formatDateTime, formatINR, unitText } from '../../utils';
import { lineName } from '../../services/legacyScrews';
import { fullQty, isItemCuttable, isRebuiltScrews } from '../../services/returnLines';
import { Button, Modal } from '../ui';

/**
 * Pick what comes back from a bill. With `showroom`, the same window takes stock back from the
 * showroom: nothing was paid, so it speaks of value instead of a refund, and cut lengths sent by
 * mistake can come back too.
 */
export default function ReturnItemsModal({ isOpen, onClose, bill, items, onReturnItems, showroom = false }) {
  const [returnQuantities, setReturnQuantities] = useState({});
  const [isReturning, setIsReturning] = useState(false);

  if (!isOpen || !bill) return null;

  const notReturnable = (item) => !showroom && isItemCuttable(item);
  const returnableItems = items.filter(item => !notReturnable(item) && !isRebuiltScrews(item));
  const hasRebuiltScrews = items.some(isRebuiltScrews);

  const handleQtyChange = (item, delta) => {
    setReturnQuantities(prev => {
      const current = prev[item.id] || 0;
      const maxQty = Number(item.billable_quantity || item.actual_quantity || item.quantity);
      let newQty = current + delta;
      if (newQty < 0) newQty = 0;
      if (newQty > maxQty) newQty = maxQty;
      
      const updated = { ...prev, [item.id]: newQty };
      if (newQty === 0) delete updated[item.id];
      return updated;
    });
  };

  const handleCheckbox = (item) => {
    setReturnQuantities(prev => {
      if (prev[item.id]) {
        const updated = { ...prev };
        delete updated[item.id];
        return updated;
      } else {
        return { ...prev, [item.id]: Number(item.billable_quantity || item.actual_quantity || item.quantity) };
      }
    });
  };

  const handleSelectAll = () => {
    setReturnQuantities(prev => {
      const allSelected = returnableItems.length > 0 && returnableItems.every(i => prev[i.id] === Number(i.billable_quantity || i.actual_quantity || i.quantity));
      if (allSelected) {
        return {};
      }
      const updated = {};
      returnableItems.forEach(i => {
        updated[i.id] = Number(i.billable_quantity || i.actual_quantity || i.quantity);
      });
      return updated;
    });
  };

  const itemsToReturn = Object.keys(returnQuantities).map(id => {
    const item = items.find(i => i.id === id);
    return { ...item, returnQuantity: returnQuantities[id] };
  }).filter(Boolean);

  // Every saved line returned in full = the whole bill (an old bill's rebuilt screws line included)
  const savedLines = items.filter(item => !isRebuiltScrews(item));
  const isAll = savedLines.length > 0 && savedLines.length === itemsToReturn.length && savedLines.every(item => returnQuantities[item.id] === fullQty(item));
  const refundAmount = isAll && hasRebuiltScrews
    ? Number(bill.total_amount || 0)
    : itemsToReturn.reduce((sum, item) => sum + (Number(item.price_at_sale) * item.returnQuantity), 0);

  const handleConfirm = async () => {
    setIsReturning(true);
    try {
      await onReturnItems(itemsToReturn, isAll, bill);
    } finally {
      setIsReturning(false);
    }
  };

  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      title={showroom ? 'Return to Store' : 'Process Return & Refund'}
      subtitle={`${showroom ? 'Showroom entry' : 'Bill'} #${billLabel(bill)} • ${formatDateTime(bill.created_at).datePart}${bill.customer_phone ? ` • Phone: ${bill.customer_phone}` : ''}`}
      titleId="return-items-title"
      size="lg"
      closeOnBackdrop
      zIndex={200}
      footer={(
        <div className="w-full flex flex-col gap-3">
          <div className="flex justify-between items-center">
            <span className="text-sm font-semibold text-[var(--text-secondary)]">{showroom ? 'Value coming back:' : 'Total Refund Amount:'}</span>
            <span className={`text-2xl font-bold tabular-nums ${showroom ? 'text-[var(--text-primary)]' : 'text-[var(--color-error)]'}`}>₹{formatINR(refundAmount, 2)}</span>
          </div>
          <div className="flex justify-end gap-2">
            <Button variant="secondary" onClick={onClose} disabled={isReturning}>
              Cancel
            </Button>
            <Button variant={showroom ? 'primary' : 'danger'} onClick={handleConfirm} disabled={itemsToReturn.length === 0} loading={isReturning} className="min-w-[140px]">
              {showroom ? 'Return to Store' : isAll ? 'Void Full Bill' : 'Confirm Return'}
            </Button>
          </div>
        </div>
      )}
    >
      <div>
        <div className="flex justify-between items-center mb-3">
          <p className="text-sm text-[var(--text-secondary)]">{showroom ? 'Select what is coming back to the store:' : 'Select items and quantities to return:'}</p>
          {returnableItems.length > 1 && (
            <button
              type="button"
              onClick={handleSelectAll}
              className="text-xs font-semibold text-[var(--color-accent)] hover:underline"
            >
              {returnableItems.every(i => returnQuantities[i.id] === Number(i.billable_quantity || i.actual_quantity || i.quantity)) ? 'Deselect All' : 'Select All'}
            </button>
          )}
        </div>
        
        <div className="flex flex-col gap-3">
          {items.map(item => {
            const maxQty = Number(item.billable_quantity || item.actual_quantity || item.quantity);
            const returnQty = returnQuantities[item.id] || 0;
            const isSelected = returnQty > 0;
            const isCuttable = notReturnable(item);
            if (isRebuiltScrews(item)) {
              return (
                <div key={item.id} className="flex items-center justify-between gap-3 p-3 rounded-lg border text-sm" style={{ backgroundColor: isAll ? 'var(--color-accent-bg)' : 'var(--bg-secondary)', borderColor: isAll ? 'var(--color-accent)' : 'var(--border-light)' }}>
                  <div>
                    <div className="font-semibold text-[var(--text-primary)]">{lineName(item)}</div>
                    <div className="text-xs text-[var(--text-secondary)] tabular-nums">₹{formatINR(Number(item.price_at_sale), 2)} (old bill)</div>
                  </div>
                  <span className="text-xs font-semibold px-2.5 py-1 rounded-md bg-[var(--bg-tertiary)] border border-[var(--border-light)] text-[var(--text-secondary)] text-right">
                    {isAll ? 'Refunded with the full bill' : 'Refunded only with the full bill'}
                  </span>
                </div>
              );
            }

            return (
              <div key={item.id} className="flex flex-col gap-2 p-3 rounded-lg border transition-colors tabular-nums" style={{ backgroundColor: isSelected ? 'var(--color-accent-bg)' : 'var(--bg-secondary)', borderColor: isSelected ? 'var(--color-accent)' : 'var(--border-light)' }}>
                {/* Phones: the quantity buttons go under the name, so long names keep their width */}
                <div className="flex items-center justify-between gap-2 max-md:flex-col max-md:items-stretch">
                  <label className={`flex items-center gap-3 flex-1 min-w-0 ${isCuttable ? 'cursor-not-allowed opacity-60' : 'cursor-pointer'}`} onClick={(e) => { e.preventDefault(); if (!isCuttable) handleCheckbox(item); }}>
                    <input 
                      type="checkbox" 
                      checked={isSelected} 
                      readOnly
                      disabled={isCuttable}
                      className="w-4 h-4 rounded-md cursor-pointer pointer-events-none"
                      style={{ accentColor: 'var(--color-accent)' }}
                    />
                    <div>
                      <div className="text-sm font-semibold text-[var(--text-primary)]">{lineName(item)}</div>
                      <div className="text-xs text-[var(--text-secondary)] tabular-nums">
                        {Number(item.free_amount) > 0
                          ? `Given free (₹${formatINR(Number(item.free_amount), 2)}) · nothing to refund`
                          : `${showroom ? 'Value' : 'Sold at'}: ₹${formatINR(Number(item.price_at_sale), 2)}/${unitText(item.unit)}`}
                      </div>
                    </div>
                  </label>

                  {isCuttable ? (
                    <div className="flex items-center">
                      <span className="text-xs font-semibold px-2.5 py-1 rounded-md bg-[var(--bg-tertiary)] border border-[var(--border-light)] text-[var(--text-secondary)]">
                        Non-returnable (Cut Item)
                      </span>
                    </div>
                  ) : (
                    <div className="flex items-center gap-2 max-md:self-end">
                      <button 
                        type="button"
                        onClick={() => handleQtyChange(item, -1)} 
                        disabled={returnQty <= 0} 
                        className="tap-area relative w-7 h-7 max-md:w-10 max-md:h-10 rounded-md border border-[var(--border-medium)] flex items-center justify-center bg-[var(--bg-secondary)] text-[var(--text-primary)] disabled:opacity-40 hover:bg-[var(--bg-hover)] transition-colors text-sm font-bold"
                      >
                        -
                      </button>
                      <input
                        type="number" inputMode="decimal"
                        aria-label={`Quantity of ${lineName(item)} to return`}
                        min="0"
                        max={maxQty}
                        value={returnQty}
                        onChange={(e) => {
                          const val = Number(e.target.value);
                          if (val >= 0 && val <= maxQty) {
                            setReturnQuantities(prev => {
                              const updated = { ...prev, [item.id]: val };
                              if (val === 0) delete updated[item.id];
                              return updated;
                            });
                          }
                        }}
                        className="w-12 h-7 max-md:h-10 text-center font-bold text-sm rounded-md border border-[var(--border-medium)] bg-[var(--bg-input)] text-[var(--text-primary)] focus:outline-none"
                      />
                      <button 
                        type="button"
                        onClick={() => handleQtyChange(item, 1)} 
                        disabled={returnQty >= maxQty} 
                        className="tap-area relative w-7 h-7 max-md:w-10 max-md:h-10 rounded-md border border-[var(--border-medium)] flex items-center justify-center bg-[var(--bg-secondary)] text-[var(--text-primary)] disabled:opacity-40 hover:bg-[var(--bg-hover)] transition-colors text-sm font-bold"
                      >
                        +
                      </button>
                    </div>
                  )}
                </div>
                
                <div className="flex justify-between items-center text-xs pt-2 border-t border-[var(--border-light)]">
                  <span className="text-[var(--text-secondary)]">{showroom ? 'Sent' : 'Purchased'}: {maxQty} {unitText(item.unit)}</span>
                  {!isCuttable && (
                    <span className="font-bold text-[var(--text-primary)] tabular-nums">{showroom ? 'Value' : 'Item Refund'}: ₹{formatINR((Number(item.price_at_sale) * returnQty), 2)}</span>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      </div>

    </Modal>
  );
}
