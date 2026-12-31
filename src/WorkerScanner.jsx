import { useEffect, useState, useRef } from 'react';
import { Html5Qrcode, Html5QrcodeSupportedFormats } from 'html5-qrcode';
import { getInventoryItemByBarcode } from './services/db';
import { supabase } from './supabaseClient';
import { useApp } from './AppContext';
import { generateId, calculateMSP, formatINR } from './utils';
import { playScanSuccessSound, playScanErrorSound } from './services/audio';
import PageTitleReset from './components/PageTitleReset';
import { buttonClass } from './components/ui';
import { useLatest } from './hooks/useLatest';

import { Camera, Check, CircleX, ShoppingCart, Trash2 } from 'lucide-react';
const SAME_CODE_AWAY_MS = 1200;

export default function WorkerScanner({ cashierName }) {
  const { showAlert, userRole } = useApp();
  // The list is kept on this device until it is sent, so leaving the page does not lose it
  const listKey = `pos_floor_scan_${localStorage.getItem('shop_id') || 'default'}_${cashierName || ''}`;
  const [cart, setCart] = useState(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(listKey) || '[]');
      return Array.isArray(saved) ? saved : [];
    } catch { return []; }
  });
  useEffect(() => {
    try {
      if (cart.length > 0) localStorage.setItem(listKey, JSON.stringify(cart));
      else localStorage.removeItem(listKey);
    } catch { /* storage full */ }
  }, [cart, listKey]);
  const cartRef = useLatest(cart);
  const handleScanRef = useRef(null); // the camera keeps calling the newest version
  const [isScanning, setIsScanning] = useState(false);
  const [isSending, setIsSending] = useState(false);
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
    let active = true;
    let html5QrCode = null;

    const startCamera = async () => {
      if (window._globalScannerCleanupPromise) {
        await window._globalScannerCleanupPromise;
      }
      if (!active || !isScanning) return;

      try {
        html5QrCode = new Html5Qrcode("reader");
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
        let lastCode = '';
        let lastSeenAt = 0;
        const onDecoded = async (decodedText) => {
          // Holding the camera on one label adds it once: move away and back to add another
          const now = Date.now();
          const stillInView = decodedText === lastCode && now - lastSeenAt < SAME_CODE_AWAY_MS;
          if (stillInView) {
            lastSeenAt = now;
            return;
          }
          if (!isProcessing && active) {
            isProcessing = true;
            lastCode = decodedText;
            lastSeenAt = now;
            await handleScanRef.current(decodedText);
            setTimeout(() => {
              isProcessing = false;
            }, 400);
          }
        };

        // Try environment camera first, then fallback to any available camera (for laptops, Macs, etc.)
        try {
          await html5QrCode.start(
            { facingMode: "environment" },
            scanConfig,
            onDecoded,
            () => {}
          );
        } catch (envErr) {
          console.warn("Back camera unavailable, attempting fallback to any available camera:", envErr);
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
        console.error("Camera startup error:", err);
        if (active) {
          showAlert(err.message || "Failed to access camera. Please check camera permissions.", "Camera Error");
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
            console.warn("Camera cleanup error:", e);
          }
        })();
        window._globalScannerCleanupPromise = cleanupPromise.finally(() => {
          if (window._globalScannerCleanupPromise === cleanupPromise) {
            window._globalScannerCleanupPromise = null;
          }
        });
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isScanning]);

  const handleScan = async (barcode) => {
    try {
      let searchBarcode = barcode;
      let instanceBatchId = null; // Will extract later if needed
      let scannedBatchNumber = null;
      let batch = null;
      
      // Try exactly first
      let item = await getInventoryItemByBarcode(searchBarcode);
      
      // Batch labels are [barcode]-[batch]; old cut-piece labels ([barcode]-[batch]-[piece])
      // still resolve to their batch.
      if (!item && barcode.includes('-')) {
        const parts = barcode.split('-');
        if (parts.length >= 2 && parts.slice(1).every(p => p !== '' && !isNaN(p))) {
          const parentItem = await getInventoryItemByBarcode(parts[0]);
          if (parentItem) {
            item = parentItem;
            searchBarcode = parts[0];
            scannedBatchNumber = Number(parts[1]);
          }
        }
      }
      
      if (!item) {
        // Fallback for UPC/EAN format differences
        try {
          const { initDB } = await import('./services/db');
          const db = await initDB();
          const shopId = localStorage.getItem('shop_id');
          const allItems = (await db.getAll('product_master')).filter(i => !shopId || !i.shop_id || i.shop_id === shopId);
          
          const cleanSearch = searchBarcode.replace(/^0+/, '');
          item = allItems.find(i => String(i.barcode).replace(/^0+/, '') === cleanSearch) || null;
          if (item) searchBarcode = item.barcode;
        } catch (dbErr) {
          console.error("Fallback search failed:", dbErr);
        }
      }

      if (!item) {
        playScanErrorSound();
        showAlert(`Item not found for barcode: ${barcode}`, "Item not found");
        return;
      }

      // Check Stock Limits
      let maxStock = 0;
      instanceBatchId = null;
      // No batch on the label: the first batch that still has some left beside what is on the list
      const inStock = (item.batches || []).filter(b => Number(b.stock_store || 0) > 0);
      const onList = (b) => cartRef.current.filter(i => i.batch_id === b.batch_id).reduce((n, i) => n + (Number(i.quantity) || 0), 0);
      const nextBatch = inStock.find(b => onList(b) + 1 <= Number(b.stock_store)) || inStock[0] || (item.batches || [])[0];
      if (item.is_cuttable) {
        if (scannedBatchNumber !== null && item.batches) {
          batch = item.batches.find(b => b.batch_number === scannedBatchNumber) || null;
        } else if (item.batches && item.batches.length > 0) {
          batch = nextBatch;
        }
        if (batch) {
          maxStock = Number(batch.stock_store || 0);
          instanceBatchId = batch.batch_id;
        } else {
          maxStock = Number(item.stock_store || 0);
        }
      } else {
        if (scannedBatchNumber !== null && item.batches) {
          batch = item.batches.find(b => b.batch_number === scannedBatchNumber) || null;
          if (batch) {
            maxStock = Number(batch.stock_store || 0);
            instanceBatchId = batch.batch_id;
          } else {
            playScanErrorSound();
            showAlert(`Batch #${String(scannedBatchNumber).padStart(2, '0')} not found for ${item.name}`, "Batch Not Found");
            return;
          }
        } else {
          if (item.batches && item.batches.length > 0) {
            batch = nextBatch;
            instanceBatchId = batch ? batch.batch_id : null;
            maxStock = Number(batch?.stock_store || 0);
          } else {
            maxStock = Number(item.stock_store || 0);
          }
        }
      }

      if (maxStock <= 0) {
        playScanErrorSound();
        showAlert(`${item.name} is out of stock.`, "Out of Stock");
        return;
      }

      // Every scan adds 1 unit (1 piece, or 1 ft / m / sqft for cut-length items);
      // the total can then be typed into the quantity box.
      const addQty = 1;

      setCart(prev => {
        const existingIdx = prev.findIndex(i => 
          i.barcode === searchBarcode && (i.batch_id === instanceBatchId || !instanceBatchId)
        );

        if (existingIdx >= 0) {
          const currentQty = Number(prev[existingIdx].quantity) || 0;
          if (currentQty + addQty > maxStock) {
            playScanErrorSound();
            showAlert(`Only ${maxStock} of ${item.name} in stock.`, "Stock Limit");
            return prev;
          }
          playScanSuccessSound();
          const newCart = [...prev];
          const newQty = currentQty + addQty;
          newCart[existingIdx] = { 
            ...newCart[existingIdx], 
            quantity: newQty,
            actual_quantity: newQty,
            billableQuantity: newQty
          };
          return newCart;
        } else {
          playScanSuccessSound();
          return [{ 
            ...item, 
            id: generateId(), 
            quantity: addQty,
            actual_quantity: addQty,
            billableQuantity: addQty,
            maxStock: maxStock,
            instance_barcode: null,
            scanned_barcode: searchBarcode + (scannedBatchNumber ? '-' + String(scannedBatchNumber).padStart(2, '0') : ''),
            batch_id: instanceBatchId,
            purchase_cost: batch ? batch.purchase_cost : (item.cost_price || 0),
            selling_price: batch ? batch.selling_price : (item.price || 0),
            msp_price: calculateMSP(batch, item),
            name: item.name
          }, ...prev];
        }
      });
    } catch (e) {
      console.error(e);
      showAlert("Error processing scan", "Couldn't add item");
    }
  };

  useEffect(() => { handleScanRef.current = handleScan; });

  const updateQuantity = (id, val) => {
    let newQty = val === '' ? '' : Math.max(0, Number(val));
    const itemToUpdate = cart.find(i => i.id === id);
    
    if (itemToUpdate && newQty !== '' && newQty > (itemToUpdate.maxStock || 0)) {
      showAlert(`Only ${itemToUpdate.maxStock} of ${itemToUpdate.name} in stock.`, "Stock Limit");
      newQty = itemToUpdate.maxStock;
    }

    setCart(prev => {
      // Keep actual/billable in step: the sale deducts actual_quantity for cut-length items
      return prev.map(i => i.id === id ? { ...i, quantity: newQty, actual_quantity: newQty, billableQuantity: newQty } : i).filter(i => i.quantity !== 0);
    });
  };

  const handleSend = async () => {
    if (cart.length === 0) return;
    setIsSending(true);
    try {
      const shopId = localStorage.getItem('shop_id');
      const { error } = await supabase.from('pending_carts').insert([{
        worker_name: cashierName,
        shop_id: shopId,
        items: cart
      }]);
      
      if (error) throw error;
      
      showAlert("List sent to the checkout counter.", "Success");
      setCart([]);
      setIsScanning(false);
    } catch (err) {
      showAlert(err.message, "Couldn't send list");
    } finally {
      setIsSending(false);
    }
  };

  return (
    <div className="flex flex-col h-full bg-[var(--bg-primary)] overflow-hidden">
      <div className="px-4 pt-3 md:pt-4 pb-2 shrink-0">
        <PageTitleReset title="Floor Scanner" subtitle="Scan items, then send the list to the checkout counter." />
      </div>
      {/* Send Button */}
      {cart.length > 0 && (
        <div className="p-3 md:p-4 flex justify-center flex-shrink-0 bg-[var(--bg-secondary)] border-b border-b-[var(--border-medium)]">
          <button
            onClick={handleSend}
            disabled={isSending}
            className={buttonClass({ variant: 'primary', size: 'lg', className: 'w-full md:max-w-md' })}
          >
            {isSending ? 'Sending…' : (
              <>
                <Check className="w-5 h-5" aria-hidden="true" />
                Send {cart.length} {cart.length === 1 ? 'Item' : 'Items'}
              </>
            )}
          </button>
        </div>
      )}

      {/* Camera Area */}
      {isScanning && (
        <div className="p-4 w-full flex justify-center bg-[var(--bg-primary)] flex-shrink-0 border-b border-b-[var(--border-medium)]">
          <div className="w-full max-w-md rounded-lg overflow-hidden border-2 flex flex-col justify-center relative shadow-lg" style={{ minHeight: '220px', borderColor: 'var(--color-success)', backgroundColor: '#000000' }}>
            <style>{`
              #reader { width: 100% !important; border: none !important; }
              #reader video { width: 100% !important; max-height: 280px !important; object-fit: cover !important; }
              #reader canvas { display: none !important; }
            `}</style>
            <div id="reader" className="w-full h-full flex flex-col justify-center"></div>
          </div>
        </div>
      )}

      {/* Cart List */}
      <div className="flex-1 overflow-y-auto p-4 flex flex-col gap-4">
        {cart.length === 0 ? (
          <div className="h-full flex flex-col items-center justify-center text-center p-6">
            <ShoppingCart className="w-20 h-20 mb-6 opacity-30" style={{ color: 'var(--text-secondary)' }} aria-hidden="true" />
            <p className="text-xl font-bold  text-[var(--text-secondary)]">List is Empty</p>
            <p className="text-base mt-2 font-medium text-[var(--text-tertiary)]">Tap Start Scanning below.</p>
          </div>
        ) : (
          cart.map((item) => (
            <div key={item.id} className="p-5 flex flex-col shadow-md rounded-lg" style={{ backgroundColor: 'var(--bg-secondary)', border: '2px solid var(--border-medium)' }}>
              <div className="flex justify-between items-start mb-4 gap-4">
                <div className="flex flex-col flex-1">
                  <span className="font-bold text-xl leading-tight text-[var(--text-primary)]">{item.name}</span>
                  {item.instance_barcode && <span className="font-mono text-sm mt-1 text-[var(--color-accent)]">Piece #{item.instance_barcode}</span>}
                  <div className="flex gap-2 mt-2">
                    <span className="text-xs font-semibold px-2 py-1 uppercase tracking-wider rounded-md bg-[var(--bg-tertiary)] text-[var(--text-secondary)] border border-[var(--border-medium)] tabular-nums">
                      MRP: ₹{formatINR(Number(item.selling_price ?? item.price ?? 0), 2)}
                    </span>
                    <span tabIndex={-1} className="outline-none text-xs font-semibold px-2 py-1 uppercase tracking-wider rounded-md group/msp cursor-help bg-[var(--bg-tertiary)] text-[var(--text-secondary)] border border-[var(--border-medium)] tabular-nums">
                      MSP: {userRole === 'owner' ? `₹${formatINR(Number(item.msp_price !== undefined ? item.msp_price : item.msp || 0), 2)}` : <span className="transition-all duration-300"><span className="group-hover/msp:hidden group-focus/msp:hidden">***</span><span className="hidden group-hover/msp:inline group-focus/msp:inline tabular-nums">₹{formatINR(Number(item.msp_price !== undefined ? item.msp_price : item.msp || 0), 2)}</span></span>}
                    </span>
                  </div>
                </div>
                <button 
                  onClick={() => updateQuantity(item.id, 0)} 
                  aria-label={`Remove ${item.name}`}
                  title={`Remove ${item.name}`}
                  className="w-12 h-12 flex items-center justify-center rounded-md font-bold text-2xl flex-shrink-0 bg-[var(--bg-tertiary)] text-[var(--color-error)] border border-[var(--color-error)]"
                >
                  <Trash2 className="w-6 h-6" aria-hidden="true" />
                </button>
              </div>
              
              <div className="flex justify-between items-center mt-2 pt-4" style={{ borderTop: '2px dashed var(--border-light)' }}>
                <span className="text-base font-semibold text-[var(--text-secondary)]">Quantity</span>
                <div className="flex items-center gap-2">
                  <button onClick={() => updateQuantity(item.id, Number(item.quantity) - 1)} className="w-14 h-14 flex items-center justify-center rounded-md bg-[var(--bg-tertiary)] active:bg-[var(--bg-hover)] text-[var(--text-primary)] border-2 border-[var(--border-medium)] font-bold text-3xl leading-none">-</button>
                  <input
                    type="number" inputMode="decimal"
                    min="0"
                    step="any"
                    value={item.quantity}
                    onChange={(e) => updateQuantity(item.id, e.target.value)}
                    className="w-20 h-14 text-center text-2xl font-bold rounded-md bg-[var(--bg-input)] text-[var(--text-input)] border-2 border-[var(--border-medium)] focus:outline-none focus:border-[var(--color-accent)] appearance-none m-0"
                  />
                  <button onClick={() => updateQuantity(item.id, Number(item.quantity) + 1)} className="w-14 h-14 flex items-center justify-center rounded-md bg-[var(--bg-tertiary)] active:bg-[var(--bg-hover)] text-[var(--text-primary)] border-2 border-[var(--border-medium)] font-bold text-3xl leading-none">+</button>
                </div>
              </div>
            </div>
          ))
        )}
      </div>

      {/* Footer / Camera Button */}
      <div className="p-3 md:p-4 flex-shrink-0 bg-[var(--bg-secondary)] border-t border-t-[var(--border-medium)]">
        <div className="flex justify-center">
          <button 
            onClick={() => {
              unlockAudio();
              setIsScanning(!isScanning);
            }}
            className={buttonClass({ variant: isScanning ? 'danger-outline' : cart.length > 0 ? 'secondary' : 'primary', size: 'lg', className: 'w-full md:max-w-md' })}
          >
            {isScanning ? (
              <>
                <CircleX className="w-5 h-5" aria-hidden="true" />
                Stop Camera
              </>
            ) : (
              <>
                <Camera className="w-5 h-5" aria-hidden="true" />
                Start Scanning
              </>
            )}
          </button>
        </div>
      </div>
    </div>
  );
}
