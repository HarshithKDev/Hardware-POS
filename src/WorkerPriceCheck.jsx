import { useState, useEffect, useRef } from 'react';
import { Html5Qrcode, Html5QrcodeSupportedFormats } from 'html5-qrcode';
import { getInventoryItemByBarcode } from './services/db';
import { supabase } from './supabaseClient';
import { useApp } from './AppContext';
import { calculateMSP, formatINR, ilikeAny, orValue } from './utils';
import { STORE_LOW_STOCK_THRESHOLD, WAREHOUSE_LOW_STOCK_THRESHOLD } from './constants';
import { AlertTriangle, Camera, RefreshCw, Eye, Search } from 'lucide-react';
import { buttonClass } from './components/ui';
import ItemSearch from './components/lookup/ItemSearch';
import { useLatest } from './hooks/useLatest';

export default function WorkerPriceCheck() {
  const { showAlert, userRole, isWarehouseDisabled } = useApp();
  // The camera (started once per scan session) calls these, so they must be the current versions
  const lookupRef = useRef(null);
  const showAlertRef = useLatest(showAlert);
  const [isScanning, setIsScanning] = useState(true);
  const [scannedItem, setScannedItem] = useState(null);
  // Whether the camera was in use when the item was opened: if not (no camera, or it was
  // stopped), going back for another item doesn't try to start it again
  const [cameraWasOn, setCameraWasOn] = useState(true);
  const [revealedMsp, setRevealedMsp] = useState(false);
  
  const scannerRef = useRef(null);
  const audioCtxRef = useRef(null);

  const unlockAudio = () => {
    try {
      if (!audioCtxRef.current) {
        const AudioContext = window.AudioContext || window.webkitAudioContext;
        if (AudioContext) {
          audioCtxRef.current = new AudioContext();
        }
      }
      if (audioCtxRef.current && audioCtxRef.current.state === 'suspended') {
        audioCtxRef.current.resume();
      }
    } catch (e) {
      console.log('Audio unlock failed', e);
    }
  };

  useEffect(() => {
    const handleFirstInteraction = () => {
      unlockAudio();
      window.removeEventListener('click', handleFirstInteraction);
      window.removeEventListener('touchstart', handleFirstInteraction);
    };
    window.addEventListener('click', handleFirstInteraction, { passive: true });
    window.addEventListener('touchstart', handleFirstInteraction, { passive: true });
    return () => {
      window.removeEventListener('click', handleFirstInteraction);
      window.removeEventListener('touchstart', handleFirstInteraction);
    };
  }, []);

  const playBeep = () => {
    try {
      if (!audioCtxRef.current) return;
      const audioCtx = audioCtxRef.current;
      if (audioCtx.state === 'suspended') audioCtx.resume();
      
      const oscillator = audioCtx.createOscillator();
      const gainNode = audioCtx.createGain();
      oscillator.connect(gainNode);
      gainNode.connect(audioCtx.destination);
      oscillator.type = 'sine';
      oscillator.frequency.setValueAtTime(880, audioCtx.currentTime);
      gainNode.gain.setValueAtTime(0.1, audioCtx.currentTime);
      gainNode.gain.exponentialRampToValueAtTime(0.00001, audioCtx.currentTime + 0.1);
      oscillator.start(audioCtx.currentTime);
      oscillator.stop(audioCtx.currentTime + 0.1);
    } catch (e) {
      console.log('Audio error', e);
    }
  };

  useEffect(() => {
    let active = true;
    let html5QrCode = null;

    const startCamera = async () => {
      if (window._globalScannerCleanupPromise) {
        await window._globalScannerCleanupPromise;
      }
      if (!active || !isScanning) return;

      try {
        html5QrCode = new Html5Qrcode("price-check-reader");
        scannerRef.current = html5QrCode;

        const scanConfig = {
          fps: 10,
          qrbox: { width: 280, height: 160 },
          formatsToSupport: [
            Html5QrcodeSupportedFormats.CODE_128,
            Html5QrcodeSupportedFormats.EAN_13,
            Html5QrcodeSupportedFormats.UPC_A
          ]
        };

        let isProcessing = false;
        const onDecoded = async (decodedText) => {
          if (!isProcessing && active) {
            isProcessing = true;
            await lookupRef.current(decodedText);
            setTimeout(() => {
              isProcessing = false;
            }, 500);
          }
        };

        try {
          await html5QrCode.start(
            { facingMode: "environment" },
            scanConfig,
            onDecoded,
            () => {}
          );
        } catch (envErr) {
          console.warn("Back camera unavailable in lookup, attempting fallback:", envErr);
          const devices = await Html5Qrcode.getCameras();
          if (devices && devices.length > 0) {
            const backCam = devices.find(d => /back|rear|environment/i.test(d.label)) || devices[0];
            await html5QrCode.start(
              backCam.id,
              scanConfig,
              onDecoded,
              () => {}
            );
          } else {
            throw new Error("No camera found on this device.");
          }
        }
      } catch (err) {
        console.error("Lookup camera startup error:", err);
        if (active) {
          showAlertRef.current(err.message || "Failed to access camera. Please check camera permissions.", "Camera Error");
          setIsScanning(false);
        }
      }
    };

    if (isScanning) {
      startCamera();
    }

    return () => {
      active = false;
      if (scannerRef.current) {
        const scannerInstance = scannerRef.current;
        scannerRef.current = null;
        const cleanupPromise = (async () => {
          try {
            if (scannerInstance.getState && scannerInstance.getState() === 2) {
              await scannerInstance.stop();
            }
            scannerInstance.clear();
          } catch (e) {
            console.warn("Lookup camera cleanup error:", e);
          }
        })();
        window._globalScannerCleanupPromise = cleanupPromise.finally(() => {
          if (window._globalScannerCleanupPromise === cleanupPromise) {
            window._globalScannerCleanupPromise = null;
          }
        });
      }
    };
  }, [isScanning, lookupRef, showAlertRef]);

  const handleLookup = async (barcode) => {
    const rawBarcode = (barcode || '').trim();
    if (!rawBarcode) return;

    try {
      let matchedItem = await getInventoryItemByBarcode(rawBarcode);
      let matchedBatch = null;

      // Check if it's formatted as [Barcode]-[BatchNumber] or [Barcode]-[BatchNumber][Sequence]
      if (!matchedItem && rawBarcode.includes('-')) {
        const parts = rawBarcode.split('-');
        const baseBarcode = parts[0];
        const parentItem = await getInventoryItemByBarcode(baseBarcode);
        
        if (parentItem) {
          matchedItem = parentItem;
          const batchNum = parseInt(parts[1], 10);
          if (!isNaN(batchNum) && parentItem.batches) {
            matchedBatch = parentItem.batches.find(b => Number(b.batch_number) === batchNum);
          }
        }
      }

      // Fallback search in product_master_public
      if (!matchedItem) {
        const shopId = localStorage.getItem('shop_id');
        let fallbackQuery = supabase
          .from('product_master_public')
          .select('*, inventory_batches_public(*)')
          .or(`barcode.eq.${orValue(rawBarcode)},${ilikeAny(['name'], rawBarcode)}`)
          .eq('is_active', true);
        if (shopId) {
          fallbackQuery = fallbackQuery.eq('shop_id', shopId);
        }
        const { data: remoteData } = await fallbackQuery.limit(1);

        if (remoteData && remoteData.length > 0) {
          matchedItem = {
            ...remoteData[0],
            batches: remoteData[0].inventory_batches_public || []
          };
        }
      }

      if (!matchedItem) {
        showAlert(`Item not found for: "${rawBarcode}"`, "Not Found");
        return;
      }

      playBeep();
      setScannedItem({
        ...matchedItem,
        activeBatch: matchedBatch,
        scannedCode: rawBarcode
      });
      setRevealedMsp(false);
      setCameraWasOn(isScanning);
      setIsScanning(false);
    } catch (err) {
      console.error("Item lookup error:", err);
      showAlert("Failed to retrieve item information.", "Couldn't load item");
    }
  };
  // Price or stock changed while the item is on screen: show the new numbers
  const shownBarcode = scannedItem?.barcode;
  useEffect(() => {
    if (!shownBarcode) return undefined;
    let alive = true;
    const refresh = async () => {
      const fresh = await getInventoryItemByBarcode(String(shownBarcode)).catch(() => null);
      if (!alive || !fresh) return;
      setScannedItem(prev => (prev?.barcode === shownBarcode ? {
        ...prev,
        ...fresh,
        activeBatch: prev.activeBatch
          ? (fresh.batches || []).find(b => b.batch_id === prev.activeBatch.batch_id) || prev.activeBatch
          : prev.activeBatch,
      } : prev));
    };
    window.addEventListener('inventory_sync_complete', refresh);
    return () => { alive = false; window.removeEventListener('inventory_sync_complete', refresh); };
  }, [shownBarcode]);

  // Keep the camera's lookup handler current (see lookupRef above)
  useEffect(() => { lookupRef.current = handleLookup; });

  const handleScanAnother = () => {
    setScannedItem(null);
    setRevealedMsp(false);
    setIsScanning(cameraWasOn);
  };

  const displayUnit = (scannedItem?.unit || '').toUpperCase();
  const activeBatch = scannedItem?.activeBatch;
  const price = activeBatch?.selling_price ?? (scannedItem?.price || 0);
  const msp = calculateMSP(activeBatch, scannedItem);

  const storeStock = activeBatch ? activeBatch.stock_store : (scannedItem?.stock_store ?? 0);
  const whseStock = activeBatch ? activeBatch.stock_warehouse : (scannedItem?.stock_warehouse ?? 0);
  // Low when the product's total stock (all batches) is below its own minimum, shop default if
  // none is set: the same rule as the dashboards' low-stock alerts
  const minStore = Number(scannedItem?.min_quantity_store ?? STORE_LOW_STOCK_THRESHOLD);
  const minWhse = Number(scannedItem?.min_quantity_warehouse ?? WAREHOUSE_LOW_STOCK_THRESHOLD);
  const lowStore = Number(scannedItem?.stock_store ?? 0) < minStore;
  const lowWhse = Number(scannedItem?.stock_warehouse ?? 0) < minWhse;
  // Min column beside a stock number
  const minColumn = (value) => (
    <div className="flex flex-col justify-between items-center pl-3 ml-3 md:pl-4 md:ml-4 shrink-0 border-l border-l-[var(--border-light)]">
      <span className="text-xs font-semibold text-[var(--text-secondary)] uppercase tracking-wider">Min</span>
      <div className="flex items-baseline gap-1.5 my-2">
        <span className="text-2xl md:text-5xl font-bold tabular-nums text-[var(--text-secondary)]">{value}</span>
      </div>
      <span className="text-xs invisible" aria-hidden="true">.</span>
    </div>
  );
  const totalStock = isWarehouseDisabled ? Number(storeStock || 0) : (Number(storeStock || 0) + Number(whseStock || 0));

  return (
    <div className="flex-1 flex flex-col h-full bg-[var(--bg-primary)] overflow-y-auto px-3 pb-6 pt-3 md:px-6 md:pb-6 md:pt-2 animate-fade-in">
      <div className="max-w-2xl w-full mx-auto flex-1 flex flex-col gap-4">
        
        {scannedItem ? (
          /* Scanned Item Details View (Full Page, Prominent, Phone-Optimized) */
          <div className="flex-1 flex flex-col justify-between gap-4 animate-fade-in">
            {/* Main Product Card - Simple, Clean, Full Page */}
            <div className="flex-1 flex flex-col justify-between bg-[var(--bg-secondary)] border border-[var(--border-light)] rounded-2xl p-6 md:p-8 shadow-sm gap-6">
              <div className="flex flex-col gap-6">
                {/* Barcode inside the box - Big & Clear */}
                <div className="flex items-center justify-between pb-3 border-b border-[var(--border-light)]">
                  <span className="text-xs font-semibold uppercase tracking-wider text-[var(--text-secondary)]">
                    Barcode
                  </span>
                  <span className="px-3.5 py-1.5 rounded-lg bg-[var(--bg-primary)] border border-[var(--border-light)] text-base md:text-xl font-mono font-bold text-[var(--color-accent)] tracking-wider">
                    {scannedItem.scannedCode || scannedItem.barcode}
                  </span>
                </div>
                {/* Product Name ON TOP */}
                <div className="flex flex-col gap-2">
                  <h2 className="text-2xl md:text-3xl font-bold text-[var(--text-primary)] leading-tight capitalize">
                    {scannedItem.name}
                  </h2>
                  <div className="flex items-center gap-2 flex-wrap">
                    {scannedItem.category && (
                      <span className="px-2.5 py-1 rounded-md text-xs font-semibold bg-[var(--bg-tertiary)] text-[var(--text-secondary)] border border-[var(--border-light)]">
                        {scannedItem.category}
                      </span>
                    )}
                    {scannedItem.activeBatch && (
                      <span className="px-2.5 py-1 rounded-md text-xs font-semibold bg-[var(--color-purple-bg)] text-[var(--color-purple)] border border-[var(--color-purple-border)]">
                        Batch #{String(scannedItem.activeBatch.batch_number).padStart(2, '0')}
                      </span>
                    )}
                  </div>
                </div>

                {/* MRP card */}
                <div className="p-5 md:p-6 rounded-lg bg-[var(--bg-primary)] border border-[var(--border-light)] flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <span className="text-xs font-semibold text-[var(--text-secondary)] block mb-1">
                      MRP
                    </span>
                    <div className="flex items-baseline gap-2">
                      <span className="text-4xl md:text-5xl font-bold text-[var(--color-success)] tracking-tight tabular-nums">
                        ₹{formatINR(Number(price), 2)}
                      </span>
                      <span className="text-sm whitespace-nowrap text-[var(--text-tertiary)] font-semibold">
                        {displayUnit ? `/ ${displayUnit}` : ''}
                      </span>
                    </div>
                  </div>

                  {/* Min Price (MSP) */}
                  <button
                    type="button"
                    onClick={() => setRevealedMsp(!revealedMsp)}
                    aria-pressed={revealedMsp}
                    aria-label={revealedMsp || userRole === 'owner' ? `Minimum selling price ₹${formatINR(Number(msp), 2)}` : 'Show minimum selling price'}
                    className="block shrink-0 min-w-28 md:min-w-40 cursor-pointer text-right px-3.5 py-2.5 rounded-lg bg-[var(--bg-secondary)] border border-[var(--border-light)] hover:border-[var(--color-accent)] transition-all select-none"
                    title="Tap to reveal minimum price"
                  >
                    <span className="text-2xs font-semibold uppercase tracking-wider text-[var(--text-secondary)] flex items-center justify-end gap-1">
                      MSP
                      <Eye className="w-3.5 h-3.5 text-[var(--text-tertiary)]" />
                    </span>
                    <span className="text-base font-bold text-[var(--text-primary)] font-mono mt-0.5 block tabular-nums">
                      {(revealedMsp || userRole === 'owner') ? `₹${formatINR(Number(msp), 2)}` : '••••••'}
                    </span>
                  </button>
                </div>

                {/* Stock in ST & WH */}
                <div className="p-5 md:p-6 rounded-lg bg-[var(--bg-primary)] border border-[var(--border-light)] flex flex-col gap-4">
                  <div className="flex items-center justify-between text-xs font-semibold text-[var(--text-secondary)] uppercase tracking-wider">
                    <span>Stock Availability</span>
                    <span>Total: <strong className="text-[var(--text-primary)] font-bold text-sm tabular-nums">{totalStock}</strong> {displayUnit || 'pcs'}</span>
                  </div>

                  <div className={`grid ${isWarehouseDisabled ? 'grid-cols-1' : 'grid-cols-2'} gap-4`}>
                    {/* Store */}
                    <div className="p-4 md:p-5 rounded-lg bg-[var(--bg-secondary)] border border-[var(--border-light)] flex">
                      <div className="flex flex-col justify-between flex-1 min-w-0">
                      <span className="text-xs font-semibold text-[var(--text-secondary)] uppercase tracking-wider">
                        {isWarehouseDisabled ? 'Current Stock' : 'Store'}
                      </span>
                      <div className="flex items-baseline gap-1.5 my-2">
                        <span className={`text-3xl md:text-5xl font-bold ${lowStore ? 'text-[var(--color-warning)]' : 'text-[var(--text-primary)]'}`}>
                          {storeStock}
                        </span>
                        <span className="text-xs font-semibold text-[var(--text-tertiary)]">{displayUnit || 'pcs'}</span>
                      </div>
                      {lowStore ? (
                        <span className="text-xs font-semibold text-[var(--color-warning)] flex items-center gap-1">
                          <AlertTriangle size={11} /> Low stock
                        </span>
                      ) : (
                        <span className="text-xs font-medium text-[var(--color-success)]">In Stock</span>
                      )}
                      </div>
                      {minColumn(minStore)}
                    </div>

                    {/* Warehouse */}
                    {!isWarehouseDisabled && (
                      <div className="p-4 md:p-5 rounded-lg bg-[var(--bg-secondary)] border border-[var(--border-light)] flex">
                      <div className="flex flex-col justify-between flex-1 min-w-0">
                        <span className="text-xs font-semibold text-[var(--text-secondary)] uppercase tracking-wider">
                          Warehouse
                        </span>
                        <div className="flex items-baseline gap-1.5 my-2">
                          <span className={`text-3xl md:text-5xl font-bold ${lowWhse ? 'text-[var(--color-warning)]' : 'text-[var(--text-primary)]'}`}>
                            {whseStock}
                          </span>
                          <span className="text-xs font-semibold text-[var(--text-tertiary)]">{displayUnit || 'pcs'}</span>
                        </div>
                        {lowWhse ? (
                          <span className="text-xs font-semibold text-[var(--color-warning)] flex items-center gap-1">
                            <AlertTriangle size={11} /> Low stock
                          </span>
                        ) : (
                          <span className="text-xs font-medium text-[var(--color-success)]">In Stock</span>
                        )}
                        </div>
                        {minColumn(minWhse)}
                      </div>
                    )}
                  </div>
                </div>
              </div>

              {/* Big Bottom Action Button */}
              <button
                type="button"
                onClick={handleScanAnother}
                className={buttonClass({ variant: 'primary', size: 'md', className: 'w-full mt-2' })}
              >
                {cameraWasOn ? <Camera className="w-5 h-5" aria-hidden="true" /> : <Search className="w-5 h-5" aria-hidden="true" />}
                {cameraWasOn ? 'Scan Another Item' : 'Look Up Another Item'}
              </button>
            </div>
          </div>
        ) : (
          /* Camera View Mode (Shown when scanning) */
          <div className="flex flex-col gap-4 animate-fade-in">
            {/* Header Bar */}
            <div className="flex items-center justify-between">
              <div>
                <h1 className="text-xl sm:text-2xl font-semibold leading-tight text-[var(--text-primary)] flex items-center gap-2">
                  <span className="p-2 rounded-lg bg-[var(--color-accent-bg)] text-[var(--color-accent)]">
                    <Camera className="w-5 h-5" />
                  </span>
                  Item Lookup
                </h1>
                <p className="text-xs text-[var(--text-secondary)] mt-1">Type a name or barcode, or scan the label, to see stock and price</p>
              </div>
              {isScanning && (
                <span className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-semibold bg-[var(--color-success-bg)] text-[var(--color-success)] border border-[var(--color-success-border)]">
                  <span className="w-2 h-2 rounded-full bg-[var(--color-success)]"></span>
                  Scanning
                </span>
              )}
            </div>

            <ItemSearch
              onPick={handleLookup}
              showStock={(item) => {
                const stock = Number(item.stock_store || 0) + (isWarehouseDisabled ? 0 : Number(item.stock_warehouse || 0));
                return `${stock} ${(item.unit || 'pcs').toLowerCase()}`;
              }}
            />

            {isScanning ? (
              <div className="w-full rounded-2xl overflow-hidden border-2 border-[var(--color-accent)] bg-black p-2.5 shadow-lg relative">
                <style>{`
                  #price-check-reader { width: 100% !important; border: none !important; }
                  #price-check-reader video { width: 100% !important; max-height: 340px !important; object-fit: cover !important; border-radius: 12px; }
                  #price-check-reader canvas { display: none !important; }
                `}</style>
                <div id="price-check-reader" className="w-full flex justify-center"></div>
                <div className="mt-2.5 py-1 text-center text-xs text-white/80 font-medium flex items-center justify-center gap-2">
                  <span className="w-2 h-2 rounded-full bg-[var(--color-success)]"></span>
                  Align barcode within camera view
                </div>
              </div>
            ) : (
              <div className="w-full rounded-2xl p-8 bg-[var(--bg-secondary)] border border-[var(--border-light)] text-center flex flex-col items-center justify-center gap-3">
                <div className="w-12 h-12 rounded-full bg-[var(--bg-tertiary)] flex items-center justify-center text-[var(--text-secondary)]">
                  <Camera className="w-6 h-6" />
                </div>
                <div>
                  <p className="font-semibold text-sm text-[var(--text-primary)]">Camera is inactive</p>
                  <p className="text-xs text-[var(--text-tertiary)] mt-0.5">Camera access was paused or stopped.</p>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    unlockAudio();
                    setIsScanning(true);
                  }}
                  className={buttonClass({ variant: 'primary', size: 'md' })}
                >
                  <RefreshCw className="w-4 h-4" />
                  Start Camera Scanner
                </button>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
