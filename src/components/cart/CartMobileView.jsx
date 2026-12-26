import React from 'react';
import { ArrowLeft, Trash2 } from 'lucide-react';
import { buttonClass } from '../ui/Button';
import { formatINR } from '../../utils';

/** Mobile cart view */
import { useCart } from '../../contexts/CartContext';
import { useApp } from '../../AppContext';
import { formatUnitBadge, emptyCartTitle } from './CartTable';
import useScanFlash, { scanFlashClass } from './useScanFlash';

const CartMobileView = React.memo(function CartMobileView({ 
  activeTab, 
  onUpdateQuantity, 
  onCustomPriceChange,
  onCustomTotalChange,
  onCustomPriceBlur,
  onRemoveItem,
  onCancelHeldCart,
  onDiscardWorkerCart,
  onBackToLocal
}) {
  const { cart, activeCartTab, cancelHeldCart, switchCartTab } = useCart();
  const { userRole } = useApp();
  const scanFlash = useScanFlash(cart, activeCartTab);
  if (cart.length === 0) {
    const isWorkerCart = Boolean(activeCartTab && activeCartTab !== 'local' && !activeCartTab.startsWith('held_') && onDiscardWorkerCart);
    if (activeCartTab && (activeCartTab.startsWith('held_') || isWorkerCart)) {
      return (
        <div className="p-8 h-full min-h-full text-center flex flex-col items-center justify-center">
          <div className="w-12 h-12 rounded-full flex items-center justify-center mb-3 bg-[var(--color-error-bg)] text-[var(--color-error)]">
            <Trash2 className="w-6 h-6" aria-hidden="true" />
          </div>
          <p className="text-base font-bold mb-1 text-[var(--text-primary)]">{isWorkerCart ? 'This Worker Cart is Empty' : 'This Held Cart is Empty'}</p>
          <p className="text-xs mb-4 text-[var(--text-tertiary)]">{isWorkerCart ? 'All items have been removed from this worker cart.' : 'All items have been removed from this held cart.'}</p>
          <div className="flex flex-col w-full gap-2">
            <button
              type="button"
              onClick={() => isWorkerCart ? onDiscardWorkerCart() : (onCancelHeldCart ? onCancelHeldCart(activeCartTab) : cancelHeldCart(activeCartTab))}
              className={buttonClass({ variant: 'danger', size: 'lg', fullWidth: true })}
            >
              <Trash2 className="w-4 h-4" aria-hidden="true" />
              {isWorkerCart ? 'Discard Worker Cart' : 'Cancel & Delete Held Cart'}
            </button>
            <button
              type="button"
              onClick={() => onBackToLocal ? onBackToLocal() : switchCartTab('local')}
              className={buttonClass({ variant: 'secondary', size: 'lg', fullWidth: true })}
            >
              <ArrowLeft className="w-4 h-4" aria-hidden="true" />
              Back to Local Cart
            </button>
          </div>
        </div>
      );
    }
    return (
      <div className="p-10 h-full min-h-full flex flex-col items-center justify-center text-center">
        <p className="text-sm font-semibold mb-1 text-[var(--text-secondary)]">{emptyCartTitle(activeTab)}</p>
        <p className="text-xs text-[var(--text-tertiary)]">Scan an item, or search for it above</p>
      </div>
    );
  }

  if (activeTab === 'receive' || activeTab === 'transfer') {
    return cart.map((item) => (
      <div key={item.id} className={`px-3 py-2.5 flex flex-col gap-2 animate-fade-in ${scanFlashClass(scanFlash, item.id)}`} style={{ borderBottom: '1px solid var(--border-medium)' }}>
        <div className="flex justify-between items-start gap-3">
          <div className="min-w-0 flex-1">
            <p className="text-sm font-semibold leading-snug break-words text-[var(--text-primary)]">{item.name}</p>
            <p className="font-mono text-xs mt-0.5 text-[var(--color-accent)]">#{item.scanned_barcode || item.barcode}</p>
          </div>
          <button
            type="button"
            onClick={() => onRemoveItem(item.id)}
            aria-label={`Remove ${item.name}`}
            title={`Remove ${item.name}`}
            className="tap-area relative p-1 shrink-0 text-[var(--text-secondary)] hover:text-[var(--color-error)] active:text-[var(--color-error)]"
          >
            <Trash2 className="w-4 h-4" aria-hidden="true" />
          </button>
        </div>
        <div className="flex justify-between items-center gap-3">
          <div className="flex items-center gap-2">
            <div className="inline-flex items-center rounded-lg border border-[var(--border-medium)] bg-[var(--bg-tertiary)] overflow-hidden shadow-sm">
              <button type="button" onMouseDown={(e) => e.preventDefault()} onClick={() => onUpdateQuantity(item.id, Number(item.quantity) - 1)} aria-label={`Decrease ${item.name} quantity`} className="w-11 h-11 flex items-center justify-center text-lg font-semibold text-[var(--text-secondary)] active:bg-[var(--bg-hover)] border-r border-[var(--border-medium)] select-none" style={{ borderRadius: 0 }}>-</button>
              <input
                type="number" inputMode="decimal"
                min="0"
                step="any"
                value={item.quantity}
                onChange={(e) => onUpdateQuantity(item.id, e.target.value)}
                aria-label={`${item.name} quantity`}
                className="compact-field qty-field w-16 h-11 text-center text-base font-bold bg-transparent text-[var(--text-primary)] rounded-none focus:outline-none focus:bg-[var(--bg-secondary)] p-0 appearance-none m-0"
                style={{ borderRadius: 0, border: 'none', boxShadow: 'none', outline: 'none' }}
              />
              <button type="button" onMouseDown={(e) => e.preventDefault()} onClick={() => onUpdateQuantity(item.id, Number(item.quantity) + 1)} aria-label={`Increase ${item.name} quantity`} className="w-11 h-11 flex items-center justify-center text-lg font-semibold text-[var(--text-secondary)] active:bg-[var(--bg-hover)] border-l border-[var(--border-medium)] select-none" style={{ borderRadius: 0 }}>+</button>
            </div>
            <span className="text-sm text-[var(--text-secondary)]">
              {formatUnitBadge(item.unit)}
            </span>
          </div>
          {activeTab === 'receive' && (
            <span className="text-sm font-medium text-[var(--text-secondary)] tabular-nums">
              MRP ₹{formatINR(Number(item.selling_price !== undefined ? item.selling_price : item.price || 0), 2)}
            </span>
          )}
        </div>
      </div>
    ));
  }

  return cart.map((item) => {
    const safeQty = item.quantity === '' ? 0 : Number(item.quantity);
    const billableQty = item.billableQuantity !== undefined && item.billableQuantity !== '' ? Number(item.billableQuantity) : safeQty;
    const sellPrice = item.customPriceInput !== undefined && item.customPriceInput !== '' ? Number(item.customPriceInput) : Number(item.price || 0);
    const isScrewItem = Boolean(item.is_screw || item.barcode === 'SCREWS');
    const itemMsp = Number(item.msp_price) || Number(item.msp) || Number(item.cost_price) || 0;
    const isItemBelowMsp = !isScrewItem && activeTab === 'checkout' && itemMsp > 0 && sellPrice < itemMsp;
    const isLooseKgUnit = Boolean(item.is_loose_item && ['KG', 'KGS', 'GRAMS', 'GRAM', 'G', 'GM'].includes(String(item.unit || '').toUpperCase()));
    const canEditPrice = activeTab === 'checkout' && typeof onCustomPriceChange === 'function' && typeof onCustomPriceBlur === 'function';
    const canEditTotal = activeTab === 'checkout' && typeof onCustomTotalChange === 'function' && typeof onCustomPriceBlur === 'function';
    // Room for the longest amount: price and total move to their own line instead of being cut off
    const priceText = item.customPriceInput !== undefined ? String(item.customPriceInput) : Number(item.price || 0).toFixed(2);
    const totalText = item.customTotalInput !== undefined ? String(item.customTotalInput) : (sellPrice * billableQty).toFixed(2);
    const amountsMinWidth = `${2 * (Math.max(priceText.length, totalText.length, 6) * 0.62 + 1.9) + 0.5}rem`;
    const blurOnEnter = (e) => { if (e.key === 'Enter') e.currentTarget.blur(); };
    return (
      <div key={item.id} className={`px-3 py-2.5 flex flex-col gap-2 animate-fade-in ${scanFlashClass(scanFlash, item.id)}`} style={{ borderBottom: '1px solid var(--border-light)' }}>
        <div className="flex justify-between items-start">
          <div className="pr-2 flex-1">
            <div className="flex justify-between items-start w-full">
              <p className="text-sm font-semibold text-[var(--text-primary)]">{item.name || (item.is_screw || item.barcode === 'SCREWS' ? 'Screws' : 'Item')}</p>
              <button type="button" onClick={() => onRemoveItem(item.id)} className="tap-area relative  text-[var(--text-secondary)] hover:bg-[var(--color-error-bg)] hover:text-[var(--color-error)]" aria-label={`Remove ${item.name}`} title={`Remove ${item.name}`}>
                <Trash2 className="w-4 h-4" aria-hidden="true" />
              </button>
            </div>
            {item.pieceLength && (
              <p className="text-2xs font-semibold mt-1 text-[var(--text-tertiary)]">Length per piece: {item.pieceLength} {item.unit}</p>
            )}
            <div className="mt-0.5 flex flex-wrap items-baseline gap-x-3 text-xs">
            <span className="font-mono text-[var(--color-accent)]">#{item.scanned_barcode || item.barcode}</span>
            {activeTab === 'checkout' && !item.is_screw && item.barcode !== 'SCREWS' && (
              <span className="font-medium text-[var(--text-secondary)] tabular-nums">
                MRP: ₹{formatINR(Number(item.price || 0), 2)}{item.is_loose_item && item.unit?.toUpperCase() === 'KG' ? '/kg' : ''} • <span tabIndex={-1} className="outline-none group/msp cursor-help tabular-nums">MSP: {userRole === 'owner' ? `₹${formatINR(Number(item.msp_price !== undefined ? item.msp_price : item.msp || 0), 2)}${item.is_loose_item && item.unit?.toUpperCase() === 'KG' ? '/kg' : ''}` : <span className="transition-all duration-300"><span className="group-hover/msp:hidden group-focus/msp:hidden">***</span><span className="hidden group-hover/msp:inline group-focus/msp:inline tabular-nums">₹{formatINR(Number(item.msp_price !== undefined ? item.msp_price : item.msp || 0), 2)}{item.is_loose_item && item.unit?.toUpperCase() === 'KG' ? '/kg' : ''}</span></span>}</span>
              </span>
            )}
            </div>
          </div>
          {activeTab === 'checkout' && !canEditTotal && (
            <p className="text-base font-bold text-[var(--text-primary)] tabular-nums">₹{formatINR((sellPrice * billableQty), 2)}</p>
          )}
        </div>
        {/* Quantity, price and total on one line; they wrap only when the screen is too narrow */}
        <div className="flex flex-wrap items-end gap-2">
        <div className="shrink-0 flex flex-col gap-1">
          <span aria-hidden="true" className="text-2xs font-semibold uppercase tracking-wider text-[var(--text-secondary)]">
            Qty{isScrewItem || isLooseKgUnit ? '' : ` (${formatUnitBadge(item.unit)})`}
          </span>
          {item.is_cuttable ? (
            <div className="flex items-center">
              <div className="flex items-center gap-1.5">
                <div className="inline-flex items-center rounded-lg border border-[var(--border-medium)] bg-[var(--bg-input)] overflow-hidden shadow-sm">
                  <button 
                    type="button" 
                    onMouseDown={(e) => e.preventDefault()} 
                    onClick={() => onUpdateQuantity(item.id, Math.max(Math.min(1, safeQty), safeQty - 1))} 
                    className="w-10 h-11 flex items-center justify-center text-lg font-semibold text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] active:bg-[var(--bg-secondary)] transition-colors border-r border-[var(--border-medium)] select-none"
                    style={{ borderRadius: 0 }}
                    aria-label="Decrease quantity" title="Decrease quantity"
                  >
                    -
                  </button>
                  <input
                    type="number" inputMode="decimal"
                    step="any"
                    min="0"
                    value={item.quantity}
                    onChange={(e) => onUpdateQuantity(item.id, e.target.value)}
                    className="compact-field qty-field w-14 h-11 text-center font-bold text-sm bg-transparent text-[var(--text-primary)] rounded-none !border-none !shadow-none !outline-none focus:!outline-none focus:!border-none focus:!shadow-none focus:bg-[var(--bg-secondary)] transition-colors p-0 [appearance:textfield] [&::-webkit-outer-spin-button]:appearance-none [&::-webkit-inner-spin-button]:appearance-none"
                    style={{ borderRadius: 0, border: 'none', boxShadow: 'none', outline: 'none' }}
                    aria-label={`${item.name} quantity`}
                  />
                  <button 
                    type="button" 
                    onMouseDown={(e) => e.preventDefault()} 
                    onClick={() => onUpdateQuantity(item.id, safeQty + 1)} 
                    className="w-10 h-11 flex items-center justify-center text-lg font-semibold text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] active:bg-[var(--bg-secondary)] transition-colors border-l border-[var(--border-medium)] select-none"
                    style={{ borderRadius: 0 }}
                    aria-label="Increase quantity" title="Increase quantity"
                  >
                    +
                  </button>
                </div>
              </div>
            </div>
          ) : (
            <div className="flex items-center">
              <div className="flex items-center gap-1.5">
                {(() => {
                  const isLooseKg = Boolean(
                    item.is_loose_item && (
                      item.unit?.toUpperCase() === 'KG' || 
                      item.unit?.toUpperCase() === 'KGS' || 
                      item.unit?.toUpperCase() === 'GRAMS' || 
                      item.unit?.toUpperCase() === 'GRAM' || 
                      item.unit?.toUpperCase() === 'G' || 
                      item.unit?.toUpperCase() === 'GM'
                    )
                  );

                  if (activeTab === 'checkout' && isLooseKg) {
                    const currentGrams = item.grams !== undefined && item.grams !== '' ? item.grams : (item.quantity !== '' ? Math.round(Number(item.quantity) * 1000) : '');
                    return (
                      <div className="flex flex-col items-start">
                        <div className="flex items-center gap-1.5">
                          <button
                            type="button"
                            onMouseDown={(e) => e.preventDefault()}
                            onClick={() => {
                              const nextGrams = Math.max(0, (Number(currentGrams) || 0) - 50);
                              onUpdateQuantity(item.id, nextGrams === 0 ? 0 : nextGrams / 1000, nextGrams);
                            }}
                            className="w-9 h-11 flex items-center justify-center font-bold text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] transition-colors border border-[var(--border-medium)] rounded-md bg-[var(--bg-tertiary)] shadow-sm cursor-pointer"
                            aria-label={`Decrease ${item.name} quantity by 50g`}
                            title="-50g"
                          >
                            -
                          </button>
                          <div className="inline-flex items-center h-11 bg-[var(--bg-tertiary)] border border-[var(--border-medium)] rounded-md px-2 focus-within:border-[var(--color-accent)] focus-within:ring-1 focus-within:ring-[var(--color-accent)] transition-all shadow-sm" style={{ boxShadow: '0 1px 2px rgba(0,0,0,0.1) inset' }}>
                            <input
                              type="number" inputMode="decimal"
                              step="1"
                              min="0"
                              value={currentGrams}
                              onChange={(e) => {
                                const val = e.target.value;
                                if (val === '') {
                                  onUpdateQuantity(item.id, '', '');
                                } else {
                                  const g = Math.max(0, Number(val));
                                  onUpdateQuantity(item.id, g / 1000, g);
                                }
                              }}
                              className="compact-field qty-field w-14 h-full text-sm font-bold text-center bg-transparent text-[var(--text-primary)] focus:outline-none p-0 [appearance:textfield] [&::-webkit-outer-spin-button]:appearance-none [&::-webkit-inner-spin-button]:appearance-none"
                              style={{ border: 'none', boxShadow: 'none', background: 'transparent', borderRadius: 0 }}
                              aria-label={`${item.name} quantity in grams`}
                            />
                            <span className="text-2xs font-semibold pointer-events-none text-[var(--text-tertiary)] ml-1 shrink-0 select-none">
                              g
                            </span>
                          </div>
                          <button
                            type="button"
                            onMouseDown={(e) => e.preventDefault()}
                            onClick={() => {
                              const nextGrams = (Number(currentGrams) || 0) + 50;
                              onUpdateQuantity(item.id, nextGrams / 1000, nextGrams);
                            }}
                            className="w-9 h-11 flex items-center justify-center font-bold text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] transition-colors border border-[var(--border-medium)] rounded-md bg-[var(--bg-tertiary)] shadow-sm cursor-pointer"
                            aria-label={`Increase ${item.name} quantity by 50g`}
                            title="+50g"
                          >
                            +
                          </button>
                        </div>
                      </div>
                    );
                  }

                  if (item.is_screw || item.barcode === 'SCREWS') {
                    return (
                      <div className="w-20 h-11 flex items-center justify-center text-xs font-semibold bg-[var(--bg-tertiary)] border border-[var(--border-medium)] rounded-md text-[var(--text-secondary)]">
                        1 SET
                      </div>
                    );
                  }

                  return (
                    <div className="flex flex-col items-center">
                      <div className="inline-flex items-center rounded-lg border border-[var(--border-medium)] bg-[var(--bg-tertiary)] overflow-hidden shadow-sm">
                        <button type="button" onMouseDown={(e) => e.preventDefault()} onClick={() => onUpdateQuantity(item.id, safeQty - 1)} className="w-10 h-11 flex items-center justify-center text-base font-semibold text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] active:bg-[var(--bg-secondary)] transition-colors cursor-pointer border-r border-[var(--border-medium)] select-none" style={{ borderRadius: 0 }} aria-label={`Decrease ${item.name} quantity`} title={`Decrease ${item.name} quantity`}>-</button>
                        <input type="number" inputMode="decimal" step="any" min="0" value={item.quantity} onChange={(e) => onUpdateQuantity(item.id, e.target.value)} className="compact-field qty-field w-12 h-11 text-sm font-bold text-center bg-transparent text-[var(--text-primary)] rounded-none !border-none !shadow-none !outline-none focus:!outline-none focus:!border-none focus:!shadow-none focus:bg-[var(--bg-secondary)] transition-colors p-0 [appearance:textfield] [&::-webkit-outer-spin-button]:appearance-none [&::-webkit-inner-spin-button]:appearance-none" style={{ borderRadius: 0, border: 'none', boxShadow: 'none', outline: 'none' }} aria-label={`${item.name} quantity`} />
                        <button type="button" onMouseDown={(e) => e.preventDefault()} onClick={() => onUpdateQuantity(item.id, safeQty + 1)} className="w-10 h-11 flex items-center justify-center text-base font-semibold text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] active:bg-[var(--bg-secondary)] transition-colors cursor-pointer border-l border-[var(--border-medium)] select-none" style={{ borderRadius: 0 }} aria-label={`Increase ${item.name} quantity`} title={`Increase ${item.name} quantity`}>+</button>
                      </div>
                    </div>
                  );
                })()}
              </div>
            </div>
          )}
        </div>
        {(canEditPrice || canEditTotal) && (
          <div className="flex-1 grid grid-cols-2 gap-2 items-start self-start" style={{ minWidth: amountsMinWidth }}>
            {canEditPrice && !isScrewItem ? (
              <div className="flex flex-col gap-1 min-w-0">
                <span aria-hidden="true" className="text-2xs font-semibold uppercase tracking-wider text-[var(--text-secondary)] tabular-nums">
                  Price (₹){isLooseKgUnit ? ' / kg' : ''}
                </span>
                <span className="relative flex items-center">
                  <span className="absolute left-2 text-xs font-bold pointer-events-none text-[var(--text-tertiary)] tabular-nums">₹</span>
                  <input
                    type="number" inputMode="decimal"
                    step="0.01"
                    min={itemMsp > 0 ? itemMsp : 0}
                    value={item.customPriceInput !== undefined ? (typeof item.customPriceInput === 'number' ? item.customPriceInput.toFixed(2) : item.customPriceInput) : Number(item.price || 0).toFixed(2)}
                    onChange={(e) => onCustomPriceChange(item.id, e.target.value)}
                    onBlur={() => onCustomPriceBlur(item.id)}
                    onKeyDown={blurOnEnter}
                    onFocus={(e) => e.currentTarget.select()}
                    placeholder="0.00"
                    className="w-full h-11 pl-5 pr-1 rupee-field text-sm font-bold text-center focus:outline-none rounded-md bg-[var(--bg-tertiary)] focus:ring-1 focus:ring-[var(--color-accent)] [appearance:textfield] [&::-webkit-outer-spin-button]:appearance-none [&::-webkit-inner-spin-button]:appearance-none"
                    style={{
                      border: isItemBelowMsp ? '1px solid var(--color-error)' : '1px solid var(--border-medium)',
                      color: isItemBelowMsp ? 'var(--color-error)' : 'var(--text-primary)'
                    }}
                    aria-label={`${item.name} price`}
                  />
                </span>
                {isItemBelowMsp && (
                  <span className="text-sm font-semibold leading-none text-[var(--color-error)] tabular-nums">Min: ₹{formatINR(itemMsp, 2)}</span>
                )}
              </div>
            ) : <span aria-hidden="true" />}
            {canEditTotal && (
              <div className="flex flex-col gap-1 min-w-0">
                <span aria-hidden="true" className="text-2xs font-semibold uppercase tracking-wider text-[var(--text-secondary)] tabular-nums">Total (₹)</span>
                <span className="relative flex items-center">
                  <span className="absolute left-2 text-xs font-bold pointer-events-none text-[var(--text-tertiary)] tabular-nums">₹</span>
                  <input
                    type="number" inputMode="decimal"
                    step="0.01"
                    value={item.customTotalInput !== undefined ? item.customTotalInput : (sellPrice * billableQty).toFixed(2)}
                    onChange={(e) => onCustomTotalChange(item.id, e.target.value, billableQty)}
                    onBlur={() => onCustomPriceBlur(item.id)}
                    onKeyDown={blurOnEnter}
                    onFocus={(e) => e.currentTarget.select()}
                    placeholder="0.00"
                    className="w-full h-11 pl-5 pr-1 rupee-field text-sm font-bold text-center focus:outline-none rounded-md bg-[var(--bg-tertiary)] focus:ring-1 focus:ring-[var(--color-accent)] [appearance:textfield] [&::-webkit-outer-spin-button]:appearance-none [&::-webkit-inner-spin-button]:appearance-none"
                    style={{
                      border: isItemBelowMsp ? '1px solid var(--color-error)' : '1px solid var(--border-medium)',
                      color: 'var(--text-primary)'
                    }}
                    aria-label={`${item.name} total`}
                  />
                </span>
                {safeQty !== billableQty && (
                  <span className="text-sm text-[var(--text-secondary)] leading-none">Billed: {billableQty} {item.unit}</span>
                )}
              </div>
            )}
          </div>
        )}
        </div>
      </div>
    );
  });
});

export default CartMobileView;
