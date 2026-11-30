import { useState, useRef, useEffect, useMemo, useCallback } from 'react';
import { formatINR } from './utils';
import { STORE_LOW_STOCK_THRESHOLD, WAREHOUSE_LOW_STOCK_THRESHOLD } from './constants';
import { createPortal } from 'react-dom';
import { useApp } from './AppContext';
import { buttonClass } from './components/ui';

export default function InventoryRow({ 
  item, 
  viewType, 
  categories, 
  subcategories, 
  isGlobalEditMode, 
  editData, 
  onEditChange, 
  isSelected, 
  onSelect, 
  onRestore, 
  isSelectionMode, 
  onOpenBatchDetails,
  onLongPress 
}) {
  const { isWarehouseDisabled } = useApp();

  // Long-press handling for mobile selection
  const timerRef = useRef(null);
  const startPosRef = useRef({ x: 0, y: 0 });
  const didLongPressRef = useRef(false);
  const [isPressing, setIsPressing] = useState(false);

  const startPress = useCallback((clientX, clientY) => {
    startPosRef.current = { x: clientX, y: clientY };
    didLongPressRef.current = false;
    setIsPressing(true);
    
    if (timerRef.current) clearTimeout(timerRef.current);
    timerRef.current = setTimeout(() => {
      didLongPressRef.current = true;
      setIsPressing(false);
      if (typeof navigator !== 'undefined' && navigator.vibrate) {
        try { navigator.vibrate(50); } catch (_) {}
      }
      if (onLongPress) {
        onLongPress(item.barcode);
      }
    }, 450);
  }, [item.barcode, onLongPress]);

  const movePress = useCallback((clientX, clientY) => {
    const dx = Math.abs(clientX - startPosRef.current.x);
    const dy = Math.abs(clientY - startPosRef.current.y);
    if (dx > 10 || dy > 10) {
      if (timerRef.current) {
        clearTimeout(timerRef.current);
        timerRef.current = null;
      }
      setIsPressing(false);
    }
  }, []);

  const endPress = useCallback(() => {
    if (timerRef.current) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    setIsPressing(false);
  }, []);

  useEffect(() => {
    return () => {
      if (timerRef.current) clearTimeout(timerRef.current);
    };
  }, []);

  const displayUnit = (item.unit?.toLowerCase() === 'kg' || item.unit?.toLowerCase() === 'grams') ? 'kg' : item.unit?.toLowerCase() === 'meter' ? 'm' : item.unit?.toLowerCase() === 'sqft' ? 'sqft' : (item.unit || '');
  const availableSubcategories = subcategories?.filter(sub => sub.category_name === (editData?.category || item.category)) || [];
  const activeBatches = useMemo(() => {
    const seenIds = new Set();
    return (item.batches || [])
      .filter(b => {
        if (b.is_active === false) return false;
        if (b.batch_id) {
          if (seenIds.has(b.batch_id)) return false;
          seenIds.add(b.batch_id);
        }
        return true;
      })
      .sort((a, b) => (a.batch_number || 1) - (b.batch_number || 1));
  }, [item.batches]);

  const totalWhse = activeBatches.length > 0 
    ? activeBatches.reduce((sum, b) => sum + Number(b.stock_warehouse || 0), 0) 
    : Number(item.stock_warehouse || 0);
  const totalStore = isWarehouseDisabled
    ? (activeBatches.length > 0 ? activeBatches.reduce((sum, b) => sum + Number(b.stock_store || 0) + Number(b.stock_warehouse || 0), 0) : (Number(item.stock_store || 0) + Number(item.stock_warehouse || 0)))
    : (activeBatches.length > 0 ? activeBatches.reduce((sum, b) => sum + Number(b.stock_store || 0), 0) : Number(item.stock_store || 0));

  // Red when below the product's own minimum (shop default if none is set), same rule as the
  // low-stock alerts
  const lowStore = totalStore < Number(item.min_quantity_store ?? STORE_LOW_STOCK_THRESHOLD);
  const lowWhse = !isWarehouseDisabled && totalWhse < Number(item.min_quantity_warehouse ?? WAREHOUSE_LOW_STOCK_THRESHOLD);

  // In edit mode: stock of an item with batches is the sum of its batches, so it is changed with
  // Receive Stock or the batch Scrap action, not typed here (that value would never be used)
  const hasBatches = activeBatches.length > 0;
  const batchStockNote = 'Stock is kept per batch. Use Receive Stock to add, or open the item\'s batches to scrap.';
  const stockField = (field, value, className) => (hasBatches ? (
    <div className={`${className} flex items-center justify-center tabular-nums cursor-help`} title={batchStockNote} style={{ border: '1px dashed var(--border-medium)', color: 'var(--text-secondary)' }}>
      {value}
    </div>
  ) : (
    <input type="number" inputMode="decimal" step="any" min="0" value={(editData || item)[field] ?? ''} onChange={e => onEditChange(item.barcode, field, e.target.value)} className={`${className} focus:outline-none`} style={{ border: '1px solid var(--border-medium)', backgroundColor: 'var(--bg-input)', color: 'var(--text-input)' }} />
  ));

  const [popoverPos, setPopoverPos] = useState(null);
  const [isHovered, setIsHovered] = useState(false);
  const hoverTimeoutRef = useRef(null);
  const closeTimeoutRef = useRef(null);
  const tooltipRef = useRef(null);

  const handleMouseEnter = useCallback((e) => {
    if (closeTimeoutRef.current) {
      clearTimeout(closeTimeoutRef.current);
      closeTimeoutRef.current = null;
    }
    if (hoverTimeoutRef.current) clearTimeout(hoverTimeoutRef.current);

    // Notify any other open tooltip to close immediately
    window.dispatchEvent(new CustomEvent('closeBatchTooltip', { detail: item.barcode }));

    const buttonEl = e.currentTarget;

    hoverTimeoutRef.current = setTimeout(() => {
      if (!buttonEl) return;
      const rect = buttonEl.getBoundingClientRect();
      
      const tooltipWidth = 320;
      const buttonCenterX = rect.left + rect.width / 2;
      let finalLeft = Math.round(buttonCenterX - tooltipWidth / 2);
      if (finalLeft < 16) {
        finalLeft = 16;
      } else if (finalLeft + tooltipWidth > window.innerWidth - 16) {
        finalLeft = window.innerWidth - 16 - tooltipWidth;
      }

      const batchCount = Math.max(1, activeBatches.length);
      // Base: header ~58px, padding/borders ~30px -> ~88px + 52px per batch item
      const neededHeight = Math.min(480, 88 + batchCount * 52);

      const spaceBelow = window.innerHeight - rect.bottom;
      const spaceAbove = rect.top;

      // "See first and then open":
      // If lower screen space is less than 320px and upper space has room, ALWAYS open on TOP!
      // Or if space below is less than needed height + 40px buffer, open on TOP!
      const showAbove = (spaceBelow < 320 && spaceAbove > 160) || 
                        (spaceBelow < (neededHeight + 40) && spaceAbove > spaceBelow);

      const availableSpace = showAbove ? (spaceAbove - 16) : (spaceBelow - 16);
      const maxListHeight = Math.max(120, Math.min(460, availableSpace - 88));

      setPopoverPos({
        top: Math.round(showAbove ? rect.top : rect.bottom),
        left: finalLeft,
        showAbove,
        maxListHeight
      });
      setIsHovered(true);
    }, 60);
  }, [activeBatches.length, item.barcode]);

  const handleMouseLeave = useCallback(() => {
    if (hoverTimeoutRef.current) clearTimeout(hoverTimeoutRef.current);
    if (closeTimeoutRef.current) clearTimeout(closeTimeoutRef.current);
    closeTimeoutRef.current = setTimeout(() => {
      setIsHovered(false);
    }, 200);
  }, []);

  const handleTooltipMouseEnter = useCallback(() => {
    if (closeTimeoutRef.current) {
      clearTimeout(closeTimeoutRef.current);
      closeTimeoutRef.current = null;
    }
  }, []);

  const handleTooltipMouseLeave = useCallback(() => {
    if (closeTimeoutRef.current) clearTimeout(closeTimeoutRef.current);
    closeTimeoutRef.current = setTimeout(() => {
      setIsHovered(false);
    }, 200);
  }, []);

  useEffect(() => {
    const handleOtherHover = (e) => {
      if (e.detail !== item.barcode) {
        if (hoverTimeoutRef.current) clearTimeout(hoverTimeoutRef.current);
        if (closeTimeoutRef.current) clearTimeout(closeTimeoutRef.current);
        setIsHovered(false);
      }
    };
    window.addEventListener('closeBatchTooltip', handleOtherHover);
    return () => {
      window.removeEventListener('closeBatchTooltip', handleOtherHover);
      if (hoverTimeoutRef.current) clearTimeout(hoverTimeoutRef.current);
      if (closeTimeoutRef.current) clearTimeout(closeTimeoutRef.current);
    };
  }, [item.barcode]);

  useEffect(() => {
    if (!isHovered) return;
    const startScrollY = window.scrollY;
    const startScrollX = window.scrollX;
    const mountTime = Date.now();

    const handleScrollOrResize = (e) => {
      if (e && e.target && tooltipRef.current && tooltipRef.current.contains(e.target)) {
        return;
      }
      // Ignore residual inertia micro-scrolls in the first 150ms after opening
      if (Date.now() - mountTime < 150) {
        return;
      }
      const dy = Math.abs(window.scrollY - startScrollY);
      const dx = Math.abs(window.scrollX - startScrollX);
      if (e.type === 'scroll' && dy < 20 && dx < 20) {
        return;
      }
      setIsHovered(false);
    };
    window.addEventListener('scroll', handleScrollOrResize, true);
    window.addEventListener('resize', handleScrollOrResize);
    return () => {
      window.removeEventListener('scroll', handleScrollOrResize, true);
      window.removeEventListener('resize', handleScrollOrResize);
    };
  }, [isHovered]);

  const renderBatchTooltip = () => {
    if (!isHovered || !popoverPos) return null;

    return createPortal(
      <div
        ref={tooltipRef}
        onMouseEnter={handleTooltipMouseEnter}
        onMouseLeave={handleTooltipMouseLeave}
        className={`fixed z-[99999] pointer-events-auto animate-tooltip-fade ${popoverPos.showAbove ? 'pb-2' : 'pt-2'}`}
        style={{
          top: `${popoverPos.top}px`,
          left: `${popoverPos.left}px`,
          width: '320px',
          transform: popoverPos.showAbove ? 'translateY(-100%)' : 'none',
        }}
      >
        <div
          className="rounded-lg p-3 w-full text-left border relative"
          style={{
            backgroundColor: 'var(--bg-secondary)',
            borderColor: 'var(--border-medium)',
            boxShadow: 'var(--linear-shadow-lg)',
          }}
        >
          {/* Header */}
          <div className="flex items-center justify-between pb-2 mb-2 border-b border-[var(--border-light)]">
            <div className="min-w-0 pr-2">
              <span className="text-xs font-bold text-[var(--text-primary)] block truncate" title={item.name}>
                {item.name}
              </span>
              <div className="text-xs text-[var(--text-secondary)] font-medium mt-0.5">
                Barcode: <span className="font-semibold text-[var(--color-accent)] tracking-wider">{item.barcode}</span>
              </div>
            </div>
            <span
              className="text-[11px] px-2 py-0.5 rounded-full font-bold uppercase shrink-0"
              style={{
                backgroundColor: item.is_cuttable ? 'var(--color-accent-bg)' : 'var(--color-success-bg)',
                color: item.is_cuttable ? 'var(--color-accent)' : 'var(--color-success)',
                border: `1px solid ${item.is_cuttable ? 'var(--color-accent-border)' : 'var(--color-success-border)'}`
              }}
            >
              {activeBatches.length} {activeBatches.length === 1 ? 'Batch' : 'Batches'}
            </span>
          </div>

          {/* Batches & MRP List */}
          {activeBatches.length === 0 ? (
            <div className="py-2.5 text-center">
              <div className="text-xs text-[var(--text-tertiary)]">No batches initialized yet</div>
              <div className="text-xs mt-1 font-medium text-[var(--text-secondary)]">
                Default MRP: <span className="font-bold text-[var(--color-success)]">₹{formatINR(Number(item.price || 0), 2)}</span>
              </div>
            </div>
          ) : (
            <div
              className="flex flex-col gap-1.5 overflow-y-auto pr-1 custom-scrollbar"
              style={{
                maxHeight: popoverPos.maxListHeight ? `${popoverPos.maxListHeight}px` : '420px'
              }}
            >
              {(() => {
                const seenBatchNums = new Set();
                return activeBatches.map((b, idx) => {
                  let bNum = b.batch_number;
                  if (!bNum || seenBatchNums.has(bNum)) {
                    bNum = idx + 1;
                    while (seenBatchNums.has(bNum)) bNum++;
                  }
                  seenBatchNums.add(bNum);
                  const bCode = `${item.barcode}-${String(bNum).padStart(2, '0')}`;
                  const mrpVal = Number(b.selling_price !== undefined && b.selling_price !== null ? b.selling_price : (item.price || 0));
                  const whseQty = Number(b.stock_warehouse || 0);
                  const storeQty = Number(b.stock_store || 0);

                  return (
                    <div
                      key={b.batch_id || `${bCode}-${idx}`}
                      className="p-2 rounded flex items-center justify-between gap-2.5 transition-colors hover:brightness-105"
                      style={{
                        backgroundColor: 'var(--bg-tertiary)',
                        border: '1px solid var(--border-light)'
                      }}
                    >
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1.5">
                          <span className="text-xs font-bold text-[var(--text-primary)]">
                            Batch #{bNum}
                          </span>
                          <span className="text-xs font-semibold text-[var(--text-secondary)] tracking-wide">
                            ({bCode})
                          </span>
                        </div>
                        <div className="text-xs text-[var(--text-secondary)] mt-0.5">
                          {!isWarehouseDisabled && (
                            <>
                              Whse: <span className="font-semibold text-[var(--text-primary)]">{whseQty}</span>
                              {' • '}
                            </>
                          )}
                          {isWarehouseDisabled ? 'Stock: ' : 'Store: '}<span className="font-semibold text-[var(--text-primary)]">{storeQty}</span>
                          {displayUnit ? ` ${displayUnit}` : ''}
                        </div>
                      </div>

                      <div className="text-right shrink-0">
                        <div className="text-[11px] uppercase tracking-wider font-semibold text-[var(--text-tertiary)]">
                          MRP
                        </div>
                        <div className="text-xs font-extrabold text-[var(--color-success)]">
                          ₹{formatINR(mrpVal, 2)}
                          {item.is_loose_item && item.unit?.toUpperCase() === 'KG' ? '/kg' : ''}
                        </div>
                      </div>
                    </div>
                  );
                });
              })()}
            </div>
          )}
        </div>
      </div>,
      document.body
    );
  };

  if (isGlobalEditMode && isSelected && viewType === 'warehouse') {
    const data = editData || item;
    return (
      <>
        {/* MOBILE EDIT CARD LAYOUT */}
        <td className="md:hidden block p-4 text-left w-full border-none">
          <div className="flex justify-between items-center mb-3">
            <span className="text-xs font-bold text-[var(--color-accent)]">#{item.barcode}</span>
            <input type="checkbox" checked={isSelected} onChange={() => onSelect(item.barcode)} onClick={e => e.stopPropagation()} aria-label={`Select ${item.name || item.barcode}`} className="w-5 h-5 rounded text-accent focus:ring-accent cursor-pointer" />
          </div>
          <div className="flex flex-col gap-2.5">
            <div>
              <label className="text-[11px] uppercase font-bold text-[var(--text-tertiary)] block mb-1">Item Name</label>
              <input type="text" value={data.name || ''} onChange={e=>onEditChange(item.barcode, 'name', e.target.value)} className="h-10 px-3 w-full text-sm rounded-md focus:outline-none" style={{ border: '1px solid var(--border-medium)', backgroundColor: 'var(--bg-input)', color: 'var(--text-input)' }} />
            </div>
            <div className="grid grid-cols-2 gap-2">
              <div>
                <label className="text-[11px] uppercase font-bold text-[var(--text-tertiary)] block mb-1">Category</label>
                <select value={data.category || ''} onChange={e=>{onEditChange(item.barcode, 'category', e.target.value); onEditChange(item.barcode, 'sub_category', '');}} className="h-10 px-2 w-full text-xs rounded-md focus:outline-none" style={{ border: '1px solid var(--border-medium)', backgroundColor: 'var(--bg-input)', color: 'var(--text-secondary)' }}>
                  <option value="">None</option>
                  {categories?.map(c => <option key={c.name} value={c.name}>{c.name}</option>)}
                </select>
              </div>
              <div>
                <label className="text-[11px] uppercase font-bold text-[var(--text-tertiary)] block mb-1">Subcategory</label>
                <select value={data.sub_category || ''} onChange={e=>onEditChange(item.barcode, 'sub_category', e.target.value)} disabled={!data.category} className="h-10 px-2 w-full text-xs rounded-md focus:outline-none disabled:opacity-50" style={{ border: '1px solid var(--border-medium)', backgroundColor: 'var(--bg-input)', color: 'var(--text-secondary)' }}>
                  <option value="">None</option>
                  {availableSubcategories.map(s => <option key={s.name} value={s.name}>{s.name}</option>)}
                </select>
              </div>
            </div>
            <div className={`grid ${isWarehouseDisabled ? 'grid-cols-1' : 'grid-cols-2'} gap-2`}>
              {!isWarehouseDisabled && (
                <div>
                  <label className="text-[11px] uppercase font-bold text-[var(--text-tertiary)] block mb-1">Warehouse Stock</label>
                  {stockField('stock_warehouse', totalWhse, 'h-9 px-2 w-full text-xs text-center rounded')}
                </div>
              )}
              <div>
                <label className="text-[11px] uppercase font-bold text-[var(--text-tertiary)] block mb-1">{isWarehouseDisabled ? 'Total Stock' : 'Store Stock'}</label>
                {stockField('stock_store', totalStore, 'h-9 px-2 w-full text-xs text-center rounded')}
              </div>
            </div>
            <div>
              <label className="text-[11px] uppercase font-bold text-[var(--text-tertiary)] block mb-1">Cost Price (₹)</label>
              <input
                type="number" inputMode="decimal"
                step="any"
                min="0"
                value={data.cost_price ?? ''}
                onChange={e => onEditChange(item.barcode, 'cost_price', e.target.value)}
                placeholder="0.00"
                className="h-10 px-3 w-full text-sm rounded-md focus:outline-none"
                style={{ border: '1px solid var(--border-medium)', backgroundColor: 'var(--bg-input)', color: 'var(--text-input)' }}
              />
            </div>
          </div>
        </td>

        {/* DESKTOP TABLE CELLS */}
        {isSelectionMode && (
          <td className="hidden md:table-cell p-3 text-center" style={{ borderRight: '1px solid var(--border-medium)' }}>
            <input type="checkbox" checked={isSelected} onChange={() => onSelect(item.barcode)} onClick={e => e.stopPropagation()} aria-label={`Select ${item.name || item.barcode}`} className="w-4 h-4 rounded text-accent focus:ring-accent" />
          </td>
        )}
        <td className="hidden md:table-cell p-3 text-sm font-semibold tracking-wider text-center" style={{ borderRight: '1px solid var(--border-medium)', color: 'var(--color-accent)' }}>{item.barcode}</td>
        <td className="hidden md:table-cell p-1" style={{ borderRight: '1px solid var(--border-medium)' }}>
          <input type="text" value={data.name || ''} onChange={e=>onEditChange(item.barcode, 'name', e.target.value)} className="h-8 px-2 w-full text-sm focus:outline-none" style={{ border: '1px solid var(--border-medium)', backgroundColor: 'var(--bg-input)', color: 'var(--text-input)' }} />
        </td>
        
        <td className="hidden md:table-cell p-1" style={{ borderRight: '1px solid var(--border-medium)' }}>
          <select value={data.category || ''} onChange={e=>{onEditChange(item.barcode, 'category', e.target.value); onEditChange(item.barcode, 'sub_category', '');}} className="h-auto py-1.5 pl-2 pr-8 w-full text-xs focus:outline-none truncate cursor-pointer rounded-sm" style={{ border: '1px solid var(--border-medium)', backgroundColor: 'var(--bg-input)', color: 'var(--text-secondary)' }}>
            <option value="">None</option>
            {categories?.map(c => <option key={c.name} value={c.name}>{c.name}</option>)}
          </select>
        </td>

        <td className="hidden md:table-cell p-1" style={{ borderRight: '1px solid var(--border-medium)' }}>
          <select value={data.sub_category || ''} onChange={e=>onEditChange(item.barcode, 'sub_category', e.target.value)} disabled={!data.category} className="h-auto py-1.5 pl-2 pr-8 w-full text-xs focus:outline-none truncate cursor-pointer rounded-sm disabled:opacity-50" style={{ border: '1px solid var(--border-medium)', backgroundColor: 'var(--bg-input)', color: 'var(--text-secondary)' }}>
            <option value="">None</option>
            {availableSubcategories.map(s => <option key={s.name} value={s.name}>{s.name}</option>)}
          </select>
        </td>

        <td 
          className="hidden md:table-cell p-1 text-center cursor-pointer" 
          style={{ borderRight: '1px solid var(--border-medium)' }}
          onMouseEnter={handleMouseEnter}
          onMouseLeave={handleMouseLeave}
        >
          <span className="text-xs text-[var(--text-tertiary)] hover:text-[var(--color-accent)] transition-colors">{activeBatches.length} {activeBatches.length === 1 ? 'Batch' : 'Batches'}</span>
        </td>

        {!isWarehouseDisabled && (
          <td className="hidden md:table-cell p-1" style={{ borderRight: '1px solid var(--border-medium)' }}>
            {stockField('stock_warehouse', totalWhse, 'h-8 px-2 w-full text-sm text-center')}
          </td>
        )}
        <td className="hidden md:table-cell p-1" style={{ borderRight: '1px solid var(--border-medium)' }}>
          {stockField('stock_store', totalStore, 'h-8 px-2 w-full text-sm text-center')}
        </td>
        <td className="hidden md:table-cell p-1 text-center text-xs text-[var(--text-tertiary)]">
          Editing
        </td>
        {renderBatchTooltip()}
      </>
    );
  }

  return (
    <>
        {/* MOBILE COMPACT CARD LAYOUT */}
        <td 
          className={`md:hidden block p-2.5 sm:p-3 text-left w-full border-none select-none transition-all duration-150 ${
            isSelected 
              ? 'bg-[var(--color-accent-solid)]/15 ring-2 ring-[var(--color-accent)] rounded-lg' 
              : isPressing 
                ? 'scale-[0.99] bg-[var(--bg-tertiary)] opacity-90 rounded-lg' 
                : ''
          }`}
          onTouchStart={(e) => {
            if (e.touches && e.touches[0]) {
              startPress(e.touches[0].clientX, e.touches[0].clientY);
            }
          }}
          onTouchMove={(e) => {
            if (e.touches && e.touches[0]) {
              movePress(e.touches[0].clientX, e.touches[0].clientY);
            }
          }}
          onTouchEnd={endPress}
          onTouchCancel={endPress}
          onMouseDown={(e) => {
            if (e.button === 0) {
              startPress(e.clientX, e.clientY);
            }
          }}
          onMouseMove={(e) => {
            if (isPressing) {
              movePress(e.clientX, e.clientY);
            }
          }}
          onMouseUp={endPress}
          onMouseLeave={endPress}
          onClickCapture={(e) => {
            if (didLongPressRef.current) {
              e.stopPropagation();
              e.preventDefault();
              didLongPressRef.current = false;
            }
          }}
        >
          {/* Row 1: Barcode, Name, Category & Stock */}
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-1.5 flex-wrap">
                <span className="text-xs font-mono font-bold text-[var(--color-accent)]">
                  #{item.barcode}
                </span>
                {item.is_loose_item && (
                  <span className="px-1.5 py-0.2 text-[11px] font-bold uppercase rounded bg-[var(--color-warning-bg)] text-[var(--color-warning)] border border-[var(--color-warning-border)]">
                    Loose
                  </span>
                )}
              </div>
              <div className="text-sm font-bold text-[var(--text-primary)] leading-tight truncate mt-0.5" title={item.name}>
                {item.name}
              </div>
              {(item.category || item.sub_category) && (
                <div className="text-xs text-[var(--text-tertiary)] truncate mt-0.5">
                  {item.category}{item.sub_category ? ` › ${item.sub_category}` : ''}
                </div>
              )}
            </div>

            {/* Right side: Stock KPI & Selection Checkbox */}
            <div className="flex items-center gap-2 shrink-0">
              <div className="text-right">
                <div className="text-xs font-bold tabular-nums leading-none" style={{ color: lowStore ? 'var(--color-error)' : 'var(--text-primary)' }}>
                  {totalStore}
                  <span className="text-[11px] font-normal text-[var(--text-secondary)] uppercase ml-0.5">
                    {displayUnit}
                  </span>
                </div>
                {!isWarehouseDisabled && (
                  <div className="text-xs tabular-nums mt-0.5" style={{ color: lowWhse ? 'var(--color-error)' : 'var(--text-tertiary)' }}>
                    Whse: {totalWhse} {displayUnit}
                  </div>
                )}
              </div>
              {isSelectionMode && (
                <input 
                  type="checkbox" 
                  checked={isSelected} 
                  onChange={() => onSelect(item.barcode)} 
                  onClick={e => e.stopPropagation()} 
                  aria-label={`Select ${item.name || item.barcode}`}
                  className="w-4 h-4 rounded text-accent focus:ring-accent cursor-pointer" 
                />
              )}
            </div>
          </div>

          {/* Row 2: Compact Action Buttons Bar */}
          <div className="flex items-center justify-between gap-1.5 mt-2 pt-2 border-t border-[var(--border-light)]">
            <button
              type="button"
              onTouchStart={(e) => e.stopPropagation()}
              onMouseDown={(e) => e.stopPropagation()}
              onClick={(e) => {
                e.stopPropagation();
                setIsHovered(false);
                onOpenBatchDetails && onOpenBatchDetails(item);
              }}
              className="tap-area relative flex-1 py-1 px-2.5 text-[11px] font-bold rounded-md cursor-pointer transition-all active:scale-95 flex items-center justify-center gap-1.5 hover:brightness-110"
              style={{
                backgroundColor: item.is_cuttable ? 'var(--color-accent-bg)' : 'var(--color-success-bg)',
                color: item.is_cuttable ? 'var(--color-accent)' : 'var(--color-success)',
                border: `1px solid ${item.is_cuttable ? 'var(--color-accent-border)' : 'var(--color-success-border)'}`
              }}
            >
              <span>{activeBatches.length} {activeBatches.length === 1 ? 'Batch' : 'Batches'}</span>
              <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" strokeWidth={2.5} stroke="currentColor" className="w-3 h-3">
                <path strokeLinecap="round" strokeLinejoin="round" d="M13.5 6H5.25A2.25 2.25 0 003 8.25v10.5A2.25 2.25 0 005.25 21h10.5A2.25 2.25 0 0018 18.75V10.5m-10.5 6L21 3m0 0h-5.25M21 3v5.25" />
              </svg>
            </button>

            {viewType === 'recycle' ? (
              <button 
                type="button"
                onTouchStart={(e) => e.stopPropagation()}
                onMouseDown={(e) => e.stopPropagation()}
                onClick={(e) => {
                  e.stopPropagation();
                  onRestore && onRestore(item.barcode);
                }}
                className={buttonClass({ variant: 'secondary', size: 'sm', className: 'gap-1' })}
                title="Restore Item"
              >
                <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" strokeWidth={2.5} stroke="currentColor" className="w-3 h-3"><path strokeLinecap="round" strokeLinejoin="round" d="M9 15L3 9m0 0l6-6M3 9h12a6 6 0 010 12h-3" /></svg>
                <span>Restore</span>
              </button>
            ) : (
              <button 
                type="button"
                onTouchStart={(e) => e.stopPropagation()}
                onMouseDown={(e) => e.stopPropagation()}
                onClick={(e) => {
                  e.stopPropagation();
                  window.dispatchEvent(new CustomEvent('openCreateBatchModal', { detail: item }));
                }}
                className={buttonClass({ variant: 'secondary', size: 'sm', className: 'gap-1' })}
                title="Create New Batch"
                aria-label={`Add batch for ${item.name || item.barcode}`}
              >
                <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" strokeWidth={2.5} stroke="currentColor" className="w-3.5 h-3.5 text-[var(--color-accent)]"><path strokeLinecap="round" strokeLinejoin="round" d="M12 4.5v15m7.5-7.5h-15" /></svg>
                <span>Batch</span>
              </button>
            )}
          </div>
        </td>

        {/* DESKTOP TABLE LAYOUT */}
        {isSelectionMode && (
          <td className="hidden md:table-cell p-3 text-center" style={{ borderRight: '1px solid var(--border-medium)' }}>
            <input type="checkbox" checked={isSelected} onChange={() => onSelect(item.barcode)} onClick={e => e.stopPropagation()} aria-label={`Select ${item.name || item.barcode}`} className="w-4 h-4 rounded text-accent focus:ring-accent" />
          </td>
        )}
        <td className="hidden md:table-cell p-3 w-24 lg:w-28 text-sm font-semibold tracking-wider" style={{ borderRight: '1px solid var(--border-medium)', color: 'var(--color-accent)' }}>{item.barcode}</td>
      <td className="hidden md:table-cell p-3 w-full min-w-[180px] text-sm font-medium" style={{ borderRight: '1px solid var(--border-medium)', color: 'var(--text-primary)' }}>
        <div className="flex items-center justify-center gap-2 w-full min-h-[1.5rem] px-1">
          <span className="line-clamp-2 break-words text-center" title={item.name}>{item.name}</span>
          {item.is_loose_item && (
            <span className="shrink-0 px-2 py-0.5 text-[11px] font-bold uppercase rounded-full whitespace-nowrap" style={{ backgroundColor: 'var(--color-warning-bg)', color: 'var(--color-warning)', border: '1px solid var(--color-warning-border)' }}>Loose</span>
          )}
        </div>
      </td>
      <td className="hidden md:table-cell p-3 w-36 lg:w-48 text-sm whitespace-nowrap overflow-hidden text-ellipsis text-center" style={{ borderRight: '1px solid var(--border-medium)', color: 'var(--text-secondary)' }} title={item.category || '-'}>{item.category || '-'}</td>
      <td className="hidden md:table-cell p-3 w-32 lg:w-40 text-sm whitespace-nowrap overflow-hidden text-ellipsis text-center" style={{ borderRight: '1px solid var(--border-medium)', color: 'var(--text-secondary)' }} title={item.sub_category || '-'}>{item.sub_category || '-'}</td>
      <td className="hidden md:table-cell p-3 w-28 lg:w-32 text-sm text-center" style={{ borderRight: '1px solid var(--border-medium)' }}>
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            setIsHovered(false);
            onOpenBatchDetails && onOpenBatchDetails(item);
          }}
          onMouseEnter={handleMouseEnter}
          onMouseLeave={handleMouseLeave}
          className="tap-area relative inline-flex px-2.5 py-1 text-[11px] font-bold rounded-full whitespace-nowrap cursor-pointer transition-all active:scale-95 shadow-sm items-center justify-center gap-1.5 w-[96px] h-[26px] hover:brightness-110"
          style={{
            backgroundColor: item.is_cuttable ? 'var(--color-accent-bg)' : 'var(--color-success-bg)',
            color: item.is_cuttable ? 'var(--color-accent)' : 'var(--color-success)',
            border: `1px solid ${item.is_cuttable ? 'var(--color-accent-border)' : 'var(--color-success-border)'}`
          }}
        >
          <span>{activeBatches.length} {activeBatches.length === 1 ? 'Batch' : 'Batches'}</span>
          <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" strokeWidth={2.5} stroke="currentColor" className="w-3 h-3">
            <path strokeLinecap="round" strokeLinejoin="round" d="M13.5 6H5.25A2.25 2.25 0 003 8.25v10.5A2.25 2.25 0 005.25 21h10.5A2.25 2.25 0 0018 18.75V10.5m-10.5 6L21 3m0 0h-5.25M21 3v5.25" />
          </svg>
        </button>
      </td>
      {/* Pricing removed from parent row */}
      {!isWarehouseDisabled && (
        <td className="hidden md:table-cell p-3 w-24 lg:w-28 text-sm text-center font-bold tabular-nums" style={{ borderRight: '1px solid var(--border-medium)', color: lowWhse ? 'var(--color-error)' : 'var(--text-primary)' }}>
          {totalWhse} <span className="text-xs font-normal" style={{ color: 'var(--text-secondary)' }}>{displayUnit}</span>
        </td>
      )}
      <td className="hidden md:table-cell p-3 w-24 lg:w-28 text-sm text-center font-bold tabular-nums" style={{ borderRight: '1px solid var(--border-medium)', color: lowStore ? 'var(--color-error)' : 'var(--text-primary)' }}>
        {totalStore} <span className="text-xs font-normal" style={{ color: 'var(--text-secondary)' }}>{displayUnit}</span>
      </td>
      <td className="hidden md:table-cell p-3 w-28 lg:w-32 text-center">
        {viewType === 'recycle' ? (
          <button 
            onClick={(e) => {
              e.stopPropagation();
              onRestore && onRestore(item.barcode);
            }}
            className={buttonClass({ variant: 'secondary', size: 'sm', className: 'gap-1 mx-auto' })}
            title="Restore Item"
          >
            <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" strokeWidth={3} stroke="currentColor" className="w-3 h-3"><path strokeLinecap="round" strokeLinejoin="round" d="M9 15L3 9m0 0l6-6M3 9h12a6 6 0 010 12h-3" /></svg>
            Restore
          </button>
        ) : (
          <button 
            onClick={(e) => {
              e.stopPropagation();
              window.dispatchEvent(new CustomEvent('openCreateBatchModal', { detail: item }));
            }}
            className={buttonClass({ variant: 'secondary', size: 'sm', className: 'gap-1 mx-auto' })}
            title="Create New Batch"
            aria-label={`Add batch for ${item.name || item.barcode}`}
          >
            <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" strokeWidth={3} stroke="currentColor" className="w-3.5 h-3.5 text-[var(--color-accent)]"><path strokeLinecap="round" strokeLinejoin="round" d="M12 4.5v15m7.5-7.5h-15" /></svg>
            Batch
          </button>
        )}
      </td>
      {renderBatchTooltip()}
    </>
  );
}