import { useState, useEffect, useRef } from 'react';
import { supabase } from './supabaseClient';
import { useApp } from './AppContext';
import { getThermalPrinterStatus, printDirectEscPos, isDirectEscPosSupported } from './services/escpos';
import { buttonClass, Modal } from './components/ui';
import { useLatest } from './hooks/useLatest';



import { Printer } from 'lucide-react';
export function MobileScannerModal({ onClose, setScannedProduct, onScan }) {
  const scannerRef = useRef(null);
  const callbacksRef = useRef({ onClose, setScannedProduct, onScan });

  // Always keep callbacks fresh without triggering a re-render of the scanner hardware
  useEffect(() => {
    callbacksRef.current = { onClose, setScannedProduct, onScan };
  }, [onClose, setScannedProduct, onScan]);

  useEffect(() => {
    let isVerifying = false;
    let isMounted = true;

    import('html5-qrcode').then(({ Html5QrcodeScanner }) => {
      if (!isMounted) return;

      scannerRef.current = new Html5QrcodeScanner(
        'reader',
        { fps: 10, qrbox: { width: 250, height: 250 }, rememberLastUsedCamera: true, aspectRatio: 1.0 },
        /* verbose= */ false
      );

      scannerRef.current.render(async (decodedText) => {
        if (isVerifying) return;
        isVerifying = true;

        const { onClose: latestOnClose, setScannedProduct: latestSetScannedProduct, onScan: latestOnScan } = callbacksRef.current;

        if (latestOnScan) {
          latestOnScan(decodedText);
          scannerRef.current?.clear().catch(() => { });
          latestOnClose();
          return;
        }

        const shopId = localStorage.getItem('shop_id');
        // cost-free view: this popup only shows the name and stock
        let query = supabase
          .from('product_master_public')
          .select('*')
          .eq('barcode', decodedText)
          .eq('is_active', true);
        if (shopId) {
          query = query.eq('shop_id', shopId);
        }
        const { data } = await query.maybeSingle();

        if (data) {
          if (latestSetScannedProduct) latestSetScannedProduct(data);
          scannerRef.current?.clear().catch(() => { });
          latestOnClose();
        } else {
          console.warn('Product not found:', decodedText);
          isVerifying = false;
        }
      }, () => { });
    }).catch(err => {
      console.error('Failed to load scanner module:', err);
    });

    return () => {
      isMounted = false;
      scannerRef.current?.clear().catch(() => { });
    };
  }, []);

  return (
    <Modal
      onClose={onClose}
      title="Mobile Scanner"
      titleId="mobile-scanner-title"
      size="md"
      zIndex={500}
      focusFirst={false}
      restoreFocus={false}
      bodyClassName="p-5 flex flex-col items-center"
    >
      <div id="reader" className="w-full rounded-md overflow-hidden bg-[var(--bg-secondary)] border border-[var(--border-medium)]" />
      <p className="mt-4 text-xs text-[var(--text-secondary)]">Position the barcode within the frame.</p>
    </Modal>
  );
}

export function ProductInfoModal({ product, onClose }) {
  const { isWarehouseDisabled } = useApp();
  if (!product) return null;

  return (
    <Modal
      onClose={onClose}
      title="Product Information"
      titleId="product-info-title"
      size="sm"
      zIndex={500}
      focusFirst={false}
      restoreFocus={false}
    >
      <p className="text-2xs font-semibold uppercase tracking-wider mb-1 text-[var(--text-secondary)]">Item Name</p>
      <p className="text-xl font-semibold mb-5 text-[var(--text-primary)]">{product.name}</p>
      <div className="flex gap-3">
        {!isWarehouseDisabled && (
          <div className="flex-1 p-4 text-center rounded-lg bg-[var(--bg-tertiary)] border border-[var(--border-medium)]">
            <p className="text-2xs font-semibold uppercase tracking-wider mb-1 text-[var(--text-secondary)]">Warehouse</p>
            <p className="text-3xl font-semibold tabular-nums text-[var(--text-primary)]">{product.stock_warehouse || 0}</p>
          </div>
        )}
        <div className="flex-1 p-4 text-center rounded-lg bg-[var(--color-accent-bg)] border border-[var(--color-accent)]">
          <p className="text-2xs font-semibold uppercase tracking-wider mb-1 text-[var(--color-accent)]">{isWarehouseDisabled ? 'Current Stock' : 'Store'}</p>
          <p className="text-3xl font-semibold tabular-nums text-[var(--color-accent)]">{product.stock_store || 0}</p>
        </div>
      </div>
    </Modal>
  );
}

export function PrintPreviewModal({ 
  isOpen, 
  onClose, 
  title = "Print Preview", 
  type = "receipt", 
  children, 
  iframeHtml, 
  printHtml,
  lastReceipt = null,
  shopSettings = null,
  // Right after a sale: shown above the receipt, which then stays folded until asked for
  summary = null,
  doneLabel = null,
  // Keep the window open after printing (the cashier still has to read the change)
  stayAfterPrint = false,
  // Printing an old bill again must not open the cash drawer
  openDrawer = true
}) {
  const visibleIframeRef = useRef(null);
  const printIframeRef = useRef(null);
  const [thermalStatus, setThermalStatus] = useState(() => getThermalPrinterStatus());
  const [isThermalPrinting, setIsThermalPrinting] = useState(false);
  const [thermalMessage, setThermalMessage] = useState(null);
  const [showPreview, setShowPreview] = useState(false);
  const [printed, setPrinted] = useState(false);

  useEffect(() => {
    if (isOpen) {
      setThermalStatus(getThermalPrinterStatus());
      setThermalMessage(null);
      setShowPreview(false);
      setPrinted(false);
    }
  }, [isOpen]);

  const handlePrint = () => {
    if (type === 'barcode' && printIframeRef.current) {
      printIframeRef.current.contentWindow.print();
    } else {
      window.print();
    }
  };

  const handleUnifiedPrint = async () => {
    if (type !== 'receipt' || !isDirectEscPosSupported() || !lastReceipt) {
      handlePrint();
      return;
    }

    setIsThermalPrinting(true);
    setThermalMessage(null);
    try {
      const result = await printDirectEscPos(lastReceipt, shopSettings, { openDrawer: openDrawer && lastReceipt.paymentMethod === 'CASH', cutPaper: true });
      if (result && result.success) {
        setThermalStatus(getThermalPrinterStatus());
        setThermalMessage({ type: 'success', text: 'Sent to the printer.' });
        setPrinted(true);
        if (!stayAfterPrint) setTimeout(() => onClose(), 700);
        return;
      }
    } catch (err) {
      console.warn("Direct thermal print error, falling back to browser print:", err);
    } finally {
      setIsThermalPrinting(false);
    }

    // Seamless fallback to standard print if direct thermal printing is cancelled or unavailable
    handlePrint();
  };

  // Enter prints; once printed it moves on to the next sale
  const printRef = useLatest(() => (printed ? onClose() : isThermalPrinting ? undefined : handleUnifiedPrint()));
  useEffect(() => {
    if (!isOpen) return;
    let lastCharAt = 0;
    const handleKeyDown = (e) => {
      if (e.key.length === 1) lastCharAt = Date.now();
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      } else if (e.key === 'Enter') {
        // The Enter a barcode scanner sends right after the code is not a request to print
        if (Date.now() - lastCharAt < 75) return;
        if (e.target?.closest?.('[role="dialog"] button')) return; // a button reached with Tab does its own job
        e.preventDefault();
        printRef.current();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, onClose, printRef]);

  if (!isOpen) return null;

  return (
    <Modal
      onClose={onClose}
      title={(
        <span className="flex items-center gap-2 flex-wrap">
          <span>{title}</span>
          {type === 'receipt' && isDirectEscPosSupported() && (
            <span className={`px-2 py-0.5 text-2xs font-semibold rounded-md border ${thermalStatus.isConnected ? 'text-[var(--color-success)] bg-[var(--color-success-bg)] border-[var(--color-success)]/30' : 'bg-[var(--bg-tertiary)] text-[var(--text-tertiary)] border-[var(--border-medium)]'}`}>
              {thermalStatus.isConnected ? 'Printer connected' : 'Direct printing available'}
            </span>
          )}
        </span>
      )}
      titleId="print-preview-title"
      size="md"
      zIndex={600}
      closeOnEsc={false}
      focusFirst={false}
      restoreFocus={false}
      bodyClassName="p-0"
      footer={(
        <div className="w-full flex flex-col md:flex-row justify-between items-center gap-3">
          <p className="text-xs text-[var(--text-secondary)]">
            {type === 'receipt'
              ? (printed && doneLabel ? 'Printed. Press Enter for a new sale.' : 'Press Enter or click Print to print receipt.')
              : 'Press Enter or click Print to print barcode labels.'}
          </p>
          <div className={`flex gap-2 ${doneLabel ? 'max-md:w-full max-md:[&>button]:flex-1' : 'flex-wrap justify-end'}`}>
            {doneLabel && (
              <button type="button" onClick={onClose} className={buttonClass({ variant: printed ? 'primary' : 'secondary', size: 'md' })}>
                {doneLabel}
              </button>
            )}
            <button
              type="button"
              onClick={handleUnifiedPrint}
              disabled={isThermalPrinting}
              className={buttonClass({ variant: printed && doneLabel ? 'secondary' : 'primary', size: 'md' })}
              title={type === 'receipt' ? 'Print receipt directly to thermal printer (with browser print fallback)' : 'Print labels'}
            >
              <Printer className="w-4 h-4" aria-hidden="true" />
              <span>{isThermalPrinting ? 'Printing…' : (type === 'receipt' ? 'Print Receipt' : 'Print Labels')}</span>
              <kbd className="px-1 text-2xs bg-[var(--kbd-bg)] rounded-md font-mono" aria-hidden="true">↵</kbd>
            </button>
          </div>
        </div>
      )}
    >
        {summary}
        {summary && (
          <div className="px-5 pb-4 text-center">
            <button
              type="button"
              // Keeps the focus where it was, so Enter still prints
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => setShowPreview(v => !v)}
              aria-expanded={showPreview}
              className={buttonClass({ variant: 'ghost', size: 'sm' })}
            >
              {showPreview ? 'Hide receipt' : 'View receipt'}
            </button>
          </div>
        )}
        {(!summary || showPreview) && <div className="p-4 md:p-6 flex justify-center items-center overflow-auto" style={{ backgroundColor: 'var(--bg-primary)', minHeight: '300px', maxHeight: '60vh' }}>
          {type === 'receipt' ? (
            <div className="w-full max-w-[350px] text-black">
              {children}
            </div>
          ) : (
            <>
              {/* Visible Preview Iframe */}
              <iframe
                ref={visibleIframeRef}
                srcDoc={iframeHtml}
                className="bg-white shadow-sm"
                style={{ width: '100%', minHeight: type === 'barcode' ? '200px' : '400px', border: 'none' }}
                title="Barcode Print Preview"
              />
              {/* Hidden Print Iframe */}
              {printHtml && (
                <iframe
                  ref={printIframeRef}
                  srcDoc={printHtml}
                  style={{ display: 'none' }}
                  title="Hidden Barcode Print"
                />
              )}
            </>
          )}
        </div>}

        {thermalMessage && (
          <div className={`px-4 py-1.5 text-xs text-center font-semibold animate-fade-in ${thermalMessage.type === 'error' ? 'bg-[var(--color-error-bg)] text-[var(--color-error)]' : 'bg-[var(--color-success-bg)] text-[var(--color-success)]'}`}>
            {thermalMessage.text}
          </div>
        )}

    </Modal>
  );
}
