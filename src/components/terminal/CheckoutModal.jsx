import { useEffect, useRef, useState } from 'react';
import { formatINR, maxFinalAmount } from '../../utils';
import { Modal, Button } from '../ui';
import { useLatest } from '../../hooks/useLatest';
import { findCustomerName, phoneKey } from '../../services/customers';

import { Info } from 'lucide-react';
/** The lowest total the cashier may accept. Hidden until pressed or hovered: the customer can see this screen. */
function LowestPrice({ amount }) {
  const [shown, setShown] = useState(false);
  return (
    <button
      type="button"
      tabIndex={-1}
      // Keep the cursor in the amount box, so Enter still completes the sale
      onMouseDown={(e) => e.preventDefault()}
      onClick={() => setShown(v => !v)}
      onMouseLeave={() => setShown(false)}
      aria-label={shown ? 'Hide the lowest allowed price' : 'Show the lowest allowed price'}
      title="Lowest allowed price (press to show)"
      className="tap-area relative cursor-pointer tabular-nums underline decoration-dotted underline-offset-2"
    >
      Lowest: {shown ? `₹${formatINR(amount, 2)}` : '***'}
    </button>
  );
}

/**
 * Fills in a regular customer's name from their last bill once the phone number is complete.
 * A name the cashier typed is never replaced, and changing the number takes the filled name away
 * again so it can't end up on somebody else's bill. Returns the name that was filled in.
 */
function useRememberedName({ isOpen, phone, name, setCheckoutModal }) {
  const [filledName, setFilledName] = useState(null);
  const filled = useRef(null); // { key, name }
  const nameRef = useLatest(name);
  const setModalRef = useLatest(setCheckoutModal);
  const key = isOpen ? phoneKey(phone) : '';
  useEffect(() => {
    const before = filled.current;
    if (before && before.key !== key) {
      filled.current = null;
      if (isOpen) setModalRef.current(prev => (prev.customerName === before.name ? { ...prev, customerName: '' } : prev));
    }
    if (!key) return undefined;
    let current = true;
    const timer = setTimeout(async () => {
      const found = await findCustomerName(key);
      if (!current || !found || String(nameRef.current || '').trim()) return;
      filled.current = { key, name: found };
      setFilledName(found);
      setModalRef.current(prev => ({ ...prev, customerName: found }));
    }, 200);
    return () => { current = false; clearTimeout(timer); };
  }, [isOpen, key, nameRef, setModalRef]);
  return filledName;
}

export default function CheckoutModal({
  isOpen,
  onClose,
  checkoutModal,
  setCheckoutModal,
  activeTotal,
  cartTotal,
  minPossibleTotal,
  screwPrice = 0,
  freeScrewValue = 0,
  isCheckingOut,
  onCompleteTransaction,
  getQuickTenderOptions
}) {
  const filledName = useRememberedName({ isOpen, phone: checkoutModal?.customerPhone, name: checkoutModal?.customerName, setCheckoutModal });
  if (!isOpen) return null;

  const isInvalidNegotiatedTotal = checkoutModal.paymentMethod !== 'SHOWROOM' && checkoutModal.negotiatedTotal !== '' && (
    Number(checkoutModal.negotiatedTotal) < minPossibleTotal || 
    Number(checkoutModal.negotiatedTotal) < screwPrice
  );

  const isShowroom = checkoutModal.paymentMethod === 'SHOWROOM';
  const isAboveSystemTotal = !isShowroom && checkoutModal.negotiatedTotal !== '' && Number(checkoutModal.negotiatedTotal) > maxFinalAmount(cartTotal);
  const inputBase = 'w-full px-3 rounded-md bg-[var(--bg-input)] text-[var(--text-input)] placeholder:text-[var(--text-tertiary)] border focus:outline-none focus:border-[var(--color-accent)]';

  return (
    <Modal
      onClose={onClose}
      title="Checkout Payment"
      titleId="checkout-title"
      size="lg"
      zIndex={100}
      closeOnEsc={false}
      focusFirst={false}
      restoreFocus={false}
      bodyClassName="p-4 sm:p-5 short:p-3!"
      footer={(
        <div className="w-full flex flex-col gap-2">
          {checkoutModal.error && (
            <p className="text-sm font-semibold text-center text-[var(--color-error)]">
              {checkoutModal.error}
            </p>
          )}
          <div className="flex justify-end gap-2">
            <Button variant="secondary" size="lg" onClick={onClose} disabled={isCheckingOut} className="flex-1 sm:flex-none" title="Cancel (Esc)">
              Cancel
            </Button>
            <Button
              variant={isShowroom ? 'warning' : 'primary'}
              size="lg"
              onClick={onCompleteTransaction}
              disabled={isInvalidNegotiatedTotal || isAboveSystemTotal}
              loading={isCheckingOut}
              title={isInvalidNegotiatedTotal ? `Cannot complete sale: the final amount is below the lowest allowed price` : isAboveSystemTotal ? 'Cannot complete sale: the final amount is more than the cart total' : 'Enter'}
              className="flex-1 sm:flex-none min-w-[180px]"
            >
              <span>{isShowroom ? 'Send to Showroom' : 'Complete Sale'}</span>
            </Button>
          </div>
        </div>
      )}
    >
        {/* Phone held sideways: amount and customer on the left, how it is paid on the right */}
        <div className="short:grid short:grid-cols-2 short:gap-x-5 short:items-start">
          <div className="short:col-start-1">
          <div className="flex justify-between items-end mb-4 pb-3 short:mb-2 short:pb-2 border-b border-b-[var(--border-light)]">
            <span className="text-xs font-semibold uppercase tracking-wider text-[var(--text-secondary)]">Total Due</span>
            <span className="text-3xl sm:text-4xl short:text-2xl! font-semibold tabular-nums text-[var(--color-accent)]" aria-live="polite">₹{formatINR(activeTotal, 2)}</span>
          </div>
          
          {/* Showroom dispatch is a stock movement, not a sale: no negotiated amount / MSP rules */}
          {checkoutModal.paymentMethod !== 'SHOWROOM' && (
          <div className="mb-3.5">
            <div className="mb-1.5 flex flex-wrap justify-between items-baseline gap-x-3 gap-y-0.5 text-xs">
              <label htmlFor="negotiated-total" className="font-semibold whitespace-nowrap text-[var(--text-secondary)]">Final Negotiated Amount (₹)</label>
              <span className="text-[var(--text-tertiary)] whitespace-nowrap tabular-nums">
                Cart total: ₹{formatINR(cartTotal, 2)}
                {minPossibleTotal > 0 && <> · <LowestPrice amount={minPossibleTotal} /></>}
              </span>
            </div>
            <input 
              id="negotiated-total" 
              type="number" inputMode="decimal" 
              step="any" 
              min="0" 
              autoFocus
              onFocus={(e) => e.target.select()}
              value={checkoutModal.negotiatedTotal} 
              onChange={(e) => { 
                const v = parseFloat(e.target.value); 
                setCheckoutModal({ ...checkoutModal, error: '', negotiatedTotal: (isNaN(v) || v < 0) ? '' : e.target.value });
              }} 
              placeholder={`e.g. ${Math.floor(cartTotal)}`} 
              className={`${inputBase} h-12 text-xl font-bold tabular-nums`} 
              style={{ 
                border: (checkoutModal.error || (checkoutModal.negotiatedTotal !== '' && (Number(checkoutModal.negotiatedTotal) < minPossibleTotal || Number(checkoutModal.negotiatedTotal) < screwPrice))) 
                  ? '1px solid var(--color-error)' 
                  : '1px solid var(--border-input)', 
                backgroundColor: 'var(--bg-input)', 
                color: 'var(--text-input)' 
              }} 
            />
            {screwPrice > 0 && (
              <div className="mt-1.5 flex items-center justify-between text-xs font-semibold px-2.5 py-1.5 rounded-md bg-[var(--bg-tertiary)] border border-[var(--border-light)] text-[var(--text-secondary)]">
                <span>Hardware: ₹{formatINR(screwPrice, 2)} (Fixed price)</span>
                <span className="text-xs text-[var(--text-tertiary)] font-normal">Discount applies to other items only</span>
              </div>
            )}
            {freeScrewValue > 0 && (
              <div className="mt-1.5 flex items-center justify-between text-xs font-semibold px-2.5 py-1.5 rounded-md border bg-[var(--color-success-bg)] border-[var(--color-success)] text-[var(--color-success)]">
                <span>Hardware: FREE (₹{formatINR(freeScrewValue, 2)})</span>
                <span className="text-xs font-normal">Not added to the total</span>
              </div>
            )}
            {isAboveSystemTotal && (
              <p className="text-xs font-semibold mt-1.5 leading-snug text-[var(--color-error)] tabular-nums">
                This is more than the cart total (₹{formatINR(cartTotal, 2)}). Check the amount. To charge more, raise the item's price in the cart.
              </p>
            )}
            {checkoutModal.negotiatedTotal !== '' && Number(checkoutModal.negotiatedTotal) < screwPrice && (
              <p className="text-xs font-semibold mt-1.5 leading-snug text-[var(--color-error)] tabular-nums">
                Warning: Negotiated amount cannot be less than ₹{formatINR(screwPrice, 2)} (Hardware price is fixed at ₹{formatINR(screwPrice, 2)}).
              </p>
            )}
            {checkoutModal.negotiatedTotal !== '' && Number(checkoutModal.negotiatedTotal) < minPossibleTotal && Number(checkoutModal.negotiatedTotal) >= screwPrice && (
              <p className="text-xs font-semibold mt-1.5 leading-snug text-[var(--color-error)] tabular-nums">
                This is below the lowest allowed price{screwPrice > 0 ? ' (hardware included)' : ''}. Tap “Lowest: ***” above to see it.
              </p>
            )}
          </div>
          )}
          </div>

          <div className="mb-3.5 short:col-start-2 short:row-start-1 short:row-span-2">
            <label className="block text-xs font-semibold mb-1.5 text-[var(--text-secondary)]">Payment Method</label>
            <div className="grid grid-cols-2 sm:grid-cols-4 short:grid-cols-2! gap-2 mb-2">
              {[
                { key: 'CASH', label: 'Cash', shortcut: '1' },
                { key: 'UPI', label: 'UPI', shortcut: '2' },
                { key: 'SPLIT', label: 'UPI + Cash', shortcut: '3' },
                { key: 'SHOWROOM', label: 'Showroom', shortcut: '4' },
              ].map(({ key: method, label, shortcut }) => {
                const isSelected = checkoutModal.paymentMethod === method;
                const isShowroomMethod = method === 'SHOWROOM';
                return (
                  <button
                    key={method}
                    type="button"
                    onClick={() => setCheckoutModal({ ...checkoutModal, paymentMethod: method, error: '' })}
                    aria-pressed={isSelected}
                    title={`Shortcut: ${shortcut}`}
                    className={`relative h-11 px-3 sm:px-4 text-sm font-semibold rounded-md transition-colors flex items-center justify-center cursor-pointer ${isSelected ? 'shadow-sm' : 'hover:border-[var(--border-heavy)]'}`}
                    style={{ 
                      backgroundColor: isShowroomMethod
                        ? (isSelected ? 'var(--color-warning-solid)' : 'var(--bg-tertiary)')
                        : (isSelected ? 'var(--color-accent-solid)' : 'var(--bg-tertiary)'),
                      color: isSelected
                        ? (isShowroomMethod ? 'var(--color-warning-on-solid)' : 'var(--text-on-solid)')
                        : 'var(--text-primary)',
                      border: `1px solid ${isShowroomMethod && isSelected ? 'var(--color-warning-solid)' : isSelected ? 'var(--color-accent-solid)' : 'var(--border-medium)'}`
                    }}
                  >
                    <span>{label}</span>
                    <kbd aria-hidden="true" className="hidden md:block absolute top-1 right-1.5 text-xs font-mono font-normal opacity-60">{shortcut}</kbd>
                  </button>
                );
              })}
            </div>
            {checkoutModal.paymentMethod === 'SHOWROOM' && (
              <div className="p-3 mt-2 rounded-md border flex items-start gap-2.5 animate-fade-in bg-[var(--color-warning-bg)] border-[var(--color-warning-border)] text-[var(--color-warning)]">
                <Info className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
                <p className="text-xs font-medium leading-relaxed">
                  Stock transfer to the showroom. Items are removed from store stock (and from inventory value). Not a sale: no payment, revenue or profit is recorded.
                </p>
              </div>
            )}

            {checkoutModal.paymentMethod === 'CASH' && (() => {
              const numCashGiven = Number(checkoutModal.cashGiven || 0);
              const isChange = checkoutModal.cashGiven !== '' && numCashGiven >= activeTotal;
              const isUnderpaid = checkoutModal.cashGiven !== '' && numCashGiven > 0 && numCashGiven < activeTotal;
              const tenderPills = getQuickTenderOptions ? getQuickTenderOptions(activeTotal) : [];

              return (
                <div className="mb-4">
                  <div className="flex justify-between items-center mb-1.5">
                    <label htmlFor="cash-given" className="block text-xs font-semibold  text-[var(--text-secondary)]">
                      Cash Given (Optional)
                    </label>
                  </div>
                  <input 
                    id="cash-given" 
                    type="number" inputMode="decimal" 
                    step="any" 
                    min="0" 
                    value={checkoutModal.cashGiven} 
                    onChange={(e) => { 
                      const v = parseFloat(e.target.value); 
                      setCheckoutModal({ ...checkoutModal, error: '', cashGiven: (isNaN(v) || v < 0) && e.target.value !== '' ? checkoutModal.cashGiven : e.target.value });
                    }} 
                    placeholder="Leave empty if exact, or enter amount" 
                    className={`${inputBase} h-12 text-xl font-bold tabular-nums`} 
                    style={{ border: checkoutModal.error ? '1px solid var(--color-error)' : '1px solid var(--border-input)', backgroundColor: 'var(--bg-input)', color: 'var(--text-input)' }} 
                  />

                  {/* Quick Tender Note Suggestions (higher standard notes) */}
                  {tenderPills.length > 0 && (
                    <div className="flex flex-wrap gap-2 md:gap-1.5 mt-2">
                      {tenderPills.map((pill) => {
                        const isSelected = Number(checkoutModal.cashGiven) === pill.value;
                        return (
                          <button
                            key={pill.value}
                            type="button"
                            onClick={() => setCheckoutModal(prev => ({ ...prev, cashGiven: String(pill.value), error: '' }))}
                            className={`h-11 md:h-8 px-4 md:px-3 rounded-md text-sm md:text-xs font-semibold tabular-nums transition-colors border cursor-pointer ${
                              isSelected
                                ? 'bg-[var(--color-accent-solid)] text-white border-[var(--color-accent-solid)] shadow-sm'
                                : 'bg-[var(--bg-tertiary)] hover:bg-[var(--bg-hover)] text-[var(--text-primary)] border-[var(--border-medium)]'
                            }`}
                          >
                            {pill.label}
                          </button>
                        );
                      })}
                      {checkoutModal.cashGiven !== '' && (
                        <button
                          type="button"
                          onClick={() => setCheckoutModal(prev => ({ ...prev, cashGiven: '', error: '' }))}
                          className="h-11 md:h-8 px-2.5 rounded-md text-xs font-semibold text-[var(--color-error)] hover:bg-[var(--color-error-bg)] transition-colors cursor-pointer border border-transparent"
                        >
                          Clear
                        </button>
                      )}
                    </div>
                  )}
                  
                  {/* Live Change / Shortfall Display */}
                  {isChange && (
                    <div className="mt-3 p-3 rounded-md flex items-center justify-between animate-fade-in bg-[var(--color-success-bg)] border border-[var(--color-success)]">
                      <div className="text-xs font-semibold  text-[var(--color-success)]">Change to Return:</div>
                      <div className="text-3xl font-bold tabular-nums text-[var(--color-success)]">
                        ₹{formatINR((numCashGiven - activeTotal), 2)}
                      </div>
                    </div>
                  )}

                  {isUnderpaid && (
                    <div className="mt-3 p-3 rounded-md flex items-center justify-between animate-fade-in bg-[var(--color-error-bg)] border border-[var(--color-error)]">
                      <div className="text-xs font-semibold  text-[var(--color-error)]">Shortfall (Remaining Due):</div>
                      <div className="text-xl font-bold tabular-nums text-[var(--color-error)]">
                        ₹{formatINR((activeTotal - numCashGiven), 2)}
                      </div>
                    </div>
                  )}
                </div>
              );
            })()}

            {checkoutModal.paymentMethod === 'SPLIT' && (
              <div className="flex gap-4">
                <div className="flex-1">
                  <label htmlFor="split-upi" className="block text-xs font-semibold mb-1.5 text-[var(--text-secondary)] tabular-nums">UPI (₹)</label>
                  <input 
                    id="split-upi" 
                    type="number" inputMode="decimal" 
                    step="any" 
                    min="0" 
                    value={checkoutModal.splitUpi} 
                    onChange={(e) => { 
                      const val = e.target.value; 
                      const v = parseFloat(val); 
                      let newCash = checkoutModal.splitCash; 
                      if (val === '') { 
                        newCash = ''; 
                      } else if (!isNaN(v) && v >= 0) { 
                        newCash = Number(Math.max(0, activeTotal - v).toFixed(2)).toString(); 
                      } 
                      setCheckoutModal({ ...checkoutModal, error: '', splitUpi: (isNaN(v) && val !== '') || v < 0 ? checkoutModal.splitUpi : val, splitCash: newCash });
                    }} 
                    placeholder="0.00" 
                    className={`${inputBase} h-12 text-xl font-bold tabular-nums`} 
                    style={{ border: checkoutModal.error ? '1px solid var(--color-error)' : '1px solid var(--border-input)', backgroundColor: 'var(--bg-input)', color: 'var(--text-input)' }} 
                  />
                </div>
                <div className="flex-1">
                  <label htmlFor="split-cash" className="block text-xs font-semibold mb-1.5 text-[var(--text-secondary)] tabular-nums">Cash (₹)</label>
                  <input 
                    id="split-cash" 
                    type="number" inputMode="decimal" 
                    step="any" 
                    min="0" 
                    value={checkoutModal.splitCash} 
                    onChange={(e) => { 
                      const val = e.target.value; 
                      const v = parseFloat(val); 
                      let newUpi = checkoutModal.splitUpi; 
                      if (val === '') { 
                        newUpi = ''; 
                      } else if (!isNaN(v) && v >= 0) { 
                        newUpi = Number(Math.max(0, activeTotal - v).toFixed(2)).toString(); 
                      } 
                      setCheckoutModal({ ...checkoutModal, error: '', splitCash: (isNaN(v) && val !== '') || v < 0 ? checkoutModal.splitCash : val, splitUpi: newUpi });
                    }} 
                    placeholder="0.00" 
                    className={`${inputBase} h-12 text-xl font-bold tabular-nums`} 
                    style={{ border: checkoutModal.error ? '1px solid var(--color-error)' : '1px solid var(--border-input)', backgroundColor: 'var(--bg-input)', color: 'var(--text-input)' }} 
                  />
                </div>
              </div>
            )}
          </div>

          {/* Optional, so it comes after what every sale needs */}
          <div className="short:col-start-1 grid grid-cols-1 sm:grid-cols-2 gap-3 pt-3.5 border-t border-t-[var(--border-light)]">
            <div>
              <label htmlFor="customer-phone" className="block text-xs font-semibold mb-1.5 text-[var(--text-secondary)]">
                Customer Phone (Optional)
              </label>
              <input 
                id="customer-phone" 
                type="tel" 
                inputMode="tel"
                autoComplete="tel" 
                value={checkoutModal.customerPhone || ''} 
                onChange={(e) => setCheckoutModal({ ...checkoutModal, customerPhone: e.target.value })} 
                placeholder="e.g. 9876543210" 
                className={`${inputBase} h-10 text-sm`} 
                style={{ border: '1px solid var(--border-input)', backgroundColor: 'var(--bg-input)', color: 'var(--text-input)' }} 
              />
            </div>
            <div>
              <label htmlFor="customer-name" className="block text-xs font-semibold mb-1.5 text-[var(--text-secondary)]">
                Customer Name (Optional)
              </label>
              <input 
                id="customer-name" 
                type="text" 
                value={checkoutModal.customerName || ''} 
                onChange={(e) => setCheckoutModal({ ...checkoutModal, customerName: e.target.value })} 
                placeholder="e.g. Ramesh Kumar" 
                className={`${inputBase} h-10 text-sm`} 
                style={{ border: '1px solid var(--border-input)', backgroundColor: 'var(--bg-input)', color: 'var(--text-input)' }} 
              />
              {filledName && filledName === checkoutModal.customerName && (
                <p className="mt-1 text-xs text-[var(--text-secondary)]" role="status">Filled in from the last bill</p>
              )}
            </div>
          </div>
        </div>
    </Modal>
  );
}
