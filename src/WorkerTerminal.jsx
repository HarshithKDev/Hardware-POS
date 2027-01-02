import { useState, useRef, useEffect, useCallback, lazy, Suspense } from 'react';
import { useNavigate } from 'react-router-dom';
import { supabase } from './supabaseClient';
import ReceiptTemplate from './ReceiptTemplate';
import { PrintPreviewModal } from './AppModals';
import { useCart } from './contexts/CartContext';
import { useQueryClient } from '@tanstack/react-query';
import { getInventoryItemByBarcode, queueOfflineTransaction, getInventoryByQuery, saveInventoryBatch } from './services/db';
import { syncInventoryToLocal } from './services/sync';
import { CATCH_UP_EVENT } from './services/liveRefresh';
import { finalizeBillMetadata, buildScrewRow } from './services/billFinalize';
import { routeReceivedStockToStore } from './services/atomicStock';
import { beginCriticalWork } from './services/busyGuard';
import { buildTransactionItems } from './services/transactionPayload';
import { processSaleAtomic, saleArgsFromPayload, atomicSaleKnownAvailable } from './services/posRpc';
import { isNetworkishError } from './services/roleGuard';
import { useApp } from './AppContext';
import { generateId, formatDateTime, calculateMSP, formatINR, offlineReceiptNo, maxFinalAmount, unitText } from './utils';
import { SCAN_TIMEOUT_MS } from './constants';
import { usePhoneLayout } from './hooks/useMediaQuery';

import { ScanLine, Check, Plus, Search, Trash2, WifiOff, X } from 'lucide-react';
import CartTable from './components/cart/CartTable';
import CartMobileView from './components/cart/CartMobileView';
import { playScanSuccessSound, playScanErrorSound, playPaymentSuccessSound } from './services/audio';
import {
  CheckoutModal,
  SelectBatchModal,
  LooseItemModal,
  ScrewsModal,
  CuttableQuantityModal
} from './components/terminal';
import { broadcastStockUpdate, subscribeToStockUpdates } from './services/realtimeStock';
import { buttonClass } from './components/ui';
import { readRows } from './services/secureRead';
import { productSummary } from './services/productSummary';
import SaleSummary from './components/terminal/SaleSummary';
import { logActivity } from './services/auditLog';
import { isLooseByWeight } from './services/looseItems';
import { lineName } from './services/legacyScrews';

// The phone camera scanner (a large barcode library) loads only when the camera is opened,
// so a counter that never uses the camera never downloads it
const CheckoutCameraScanner = lazy(() => import('./components/scanner/CheckoutCameraScanner'));

// With no internet behind the Wi-Fi a request can hang for minutes: stop waiting and bill offline
const STOCK_CHECK_TIMEOUT_MS = 8000;
const withTimeout = (request, ms) => {
  let timer;
  const timeout = new Promise((resolve) => {
    timer = setTimeout(() => resolve({ data: null, error: { message: 'Request timed out' } }), ms);
  });
  return Promise.race([request, timeout]).finally(() => clearTimeout(timer));
};

/** What is charged for a quantity: the product can be set to round up to the next half. */
const billableFor = (item, qty) => (
  item?.billing_method === 'round_up' && !item.is_cuttable && qty !== '' ? Math.ceil(Number(qty) * 2) / 2 : qty
);

// Dynamic smart denomination suggestions for rapid cash checkout
// Screws popup state for (re)opening it on the screws line already in the cart (or a fresh one).
// A free line is billed at ₹0, so its entered amount comes from screw_value.
function screwsModalStateFor(existing) {
  if (!existing) return { isOpen: true, price: '', isFree: false };
  if (existing.is_free) return { isOpen: true, price: String(existing.screw_value ?? ''), isFree: true };
  const price = existing.customPriceInput !== undefined ? String(existing.customPriceInput) : String(existing.price || '');
  return { isOpen: true, price, isFree: false };
}

function getQuickTenderOptions(total) {
  if (!total || total <= 0) return [];
  const ceilTotal = Math.ceil(total);
  const pills = [];

  const standardNotes = [50, 100, 200, 500, 1000, 2000];

  // Nearest friendly note (next 50 or 100)
  if (ceilTotal < 500 && ceilTotal % 50 !== 0) {
    const next50 = Math.ceil(ceilTotal / 50) * 50;
    if (next50 > ceilTotal && !standardNotes.includes(next50)) {
      pills.push({ label: `₹${formatINR(next50, 0)}`, value: next50 });
    }
  } else if (ceilTotal >= 500 && ceilTotal < 2000 && ceilTotal % 100 !== 0) {
    const next100 = Math.ceil(ceilTotal / 100) * 100;
    if (next100 > ceilTotal && !standardNotes.includes(next100)) {
      pills.push({ label: `₹${formatINR(next100, 0)}`, value: next100 });
    }
  }

  // Next standard currency notes above total
  standardNotes.filter(n => n > ceilTotal).slice(0, 3).forEach(note => {
    if (!pills.some(p => p.value === note)) {
      pills.push({ label: `₹${formatINR(note, 0)}`, value: note });
    }
  });

  // If bill is large (>= 2000), offer next multiples of 500 and 1000
  if (ceilTotal >= 2000) {
    const next500 = Math.ceil(ceilTotal / 500) * 500;
    if (next500 > ceilTotal && !pills.some(p => p.value === next500)) {
      pills.push({ label: `₹${formatINR(next500, 0)}`, value: next500 });
    }
    const next1000 = Math.ceil(ceilTotal / 1000) * 1000;
    if (next1000 > next500 && !pills.some(p => p.value === next1000)) {
      pills.push({ label: `₹${formatINR(next1000, 0)}`, value: next1000 });
    }
  }

  return pills;
}

// ---------------------------------------------------------------
// Main WorkerTerminal component (orchestrator)
// ---------------------------------------------------------------
/** One row of the search list: name and barcode, with the price and the stock left. */
function SuggestionInfo({ item, activeTab, isWarehouseDisabled }) {
  const { minPrice, maxPrice, stock, place, inWarehouse } = productSummary(item, { activeTab, isWarehouseDisabled });
  const unit = unitText(item.unit);
  const price = (n) => `₹${formatINR(n, Number.isInteger(n) ? 0 : 2)}`;
  return (
    <>
      <span className="min-w-0 pr-3">
        <span title={String(item.name ?? '')} className="block line-clamp-2 break-words font-medium text-[var(--text-primary)]">{item.name}</span>
        <span className="font-mono text-xs text-[var(--color-accent)]">{item.barcode}</span>
      </span>
      <span className="shrink-0 text-right tabular-nums">
        {minPrice !== null && (
          <span className="block font-semibold text-[var(--text-primary)]">
            {price(minPrice)}{maxPrice > minPrice ? ` – ${price(maxPrice)}` : ''}
          </span>
        )}
        <span className={`block text-xs ${stock > 0 ? 'text-[var(--text-secondary)]' : 'text-[var(--color-error)]'}`}>
          {stock > 0 ? `${stock} ${unit} in ${place}` : inWarehouse > 0 ? `0 in store · ${inWarehouse} in warehouse` : 'Out of stock'}
        </span>
      </span>
    </>
  );
}

/** The question before emptying the list, as arguments for showConfirm. */
const clearQuestion = (activeTab, onYes) => (activeTab === 'checkout'
  ? ['Cancel this sale? All its items will be removed.', onYes, 'Cancel Sale', 'Cancel Sale', 'Keep Sale', true]
  : ['Remove all items from this list?', onYes, 'Clear Items', 'Clear Items', 'Keep Items', true]);

export default function WorkerTerminal({ activeTab, shopSettings, cashierName }) {
  const { showAlert, showConfirm, closeAlert, alertConfig, confirmConfig, userRole, isWarehouseDisabled, showToast } = useApp();
  const navigate = useNavigate();
  const queryClient = useQueryClient();

  useEffect(() => {
    if (activeTab === 'transfer' && isWarehouseDisabled) {
      navigate('/terminal/checkout', { replace: true });
    }
  }, [activeTab, isWarehouseDisabled, navigate]);

  const { 
    cart, setCart,
    removeItem: handleRemoveItem,
    activeCartTab, switchCartTab,
    cartSessions, setCartSessions, 
    heldCarts, setHeldCarts,
    cancelHeldCart
  } = useCart();
  const [manualBarcode, setManualBarcode] = useState('');
  const [isCheckingOut, setIsCheckingOut] = useState(false);
  // Synchronous guard: React state updates are async, so a fast double-click/Enter could start two sales
  const checkoutInFlightRef = useRef(false);
  const [lastReceipt, setLastReceipt] = useState(null);
  const [checkoutModal, setCheckoutModal] = useState({ isOpen: false, cashGiven: '', negotiatedTotal: '', paymentMethod: 'CASH', splitUpi: '', splitCash: '', customerName: '', customerPhone: '', error: '' });
  const [screwsModal, setScrewsModal] = useState({ isOpen: false, price: '', isFree: false });
  const [printPreviewOpen, setPrintPreviewOpen] = useState(false);
  const [suggestions, setSuggestions] = useState([]);
  const [showSuggestions, setShowSuggestions] = useState(false);
  const [looseItemModal, setLooseItemModal] = useState({ isOpen: false, item: null, qty: '' });
  const [selectedCartIndex, setSelectedCartIndex] = useState(null);

  // Refs for auto-scroll when new items are added
  const cartScrollRef = useRef(null);
  const mobileCartScrollRef = useRef(null);

  useEffect(() => {
    if (cart.length === 0) {
      setSelectedCartIndex(null);
    } else {
      setSelectedCartIndex(prev => {
        if (prev === null || prev >= cart.length) return cart.length - 1;
        return prev;
      });
    }
  }, [cart.length]);

  // Auto-scroll to bottom when a new item is scanned into the cart
  const prevCartLengthRef = useRef(cart.length);
  useEffect(() => {
    if (cart.length > prevCartLengthRef.current) {
      // New item added — scroll to bottom
      if (cartScrollRef.current) {
        cartScrollRef.current.scrollTo({ top: cartScrollRef.current.scrollHeight, behavior: 'smooth' });
      }
      if (mobileCartScrollRef.current) {
        mobileCartScrollRef.current.scrollTo({ top: mobileCartScrollRef.current.scrollHeight, behavior: 'smooth' });
      }
    }
    prevCartLengthRef.current = cart.length;
  }, [cart.length]);

  // Cuttable item states
  // Cut-length items: one dialog asking for the TOTAL quantity (ft / m / sqft) in every tab
  const [cuttableModal, setCuttableModal] = useState({ isOpen: false, modalData: null });
  
  // Batch selection
  const [selectBatchModal, setSelectBatchModal] = useState({ isOpen: false, item: null, batches: [] });

  // Pending Carts (Mobile Scanner)
  const [pendingCarts, setPendingCarts] = useState([]);
  
  // Offline status
  const [isOnline, setIsOnline] = useState(navigator.onLine);


  const [isInputFocused, setIsInputFocused] = useState(false);
  const isPhone = usePhoneLayout();

  // Phone checkout / receive / transfer: scan barcodes with the phone camera. The camera closes as soon as an item has
  // been added (one scan = one item); tap the camera button again to scan the next one.
  const [isCheckoutCameraOpen, setIsCheckoutCameraOpen] = useState(false);
  const prevCartForCameraRef = useRef(cart);
  useEffect(() => {
    const prev = prevCartForCameraRef.current || [];
    prevCartForCameraRef.current = cart;
    if (!isCheckoutCameraOpen) return;
    // An item was added (new line, or a higher quantity): close the camera
    const added = cart.some(item => {
      const before = prev.find(p => p.id === item.id);
      return !before || (Number(item.quantity) || 0) > (Number(before.quantity) || 0);
    });
    if (added) {
      try { navigator.vibrate?.(40); } catch { /* not supported */ }
      setIsCheckoutCameraOpen(false);
    }
  }, [cart, isCheckoutCameraOpen]);
  // Pause the camera while any popup needs the cashier's attention
  const isCheckoutCameraPaused = Boolean(
    checkoutModal.isOpen || screwsModal.isOpen || looseItemModal.isOpen || cuttableModal.isOpen ||
    selectBatchModal.isOpen || printPreviewOpen || alertConfig?.isOpen || confirmConfig?.isOpen
  );
  // Payment screen: the camera is no longer needed
  useEffect(() => {
    if (checkoutModal.isOpen && isCheckoutCameraOpen) setIsCheckoutCameraOpen(false);
  }, [checkoutModal.isOpen, isCheckoutCameraOpen]);
  const barcodeBuffer = useRef('');
  const lastKeyTime = useRef(Date.now());
  const lastScanKeyTime = useRef(0);
  const scanBurstBuffer = useRef('');
  const scanBurstTimestamps = useRef([]);
  const beforeBurstRef = useRef(null);
  const cartRef = useRef(cart);
  // Refs for values used inside the keydown closure (fixes stale closure #18)
  const activeTabRef = useRef(activeTab);
  const showAlertRef = useRef(showAlert);

  useEffect(() => { cartRef.current = cart; }, [cart]);


  useEffect(() => { activeTabRef.current = activeTab; }, [activeTab]);
  // Live value for the scan handler, which is created once (setting can change while the terminal is open)
  const isWarehouseDisabledRef = useRef(isWarehouseDisabled);
  useEffect(() => { isWarehouseDisabledRef.current = isWarehouseDisabled; }, [isWarehouseDisabled]);
  
  useEffect(() => {
    // Prevent state desync ("COMMAREA Loss") by resetting modals when navigating between tabs
    setCuttableModal({ isOpen: false, modalData: null });
    setLooseItemModal({ isOpen: false, item: null, qty: '' });
    setManualBarcode('');
    setSuggestions([]);
    setShowSuggestions(false);
  }, [activeTab]);

  useEffect(() => { showAlertRef.current = showAlert; }, [showAlert]);

  useEffect(() => {
    const handleOnline = () => setIsOnline(true);
    const handleOffline = () => setIsOnline(false);
    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);

    // Background delta sync on terminal load to guarantee local DB is up to date with Supabase
    if (navigator.onLine) {
      syncInventoryToLocal(userRole);
    }

    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
    };
  }, [userRole]);

  useEffect(() => {
    if (activeTab === 'checkout') {
      const fetchPending = async () => {
        const shopId = localStorage.getItem('shop_id');
        let q = supabase.from('pending_carts').select('*').eq('status', 'pending').order('created_at', { ascending: true });
        if (shopId) {
          q = q.eq('shop_id', shopId);
        }
        const { data } = await q;
        if (data) setPendingCarts(data);
      };
      fetchPending();
      
      const shopFilter = localStorage.getItem('shop_id');
      const channel = supabase.channel(`pending_carts_changes_${shopFilter || 'all'}`)
        .on('postgres_changes', { event: '*', schema: 'public', table: 'pending_carts', ...(shopFilter ? { filter: `shop_id=eq.${shopFilter}` } : {}) }, () => {
          fetchPending();
        })
        .subscribe();
      window.addEventListener(CATCH_UP_EVENT, fetchPending);
      return () => {
        window.removeEventListener(CATCH_UP_EVENT, fetchPending);
        supabase.removeChannel(channel);
      };
    }
  }, [activeTab]);

  // Realtime Terminal Stock Broadcasting Listener
  useEffect(() => {
    const currentShopId = shopSettings?.id || (typeof localStorage !== 'undefined' ? localStorage.getItem('shop_id') : null);
    const sub = subscribeToStockUpdates({
      shopId: currentShopId,
      getCartItems: () => cartRef.current || [],
      onStockUpdate: () => {
        queryClient.invalidateQueries({ queryKey: ['inventory'] });
      },
      onCartConflict: ({ item, remainingStoreStock }) => {
        playScanErrorSound();
        showAlertRef.current?.(
          `Another counter terminal just sold units of "${item.name}". Remaining store stock is now ${remainingStoreStock} ${unitText(item.unit)}. Please check the cart quantities.`,
          "Stock Depleted by Other Terminal"
        );
      }
    });

    return () => {
      sub.unsubscribe();
    };
  }, [shopSettings?.id, queryClient]);


  // Re-created each render on purpose: the keyboard-shortcut listener re-attaches every render so it always sees the current cart
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const handleHoldCart = () => {
    if (cart.length === 0) return;
    if (activeCartTab !== 'local') {
      showAlertRef.current("You can only hold the current bill.", "Notice");
      return;
    }
    const newHeld = {
      id: 'held_' + generateId(),
      name: `Hold ${new Date().toLocaleTimeString([], {hour: 'numeric', minute:'2-digit', hour12: true})}`,
      items: cart
    };
    setHeldCarts(prev => [...prev, newHeld]);
    setCart([]);
    setCartSessions(prev => ({ ...prev, local: [] }));
  };

  useEffect(() => {
    if (manualBarcode.trim().length < 2) {
      setSuggestions([]);
      setShowSuggestions(false);
      return;
    }
    let isCurrent = true;
    const fetchSuggestions = async () => {
      try {
        const searchStr = manualBarcode.trim();
        const baseSearch = searchStr;
        const { data: parentData } = await getInventoryByQuery({
          limit: 10,
          offset: 0,
          search: baseSearch,
        });

        if (!isCurrent) return;
        
        let finalSuggestions = parentData || [];

        // Online fallback if local IndexedDB doesn't have the newly created item yet.
        // Only once typing pauses: a barcode typed or scanned key by key would otherwise
        // send one server request per character.
        if (finalSuggestions.length === 0 && navigator.onLine) {
          await new Promise(r => setTimeout(r, 350));
          if (!isCurrent) return;
          try {
            const shopId = localStorage.getItem('shop_id');
            let q = supabase
              .from('product_master_public')
              .select('*')
              .ilike('name', `%${baseSearch}%`)
              .eq('is_active', true)
              .limit(10);
            if (shopId) q = q.eq('shop_id', shopId);
            const { data: remoteMatches } = await q;
            if (remoteMatches && remoteMatches.length > 0 && isCurrent) {
              finalSuggestions = remoteMatches;
              // Trigger a background sync to pull down the new item and its batches into IndexedDB
              syncInventoryToLocal(userRole);
            }
          } catch (remoteErr) {
            console.warn("Online suggestion fallback error:", remoteErr);
          }
        }
        
        if (!isCurrent) return;
        setSuggestions(finalSuggestions);
        setShowSuggestions(true);
      } catch (error) {
        if (!isCurrent) return;
        console.error("Suggestion fetch error:", error);
      }
    };
    const timer = setTimeout(fetchSuggestions, 150);
    return () => {
      isCurrent = false;
      clearTimeout(timer);
    };
  }, [manualBarcode, userRole]);

  const processScan = useCallback(async (scannedCode) => {
    try {
      const cleanBarcode = scannedCode.trim();
      if (!cleanBarcode) return;

      if (activeTabRef.current === 'checkout' && cleanBarcode.toUpperCase() === 'SCREWS') {
        const existing = cartRef.current.find(i => i.is_screw || i.barcode === 'SCREWS');
        setScrewsModal(screwsModalStateFor(existing));
        return;
      }

      let scannedBatchNumber = null;
    let searchBarcode = cleanBarcode.replace(/\s+/g, '-'); // Scanner keyboard mapping issues sometimes turn hyphens into spaces

    // First try exact match in inventory
    let item = cartRef.current.find(i => i.barcode === searchBarcode && !i.is_cuttable);
    if (!item) {
      item = await getInventoryItemByBarcode(searchBarcode);
    }

    // If exact match fails, check if it's a hyphenated instance barcode for cuttables or batches
    // Batch labels are [barcode]-[batch] (e.g. 1002-03). Old cut-piece labels
    // ([barcode]-[batch][piece] like 1002-0104, or 1002-01-04) still scan to their batch.
    if (!item && searchBarcode.includes('-')) {
      const parts = searchBarcode.split('-');
      if (parts.length >= 2 && parts.slice(1).every(p => p !== '' && !isNaN(p))) {
        const parentItem = await getInventoryItemByBarcode(parts[0]);
        if (parentItem) {
          searchBarcode = parts[0];
          item = parentItem;
          const exact = Number(parts[1]);
          const hasExactBatch = (parentItem.batches || []).some(b => b.batch_number === exact);
          if (parts.length === 2 && !hasExactBatch && parentItem.is_cuttable && parts[1].length > 2) {
            scannedBatchNumber = Number(parts[1].slice(0, 2)); // legacy piece label
          } else {
            scannedBatchNumber = exact;
          }
        }
      }
    }

    if (!item) {
      playScanErrorSound();
      return showAlertRef.current(`Barcode ${cleanBarcode} not found.`, "Barcode not found");
    }

    if (item) {
      const currentTab = activeTabRef.current;

      // Cuttable items logic (Receive, Transfer, Checkout)
      if (item.is_cuttable) {
        // Resolve batch
        let selectedBatch = null;
        if (scannedBatchNumber !== null && item.batches) {
          selectedBatch = item.batches.find(b => b.batch_number === scannedBatchNumber);
        }

        if (!selectedBatch && item.batches) {
          if (item.batches.length === 1) {
            selectedBatch = item.batches[0];
          } else if (item.batches.length > 1) {
            if (currentTab === 'checkout') {
              const activeWithStock = item.batches.filter(b => {
                const s = isWarehouseDisabledRef.current 
                  ? (Number(b.stock_store || 0) + Number(b.stock_warehouse || 0)) 
                  : Number(b.stock_store || 0);
                return s > 0;
              });
              if (activeWithStock.length === 1) {
                selectedBatch = activeWithStock[0];
              } else {
                setSelectBatchModal({ isOpen: true, item, batches: item.batches });
                setManualBarcode('');
                return;
              }
            } else {
              setSelectBatchModal({ isOpen: true, item, batches: item.batches });
              setManualBarcode('');
              return;
            }
          }
        }

        if (!selectedBatch && (!item.batches || item.batches.length === 0)) {
          playScanErrorSound();
          showAlertRef.current(`No batches exist for ${item.name}. Please create a batch first in Inventory.`, "No Batches");
          setManualBarcode('');
          return;
        }

        // Cut-length item: ask for the total quantity (e.g. 200 ft received, 30 ft sold).
        // Scanning again for an item already in the cart adds to that line.
        if (currentTab === 'receive' || currentTab === 'transfer' || currentTab === 'checkout') {
          setCuttableModal({
            isOpen: true,
            modalData: { item, batch: selectedBatch, action: currentTab }
          });
          setManualBarcode('');
          return;
        }
      }

      // Normal items batch auto-selection if scanned a specific batch barcode
      let autoSelectedBatch = null;
      if (scannedBatchNumber !== null && item.batches) {
        const specificBatch = item.batches.find(b => b.batch_number === scannedBatchNumber);
        if (specificBatch) {
          autoSelectedBatch = specificBatch;
        } else {
          playScanErrorSound();
          return showAlertRef.current(`Batch #${String(scannedBatchNumber).padStart(2,'0')} of ${item.name} not found.`, "Batch Not Found");
        }
      }

      // Normal items batch selection and stock check
      if (!item.is_cuttable || (item.is_cuttable && currentTab === 'receive')) {
        let availableBatches = item.batches ? [...item.batches] : [];

        if (autoSelectedBatch) {
           if (currentTab === 'checkout' || currentTab === 'transfer') {
             const stockField = currentTab === 'transfer' ? 'stock_warehouse' : 'stock_store';
             const locationName = currentTab === 'transfer' ? 'warehouse' : 'store';
             const bStock = (currentTab === 'checkout' && isWarehouseDisabledRef.current)
               ? (Number(autoSelectedBatch.stock_store || 0) + Number(autoSelectedBatch.stock_warehouse || 0))
               : Number(autoSelectedBatch[stockField] || 0);
             if (bStock <= 0) {
               playScanErrorSound();
               return showAlertRef.current(`Batch #${String(scannedBatchNumber).padStart(2,'0')} of ${item.name} is out of stock in the ${locationName}.`, "Out of Stock");
             }
           }
           availableBatches = [autoSelectedBatch];
        }

        // Show popup if multiple batches available and none auto-selected
        if (availableBatches.length > 1 && !autoSelectedBatch) {
          setSelectBatchModal({ isOpen: true, item, batches: availableBatches });
          setManualBarcode('');
          return;
        } else if (availableBatches.length === 1 && !autoSelectedBatch) {
          autoSelectedBatch = availableBatches[0];
        } else if (availableBatches.length === 0) {
          playScanErrorSound();
          return showAlertRef.current(`No batches exist for ${item.name}. Please create a batch first.`, "No Batches");
        }
        
        // Stock Limits Check
        if (currentTab === 'checkout' || currentTab === 'transfer') {
          const stockField = currentTab === 'transfer' ? 'stock_warehouse' : 'stock_store';
          const locationName = currentTab === 'transfer' ? 'warehouse' : 'store';
          const totalStock = availableBatches.length === 1 
            ? ((currentTab === 'checkout' && isWarehouseDisabledRef.current)
                ? (Number(autoSelectedBatch.stock_store || 0) + Number(autoSelectedBatch.stock_warehouse || 0))
                : Number(autoSelectedBatch[stockField] || 0))
            : (item.batches 
                ? item.batches.reduce((sum, b) => sum + ((currentTab === 'checkout' && isWarehouseDisabledRef.current) ? (Number(b.stock_store || 0) + Number(b.stock_warehouse || 0)) : Number(b[stockField] || 0)), 0)
                : ((currentTab === 'checkout' && isWarehouseDisabledRef.current) ? (Number(item.stock_store || 0) + Number(item.stock_warehouse || 0)) : Number(item[stockField] || 0)));
          
          const currentCartItem = cartRef.current.find(c => c.barcode === item.barcode && (!autoSelectedBatch || c.batch_id === autoSelectedBatch.batch_id));
          const currentQty = currentCartItem ? (Number(currentCartItem.quantity) || 0) : 0;
          
          if (totalStock <= 0) {
            playScanErrorSound();
            return showAlertRef.current(`${item.name} is out of stock in the ${locationName}.`, "Out of Stock");
          }
          if (currentQty >= totalStock) {
            playScanErrorSound();
            return showAlertRef.current(`You only have ${totalStock} of ${item.name} in the ${locationName}.`, "Stock Limit");
          }
        }
      }

      if (item.is_loose_item) {
        setLooseItemModal({ isOpen: true, item, batch: autoSelectedBatch, qty: '' });
        return;
      }

      playScanSuccessSound();
      setCart(prev => {
        const batch = autoSelectedBatch || (item.batches && item.batches.length === 1 ? item.batches[0] : null);
        const defaultPrice = batch?.selling_price ?? item.price;
        const msp = batch?.msp ?? item.msp;
        const batchId = batch ? batch.batch_id : null;
        
        const idx = prev.findIndex(c => c.barcode === item.barcode && c.batch_id === batchId);
        if (idx >= 0) { 
          const up = [...prev]; 
          up[idx] = { ...up[idx], quantity: (Number(up[idx].quantity) || 0) + 1, billableQuantity: billableFor(up[idx], (Number(up[idx].quantity) || 0) + 1), customTotalInput: undefined }; 
          return up; 
        }
        
        return [...prev, { 
          ...item, 
          id: generateId(), 
          scanned_barcode: (batch && batch.batch_number) ? `${item.barcode}-${String(batch.batch_number).padStart(2, '0')}` : cleanBarcode,
          customPriceInput: Number(defaultPrice || 0).toFixed(2), 
          price: defaultPrice,
          msp: msp,
          batch_id: batchId,
          batch_number: batch ? batch.batch_number : null,
          discountPct: 0, 
          quantity: (item.unit === 'SQFT' && item.is_cuttable) ? 0 : 1, 
          billableQuantity: (item.unit === 'SQFT' && item.is_cuttable) ? 0 : 1, 
          unit: item.unit || 'PCS', 
          length: '', width: '', rolls: '1',
          purchase_cost: Number(batch?.purchase_cost ?? (item.cost_price || 0)).toFixed(2), 
          selling_price: Number(batch?.selling_price ?? (item.price || 0)).toFixed(2),
          msp_price: Number(calculateMSP(batch, item)).toFixed(2)
        }];
      });
    }
    } catch (error) {
      console.error("Scan Error:", error);
      playScanErrorSound();
      showAlertRef.current(error.message || "An error occurred while looking up the barcode.", "Scanner Error");
    }
  }, [setCart]);



  const handleLooseItemSubmit = (e) => {
    if (e) e.preventDefault();
    const { item, batch: targetBatch = null, qty } = looseItemModal;
    const isSameLine = (c) => c.barcode === item.barcode && (!targetBatch || c.batch_id === targetBatch.batch_id);
    const stockSource = targetBatch || item; // the line is sold from one batch, so only its stock counts
    const isLooseKg = isLooseByWeight(item);
    const isCheckout = activeTab === 'checkout';

    // In checkout, loose KG items are entered in grams by the user
    const addQty = (isCheckout && isLooseKg) ? (Number(qty) / 1000) : (Number(qty) || 0);
    const enteredGrams = (isCheckout && isLooseKg) ? Math.round(Number(qty)) : null;

    if (addQty <= 0) {
      setLooseItemModal({ isOpen: false, item: null, qty: '' });
      return;
    }

    if (activeTab === 'checkout') {
      const currentCartItem = cart.find(isSameLine);
      const currentQty = currentCartItem ? (Number(currentCartItem.quantity) || 0) : 0;
      const proposedQty = currentQty + addQty;
      const maxStock = isWarehouseDisabled 
        ? (Number(stockSource.stock_store || 0) + Number(stockSource.stock_warehouse || 0)) 
        : Number(stockSource.stock_store || 0);
      if (proposedQty > maxStock) {
        playScanErrorSound();
        if (isLooseKg) {
          showAlert(`You only have ${maxStock} kg of ${item.name} in the store. You tried to add ${enteredGrams} g (${addQty.toFixed(3)} kg).`, "Stock Limit");
        } else {
          showAlert(`You only have ${maxStock} of ${item.name} in the store.`, "Stock Limit");
        }
        return;
      }
    } else if (activeTab === 'transfer') {
      const currentCartItem = cart.find(isSameLine);
      const currentQty = currentCartItem ? (Number(currentCartItem.quantity) || 0) : 0;
      const proposedQty = currentQty + addQty;
      const maxWhse = Number(stockSource.stock_warehouse || 0);
      if (proposedQty > maxWhse) {
        playScanErrorSound();
        showAlert(`You only have ${maxWhse} kg of ${item.name} in the warehouse.`, "Stock Limit");
        return;
      }
    }

    playScanSuccessSound();
    setCart(prev => {
      const idx = prev.findIndex(isSameLine);
      if (idx >= 0) {
        const up = [...prev];
        const newQty = (Number(up[idx].quantity) || 0) + addQty;
        up[idx] = { 
          ...up[idx], 
          quantity: newQty,
          billableQuantity: newQty,
          customTotalInput: undefined,
          grams: isLooseKg ? Math.round(newQty * 1000) : undefined
        };
        return up;
      }
      
      return [...prev, {
        ...item,
        id: generateId(),
        scanned_barcode: targetBatch && targetBatch.batch_number ? `${item.barcode}-${String(targetBatch.batch_number).padStart(2, '0')}` : item.barcode,
        batch_id: targetBatch ? targetBatch.batch_id : null,
        batch_number: targetBatch ? targetBatch.batch_number : null,
        customPriceInput: Number(targetBatch ? targetBatch.selling_price : (item.price || 0)).toFixed(2),
        price: targetBatch ? targetBatch.selling_price : item.price,
        msp: calculateMSP(targetBatch, item),
        purchase_cost: Number(targetBatch && targetBatch.purchase_cost !== undefined ? targetBatch.purchase_cost : item.cost_price || 0).toFixed(2),
        selling_price: Number(targetBatch && targetBatch.selling_price !== undefined ? targetBatch.selling_price : item.price || 0).toFixed(2),
        msp_price: Number(calculateMSP(targetBatch, item)).toFixed(2),
        discountPct: 0,
        quantity: addQty,
        billableQuantity: addQty,
        grams: isLooseKg ? Math.round(addQty * 1000) : undefined,
        unit: item.unit || 'PCS',
        length: '', width: '', rolls: '1'
      }];
    });
    setLooseItemModal({ isOpen: false, item: null, qty: '' });
  };
  
  const handleSelectBatchSubmit = (batch) => {
    const item = selectBatchModal.item;
    setSelectBatchModal({ isOpen: false, item: null, batches: [] });
    
    if (item.is_cuttable && ['receive', 'transfer', 'checkout'].includes(activeTabRef.current)) {
      setCuttableModal({
        isOpen: true,
        modalData: { item, batch, action: activeTabRef.current }
      });
      return;
    }
    
    // Loose items ask how much was weighed out
    if (item.is_loose_item) {
      setLooseItemModal({ isOpen: true, item, batch, qty: '' });
      return;
    }

    const tab = activeTabRef.current;
    if (tab === 'checkout' || tab === 'transfer') {
      const store = Number(batch.stock_store || 0);
      const whse = Number(batch.stock_warehouse || 0);
      const left = tab === 'transfer' ? whse : (isWarehouseDisabledRef.current ? store + whse : store);
      const inCart = Number(cartRef.current.find(c => c.barcode === item.barcode && c.batch_id === batch.batch_id)?.quantity) || 0;
      if (inCart + 1 > left) {
        playScanErrorSound();
        showAlertRef.current(`You only have ${left} of ${item.name} in this batch in the ${tab === 'transfer' ? 'warehouse' : 'store'}.`, 'Stock Limit');
        return;
      }
    }

    playScanSuccessSound();
    setCart(prev => {
      const idx = prev.findIndex(c => c.barcode === item.barcode && c.batch_id === batch.batch_id);
      if (idx >= 0) {
        const up = [...prev];
        up[idx] = { ...up[idx], quantity: (Number(up[idx].quantity) || 0) + 1, billableQuantity: billableFor(up[idx], (Number(up[idx].quantity) || 0) + 1), customTotalInput: undefined };
        return up;
      }
      return [...prev, {
        ...item,
        id: generateId(),
        scanned_barcode: `${item.barcode}-${String(batch.batch_number).padStart(2, '0')}`,
        customPriceInput: Number(batch.selling_price || 0).toFixed(2),
        price: batch.selling_price,
        msp: calculateMSP(batch, item),
        purchase_cost: Number(batch.purchase_cost !== undefined ? batch.purchase_cost : item.cost_price || 0).toFixed(2),
        selling_price: Number(batch.selling_price !== undefined ? batch.selling_price : item.price || 0).toFixed(2),
        msp_price: Number(calculateMSP(batch, item)).toFixed(2),
        batch_id: batch.batch_id,
        batch_number: batch.batch_number,
        discountPct: 0,
        quantity: 1,
        billableQuantity: 1,
        unit: item.unit || 'PCS',
        length: '', width: '', rolls: '1'
      }];
    });
  };

  const handleCuttableSubmit = ({ item, batch, qty, cartItemId }) => {
    playScanSuccessSound();
    const total = Math.round(Number(qty) * 100) / 100;
    setCart(prev => {
      // Editing an existing line: replace its quantity
      if (cartItemId) {
        return prev.map(c => c.id === cartItemId
          ? { ...c, quantity: total, actual_quantity: total, billableQuantity: total, customTotalInput: undefined }
          : c);
      }
      // Same item + batch already in the cart: add to it
      const idx = prev.findIndex(c => c.barcode === item.barcode && c.batch_id === (batch?.batch_id || null));
      if (idx >= 0) {
        const updated = [...prev];
        const newTotal = Math.round(((Number(updated[idx].actual_quantity ?? updated[idx].quantity) || 0) + total) * 100) / 100;
        updated[idx] = { ...updated[idx], quantity: newTotal, actual_quantity: newTotal, billableQuantity: newTotal, customTotalInput: undefined };
        return updated;
      }
      const sellPrice = Number(batch?.selling_price ?? (item.price || 0));
      return [...prev, {
        ...item,
        id: generateId(),
        scanned_barcode: batch?.batch_number ? `${item.barcode}-${String(batch.batch_number).padStart(2, '0')}` : item.barcode,
        batch_id: batch?.batch_id || null,
        batch_number: batch?.batch_number || null,
        quantity: total,
        actual_quantity: total,
        billableQuantity: total,
        unit: item.unit,
        purchase_cost: Number(batch?.purchase_cost ?? (item.cost_price || 0)).toFixed(2),
        selling_price: sellPrice.toFixed(2),
        msp_price: Number(calculateMSP(batch, item)).toFixed(2),
        price: sellPrice.toFixed(2),
        msp: Number(calculateMSP(batch, item)).toFixed(2),
        customPriceInput: sellPrice.toFixed(2),
        discountPct: 0,
        is_cuttable: true,
        instance_barcode: null
      }];
    });
    setCuttableModal({ isOpen: false, modalData: null });
  };

  const handleEditCuttableItem = useCallback(async (cartItem) => {
    let inventoryItem = null;
    try {
      inventoryItem = await getInventoryItemByBarcode(cartItem.barcode);
    } catch (e) {
      console.warn("Could not fetch inventory item for edit:", e);
    }
    const item = inventoryItem || cartItem;
    const batch = item?.batches?.find(b => b.batch_id === cartItem.batch_id) || {
      batch_id: cartItem.batch_id,
      batch_number: cartItem.batch_number,
      selling_price: cartItem.selling_price || cartItem.price,
      purchase_cost: cartItem.purchase_cost,
      msp: cartItem.msp,
      stock_store: cartItem.stock_store
    };

    setCuttableModal({
      isOpen: true,
      modalData: {
        item,
        batch,
        action: activeTabRef.current,
        cartItemId: cartItem.id,
        initialQty: Number(cartItem.actual_quantity ?? cartItem.quantity) || ''
      }
    });
  }, []);

  const updateQuantity = useCallback((id, val, explicitGrams) => {
    setCart(prev => {
      let limitMsg = '';
      const newCart = prev.map(i => {
        if (i.id === id) {
          let newQty = val === '' ? '' : Math.max(0, Number(val));
          const isLooseKg = isLooseByWeight(i);

          if (activeTab === 'checkout' && val !== '') {
            const rawStock = i.batch_id && i.batches 
              ? (isWarehouseDisabled 
                  ? (Number(i.batches.find(b => b.batch_id === i.batch_id)?.stock_store || 0) + Number(i.batches.find(b => b.batch_id === i.batch_id)?.stock_warehouse || 0))
                  : Number(i.batches.find(b => b.batch_id === i.batch_id)?.stock_store || 0))
              : (isWarehouseDisabled 
                  ? (Number(i.stock_store || 0) + Number(i.stock_warehouse || 0))
                  : Number(i.stock_store || 0));
            const otherCartQty = prev.filter(c => c.id !== id && c.barcode === i.barcode && (!i.batch_id || c.batch_id === i.batch_id))
              .reduce((sum, c) => sum + (Number(c.actual_quantity !== undefined ? c.actual_quantity : c.quantity) || 0), 0);
            const maxStock = Math.max(0, Math.round((rawStock - otherCartQty) * 100) / 100);
            if (newQty > maxStock) {
              limitMsg = isLooseKg 
                ? `You only have ${maxStock} kg in this batch in the store.`
                : `You only have ${maxStock} in this batch in the store.`;
              newQty = maxStock;
            }
          }
          
          if (i.is_cuttable) {
            // Cut-length items: quantity = total length/area in every tab (no pieces)
            return {
              ...i,
              quantity: newQty,
              actual_quantity: newQty,
              billableQuantity: newQty,
              customTotalInput: undefined
            };
          }

          const billableQty = billableFor(i, newQty);
          const updatedGrams = explicitGrams !== undefined
            ? explicitGrams
            : (isLooseKg && newQty !== '' ? Math.round(Number(newQty) * 1000) : i.grams);

          return { 
            ...i, 
            quantity: newQty, 
            billableQuantity: billableQty, 
            grams: updatedGrams,
            customTotalInput: undefined 
          };
        }
        return i;
      }).filter(i => i.quantity !== 0);
      if (limitMsg) setTimeout(() => showAlert(limitMsg, "Stock Limit"), 0);
      return newCart;
    });
  }, [activeTab, isWarehouseDisabled, showAlert, setCart]);



  const handleCustomPriceChange = useCallback((id, val) => setCart(prev => prev.map(i => i.id === id ? { ...i, customPriceInput: val, customTotalInput: undefined } : i)), [setCart]);
  const handleCustomPriceChangeGroup = useCallback((groupKey, val) => setCart(prev => prev.map(i => {
    const iKey = i.barcode + '_' + (i.batch_id || 'default');
    return (iKey === groupKey && i.is_cuttable) ? { ...i, customPriceInput: val, customTotalInput: undefined } : i;
  })), [setCart]);

  const handleCustomTotalChange = useCallback((id, val, qty) => setCart(prev => prev.map(i => {
    if (i.id === id) {
      const numVal = Number(val);
      if (!isNaN(numVal) && qty > 0) {
        return { ...i, customTotalInput: val, customPriceInput: numVal / qty };
      }
      return { ...i, customTotalInput: val };
    }
    return i;
  })), [setCart]);

  const handleCustomTotalChangeGroup = useCallback((groupKey, val, totalQty) => setCart(prev => prev.map(i => {
    const iKey = i.barcode + '_' + (i.batch_id || 'default');
    if (iKey === groupKey && i.is_cuttable) {
      const numVal = Number(val);
      if (!isNaN(numVal) && totalQty > 0) {
        return { ...i, customTotalInput: val, customPriceInput: numVal / totalQty };
      }
      return { ...i, customTotalInput: val };
    }
    return i;
  })), [setCart]);

  const applyCustomPriceBlur = useCallback((id) => setCart(prev => prev.map(i => {
    if (i.id === id) {
      if (i.is_screw || i.barcode === 'SCREWS') {
        const val = Number(i.customPriceInput) || Number(i.price || 0);
        return {
          ...i,
          price: val,
          selling_price: val.toFixed(2),
          customPriceInput: val.toFixed(2),
          customTotalInput: val.toFixed(2),
          discountPct: 0
        };
      }
      const qty = i.billableQuantity !== undefined && i.billableQuantity !== '' ? Number(i.billableQuantity) : (i.quantity === '' ? 0 : Number(i.quantity));
      let val = Number(i.customPriceInput); if (isNaN(val)) val = Number(i.price || 0);
      const msp = Number(i.msp_price) || Number(i.msp) || Number(i.cost_price) || 0;
      const mrp = Number(i.price || 0);
      if (val < msp && msp > 0) {
        setTimeout(() => showAlertRef.current(`Cannot sell ${i.name} below MSP (₹${formatINR(msp, 2)})`, "Price Error"), 0);
        val = msp;
      }
      const disc = (mrp > 0 && val < mrp) ? ((mrp - val) / mrp) * 100 : 0;
      return { ...i, customPriceInput: val, customTotalInput: (val * qty).toFixed(2), discountPct: disc };
    }
    return i;
  })), [setCart]);

  const handleCustomPriceBlurGroup = useCallback((groupKey) => {
    setCart(prev => {
      return prev.map(i => {
        const iKey = i.barcode + '_' + (i.batch_id || 'default');
        if (iKey === groupKey && i.is_cuttable) {
          const msp = Number(i.msp_price) || Number(i.msp) || Number(i.cost_price) || 0;
          let val = Number(i.customPriceInput);
          if (isNaN(val) || val <= 0) val = Number(i.price);
          if (val < msp && msp > 0) {
            setTimeout(() => showAlertRef.current(`Cannot sell ${i.name} below MSP (₹${formatINR(msp, 2)})`, "Price Error"), 0);
            val = msp;
          }
          let newDisc = 0;
          if (Number(i.price) > 0 && val < Number(i.price)) {
            newDisc = ((Number(i.price) - val) / Number(i.price)) * 100;
          }
          const groupQty = cart.filter(c => (c.barcode + '_' + (c.batch_id || 'default')) === groupKey && c.is_cuttable).reduce((sum, c) => sum + (c.billableQuantity !== undefined && c.billableQuantity !== '' ? Number(c.billableQuantity) : (c.quantity === '' ? 0 : Number(c.quantity))), 0);
          return { ...i, customPriceInput: val, customTotalInput: groupQty > 0 ? (val * groupQty).toFixed(2) : '', discountPct: newDisc };
        }
        return i;
      });
    });
  }, [cart, setCart]);

  const calculateTotal = useCallback(() => cart.reduce((tot, i) => {
    const qty = i.billableQuantity !== undefined && i.billableQuantity !== '' ? Number(i.billableQuantity) : (i.quantity === '' ? 0 : Number(i.quantity));
    const price = i.customPriceInput !== undefined && i.customPriceInput !== '' ? Number(i.customPriceInput) : Number(i.price || 0);
    return tot + Math.round(price * qty * 100);
  }, 0) / 100, [cart]);
  
  const calculateTotalUnits = useCallback(() => cart.reduce((tot, i) => tot + (i.quantity === '' ? 0 : Number(i.quantity)), 0), [cart]);

  const handleRestoreCart = useCallback(async (tabId, overrideItems = null) => {
    if (tabId !== 'local' && !tabId.startsWith('held_')) {
      let lockSuccess = false;
      let error = null;
      try {
        ({ data: lockSuccess, error } = await supabase.rpc('lock_pending_cart', { p_cart_id: tabId }));
      } catch (e) {
        error = e;
      }
      if (error) {
        console.warn('Worker cart could not be opened:', error.message);
        showAlertRef.current('This staff cart could not be opened. Check the internet connection and try again.', "Couldn't open cart");
        return;
      }
      if (!lockSuccess) {
        showAlertRef.current("Another cashier is already processing this cart.", "Cart Locked");
        return;
      }
    }

    let itemsToRestore = overrideItems;
    if (!itemsToRestore) {
      if (tabId === 'local') {
        itemsToRestore = cartSessions['local'] || [];
      } else {
        const hc = heldCarts.find(c => c.id === tabId);
        itemsToRestore = cartSessions[tabId] || (hc ? hc.items : []);
      }
    }

    if (itemsToRestore.length > 0) {
      let priceChanged = false;
      let itemRemoved = false;
      const updatedItemsRaw = await Promise.all(itemsToRestore.map(async (item) => {
        if (item.is_screw || item.barcode === 'SCREWS') {
          return item;
        }
        const liveItem = await getInventoryItemByBarcode(item.barcode);
        if (!liveItem) {
          itemRemoved = true;
          return null;
        }
        
        let livePrice = Number(liveItem.price || 0);
        let liveMsp = Number(calculateMSP(null, liveItem)) || 0;
        if (item.batch_id && liveItem.batches) {
          const liveBatch = liveItem.batches.find(b => b.batch_id === item.batch_id);
          if (!liveBatch) {
            itemRemoved = true;
            return null;
          }
          livePrice = Number(liveBatch.selling_price || 0);
          liveMsp = Number(calculateMSP(liveBatch, liveItem)) || 0;
        }
        // The lowest allowed price may have changed too, even when the MRP did not
        const lowest = liveMsp > 0 ? { msp: liveMsp, msp_price: liveMsp.toFixed(2) } : {};

        const oldPrice = Number(item.price || 0);
        if (oldPrice !== livePrice) {
          priceChanged = true;
          return {
            ...item,
            ...lowest,
            price: livePrice,
            selling_price: livePrice,
            customPriceInput: Number(livePrice).toFixed(2),
            customTotalInput: undefined,
          };
        }
        return { ...item, ...lowest };
      }));
      
      const updatedItems = updatedItemsRaw.filter(Boolean);

      if (itemRemoved) {
        showAlertRef.current("Some items were removed from the inventory and have been removed from your cart.", "Notice");
      } else if (priceChanged) {
        showAlertRef.current("Some item prices changed while this cart was on hold. Prices have been updated.", "Price Update");
      }
      switchCartTab(tabId, updatedItems);
    } else {
      switchCartTab(tabId);
    }
  }, [cartSessions, heldCarts, switchCartTab]);

  // Audit: a cart with items that is thrown away (not billed) is recorded, with its value
  const logClearedCart = useCallback((label, items) => {
    const list = (items || []).filter(Boolean);
    if (list.length === 0) return;
    const qtyOf = (i) => Number(i.actual_quantity !== undefined && i.actual_quantity !== '' ? i.actual_quantity : i.quantity) || 0;
    const priceOf = (i) => Number(i.customPriceInput !== undefined && i.customPriceInput !== '' ? i.customPriceInput : (i.price || 0)) || 0;
    const value = list.reduce((s, i) => s + (i.is_screw ? priceOf(i) : priceOf(i) * qtyOf(i)), 0);
    const names = list.slice(0, 5).map(i => `${lineName(i)} ×${qtyOf(i)}`).join(', ') + (list.length > 5 ? ` +${list.length - 5} more` : '');
    logActivity({
      action: 'CART CLEARED',
      itemName: label,
      changes: `${label}: ${list.length} item${list.length === 1 ? '' : 's'} (₹${formatINR(value, 2)}) removed without billing — ${names}`,
    });
  }, []);

  const handleCancelHeldCart = useCallback((cartId) => {
    const targetId = cartId || activeCartTab;
    const targetCart = heldCarts.find(c => c.id === targetId);
    showConfirm(
      `Cancel "${targetCart?.name || 'this held cart'}"? All items will be discarded.`,
      () => {
        logClearedCart(`Held cart "${targetCart?.name || targetId}" cancelled`, targetCart?.items);
        cancelHeldCart(targetId);
      },
      'Cancel Held Cart',
      'Cancel Cart',
      'Keep Cart',
      true
    );
  }, [activeCartTab, heldCarts, cancelHeldCart, showConfirm, logClearedCart]);

  const handleDiscardPendingCart = useCallback(async (pcId) => {
    const discarded = pendingCarts.find(pc => pc.id === pcId);
    const currentShopId = shopSettings?.id || localStorage.getItem('shop_id');
    let delQuery = supabase.from('pending_carts').delete().eq('id', pcId);
    if (currentShopId) {
      delQuery = delQuery.eq('shop_id', currentShopId);
    }
    try {
      const { error } = (await delQuery) || {};
      if (error) throw error;
    } catch (e) {
      console.error('Worker cart could not be discarded:', e);
      showAlertRef.current('The staff cart was not discarded. Check the internet connection and try again.', "Couldn't discard cart");
      return;
    }
    logClearedCart(`Worker cart${discarded?.worker_name ? ` of ${discarded.worker_name}` : ''} discarded`, cartSessions[pcId] || discarded?.items);
    setCartSessions(prev => {
      const next = { ...prev };
      delete next[pcId];
      return next;
    });
    if (activeCartTab === pcId) {
      switchCartTab('local');
    }
    if (showToast) {
      showToast('Staff cart discarded');
    }
  }, [activeCartTab, shopSettings?.id, switchCartTab, showToast, pendingCarts, cartSessions, setCartSessions, logClearedCart]);

  // Re-created each render on purpose: the keyboard-shortcut listener re-attaches every render so it always sees the current cart
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const handleCancelSale = () => {
    if (activeCartTab.startsWith('held_')) {
      logClearedCart(`Held cart "${heldCarts.find(c => c.id === activeCartTab)?.name || activeCartTab}" cancelled`, cart);
      cancelHeldCart(activeCartTab);
    } else if (activeCartTab !== 'local') {
      handleDiscardPendingCart(activeCartTab);
    } else {
      logClearedCart(activeTab === 'checkout' ? 'Sale cancelled' : activeTab === 'receive' ? 'Stock receipt cleared' : 'Stock transfer cleared', cart);
      setCart([]);
    }
  };

  const handleSaveScrews = useCallback((priceNum, isFree = false) => {
    if (!priceNum || isNaN(priceNum) || priceNum <= 0) {
      showAlertRef.current("Please enter a valid price for the hardware.", "Invalid Hardware Price");
      return;
    }

    setCart(prev => {
      const existingIdx = prev.findIndex(i => i.is_screw);
      // Free screws: the entered amount is kept as screw_value (shown on cart/receipt), but the
      // line is billed at ₹0 so it is never added to the bill total.
      const billed = isFree ? 0 : priceNum;
      const screwItem = {
        id: existingIdx >= 0 ? prev[existingIdx].id : ('screw_' + Date.now()),
        barcode: 'SCREWS',
        name: isFree ? 'Screws (FREE)' : 'Screws',
        price: billed,
        customPriceInput: billed.toFixed(2),
        selling_price: billed.toFixed(2),
        purchase_cost: '0.00',
        cost_price: 0,
        msp: billed,
        msp_price: billed.toFixed(2),
        screw_value: priceNum,
        is_free: Boolean(isFree),
        quantity: 1,
        billableQuantity: 1,
        unit: 'SET',
        discountPct: 0,
        is_loose_item: false,
        is_cuttable: false,
        is_screw: true
      };

      if (existingIdx >= 0) {
        const next = [...prev];
        next[existingIdx] = screwItem;
        return next;
      }
      return [...prev, screwItem];
    });

    setScrewsModal({ isOpen: false, price: '', isFree: false });
    playScanSuccessSound();
  }, [setCart]);

  const handleOpenCheckoutModal = useCallback(() => {
    // Safety check: Ensure no item is below MSP before opening checkout
    let hasClamped = false;
    let clampedNames = [];
    const clampedCart = cart.map(i => {
      if (i.is_screw || i.barcode === 'SCREWS') return i;
      const qty = i.billableQuantity !== undefined && i.billableQuantity !== '' ? Number(i.billableQuantity) : (i.quantity === '' ? 0 : Number(i.quantity));
      const currentPrice = i.customPriceInput !== undefined && i.customPriceInput !== '' ? Number(i.customPriceInput) : Number(i.price || 0);
      const msp = Number(i.msp_price) || Number(i.msp) || Number(i.cost_price) || 0;
      if (msp > 0 && currentPrice < msp) {
        hasClamped = true;
        clampedNames.push(i.name);
        return {
          ...i,
          customPriceInput: msp,
          customTotalInput: (msp * qty).toFixed(2),
          discountPct: Number(i.price) > 0 ? Math.max(0, ((Number(i.price) - msp) / Number(i.price)) * 100) : 0
        };
      }
      return i;
    });

    if (hasClamped) {
      setCart(clampedCart);
      showAlert(`Cannot sell below MSP. ${clampedNames.join(', ')} adjusted to minimum selling price (MSP).`, "Price Below MSP");
      return;
    }

    const initialTotal = calculateTotal();

    setCheckoutModal(prev => ({
      ...prev,
      isOpen: true,
      cashGiven: '',
      negotiatedTotal: initialTotal > 0 ? String(Number(initialTotal.toFixed(2))) : '',
      customerName: '',
      customerPhone: '',
      includeScrews: false,
      screwsPrice: '',
      error: '',
      paymentMethod: 'CASH',
      splitUpi: '',
      splitCash: ''
    }));
  }, [cart, showAlert, setCart, calculateTotal]);

  // Re-created each render on purpose: the keyboard-shortcut listener re-attaches every render so it always sees the current cart
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const handleCompleteTransaction = async () => {
    if (isCheckingOut || checkoutInFlightRef.current) return;
    let finalCart = cart.filter(i => Number(i.quantity) > 0);
    if (finalCart.length === 0) return;

    // Showroom dispatch = stock leaving the store (not a sale): no MSP, negotiation or payment rules
    const isShowroomDispatch = activeTab === 'checkout' && checkoutModal.paymentMethod === 'SHOWROOM';

    if (activeTab === 'checkout' && !isShowroomDispatch) {
      const subMspItem = finalCart.find(i => {
        if (i.is_screw || i.barcode === 'SCREWS') return false;
        const price = i.customPriceInput !== undefined && i.customPriceInput !== '' ? Number(i.customPriceInput) : Number(i.price || 0);
        const msp = Number(i.msp_price) || Number(i.msp) || Number(i.cost_price) || 0;
        return msp > 0 && price < msp;
      });
      if (subMspItem) {
        const msp = Number(subMspItem.msp_price) || Number(subMspItem.msp) || Number(subMspItem.cost_price) || 0;
        const price = subMspItem.customPriceInput !== undefined && subMspItem.customPriceInput !== '' ? Number(subMspItem.customPriceInput) : Number(subMspItem.price || 0);
        const errMsg = `Cannot sell ${subMspItem.name} below MSP (Price: ₹${formatINR(price, 2)}, MSP: ₹${formatINR(msp, 2)}).`;
        setCheckoutModal(prev => ({ ...prev, error: errMsg }));
        showAlert(errMsg, "Price Below MSP");
        return;
      }

      if (checkoutModal.negotiatedTotal === '') {
        setCheckoutModal(prev => ({ ...prev, error: "Please enter the Final Negotiated Amount. If there is no discount, enter the exact cart total." }));
        return;
      }
      
      const activeTotal = Number(checkoutModal.negotiatedTotal);
      const activeTotalCents = Math.round(activeTotal * 100);

      if (activeTotal > maxFinalAmount(calculateTotal())) {
        setCheckoutModal(prev => ({ ...prev, error: `₹${formatINR(activeTotal, 2)} is more than the cart total of ₹${formatINR(calculateTotal(), 2)}. Check the amount. To charge more, raise the item's price in the cart.` }));
        return;
      }

      if (checkoutModal.paymentMethod === 'CASH') {
        if (checkoutModal.cashGiven !== '') {
          const cashGivenCents = Math.round(Number(checkoutModal.cashGiven) * 100);
          if (cashGivenCents < activeTotalCents) {
            setCheckoutModal(prev => ({ ...prev, error: "Cash given is less than the total due." }));
            return;
          }
        }
      } else if (checkoutModal.paymentMethod === 'SPLIT') {
        if (checkoutModal.splitCash === '' || checkoutModal.splitUpi === '') {
          setCheckoutModal(prev => ({ ...prev, error: "Please enter both Cash and UPI amounts." }));
          return;
        }
        const splitTotalCents = Math.round(Number(checkoutModal.splitCash) * 100) + Math.round(Number(checkoutModal.splitUpi) * 100);
        if (splitTotalCents < activeTotalCents) {
          setCheckoutModal(prev => ({ ...prev, error: "UPI and cash together must equal or exceed the total due." }));
          return;
        }
        if (Math.round(Number(checkoutModal.splitUpi) * 100) > activeTotalCents) {
          setCheckoutModal(prev => ({ ...prev, error: "UPI amount cannot be more than the total due." }));
          return;
        }
      }
      // SHOWROOM: No payment validation needed — customer will pay at the showroom
    }

    // --- APPLY CART-LEVEL NEGOTIATED TOTAL DISCOUNT (Proportional) ---
    if (activeTab === 'checkout' && !isShowroomDispatch && checkoutModal.negotiatedTotal !== '') {
      const targetTotal = Number(checkoutModal.negotiatedTotal);
      const currentCartTotal = calculateTotal();
      let totalDiscountToGive = currentCartTotal - targetTotal;

      if (totalDiscountToGive > 0) {
        const screwItem = finalCart.find(i => i.is_screw || i.barcode === 'SCREWS');
        const screwPrice = screwItem ? Number(screwItem.customPriceInput || screwItem.price || 0) : 0;
        const otherItems = finalCart.filter(item => !item.is_screw && item.barcode !== 'SCREWS');

        if (otherItems.length === 0) {
          const errMsg = `Hardware price (₹${formatINR(screwPrice, 2)}) is fixed and cannot be discounted. Discount is only applicable to other items.`;
          setCheckoutModal(prev => ({ ...prev, error: errMsg }));
          showAlert(errMsg, "Hardware Price Fixed");
          setIsCheckingOut(false);
          return;
        }

        if (targetTotal < screwPrice) {
          const errMsg = `Negotiated amount cannot be less than ₹${formatINR(screwPrice, 2)} (Hardware price is fixed at ₹${formatINR(screwPrice, 2)}).`;
          setCheckoutModal(prev => ({ ...prev, error: errMsg }));
          showAlert(errMsg, "Invalid Total");
          setIsCheckingOut(false);
          return;
        }

        // Prepare items with their discountable room — EXCLUDE SCREWS (screw amount stays constant)
        let discountableItems = otherItems
          .map(item => {
            const qty = item.billableQuantity !== undefined && item.billableQuantity !== '' ? Number(item.billableQuantity) : (item.quantity === '' ? 0 : Number(item.quantity));
            const price = item.customPriceInput !== undefined && item.customPriceInput !== '' ? Number(item.customPriceInput) : Number(item.price || 0);
            const msp = Number(item.msp_price) || Number(item.msp) || Number(item.cost_price) || 0;
            const currentLineTotal = qty * price;
            const minLineTotal = qty * msp;
            return {
              ref: item,
              calcQty: qty,
              currentPrice: price,
              minPrice: msp,
              maxDiscountableTotal: Math.max(0, currentLineTotal - minLineTotal),
              allocatedDiscount: 0
            };
          }).filter(i => i.maxDiscountableTotal > 0);

        const maxTotalDiscountable = discountableItems.reduce((sum, i) => sum + i.maxDiscountableTotal, 0);

        const otherItemsMspTotal = otherItems.reduce((sum, item) => {
          const qty = item.billableQuantity !== undefined && item.billableQuantity !== '' ? Number(item.billableQuantity) : (item.quantity === '' ? 0 : Number(item.quantity));
          const msp = Number(item.msp_price) || Number(item.msp) || Number(item.cost_price) || 0;
          return sum + (qty * msp);
        }, 0);
        const minAllowedTotal = Math.round((otherItemsMspTotal + screwPrice) * 100) / 100;

        if (targetTotal < minAllowedTotal || totalDiscountToGive > maxTotalDiscountable) {
          const errMsg = `Cannot sell for ₹${formatINR(targetTotal, 2)}. Absolute minimum allowed total is ₹${formatINR(minAllowedTotal, 2)}${screwPrice > 0 ? ` (including ₹${formatINR(screwPrice, 2)} for hardware)` : ''}. Products cannot be sold below MSP.`;
          setCheckoutModal(prev => ({ ...prev, error: errMsg }));
          showAlert(errMsg, "Minimum Price Error");
          setIsCheckingOut(false);
          return;
        }

      }
    }

    checkoutInFlightRef.current = true;
    const endCriticalWork = beginCriticalWork(); // holds back app auto-update reloads
    setIsCheckingOut(true);
    // Set when the check before the sale could not reach the database (Wi-Fi up, internet down).
    // Nothing has been sent at that point, so the sale is simply kept on this device.
    let serverUnreachable = false;
    try {
      if ((activeTab === 'checkout' || activeTab === 'transfer') && navigator.onLine) {
        // Untracked screws have no inventory batch or stock records; exclude from stock check
        const stockItems = finalCart.filter(item => !item.is_screw && item.barcode !== 'SCREWS');
        const barcodes = [...new Set(stockItems.map(item => item.barcode))];
        const stockField = activeTab === 'transfer' ? 'stock_warehouse' : 'stock_store';
        const currentShopId = shopSettings?.id || localStorage.getItem('shop_id');
        
        if (barcodes.length > 0) {
          const { data: liveBatches, error: stockError } = await withTimeout(readRows('inventory_batches', (q) => {
            let batchQuery = q
              .select('barcode, batch_id, stock_store, stock_warehouse, selling_price, msp')
              .in('barcode', barcodes)
              .eq('is_active', true);
            if (currentShopId) batchQuery = batchQuery.eq('shop_id', currentShopId);
            return batchQuery;
          }, { owner: userRole === 'owner' }), STOCK_CHECK_TIMEOUT_MS);

          if (stockError) {
            // The library reports a lost connection as "TypeError: Failed to fetch"
            if (!isNetworkishError(stockError) && stockError.code !== '503') {
              throw stockError;
            }
            serverUnreachable = true;
          } else if (liveBatches) {
            // Sum stock per barcode across all active batches
            const stockByBarcode = {};
            liveBatches.forEach(b => {
              const bStock = (activeTab === 'checkout' && isWarehouseDisabled)
                ? (Number(b.stock_store || 0) + Number(b.stock_warehouse || 0))
                : Number(b[stockField] || 0);
              stockByBarcode[b.barcode] = (stockByBarcode[b.barcode] || 0) + bStock;
            });

            for (const cartItem of stockItems) {
              const available = stockByBarcode[cartItem.barcode] ?? 0;
              const requiredQty = cartItem.is_cuttable
                ? (cartItem.actual_quantity !== undefined ? Number(cartItem.actual_quantity) : Number(cartItem.quantity))
                : Number(cartItem.quantity);
              if (available < requiredQty) {
                const loc = activeTab === 'transfer' ? 'warehouse' : 'shop';
                throw new Error(`Not enough stock for ${cartItem.name}! Only ${available} available in the ${loc}.`);
              }
            }

            // P0 FIX: Live price verification (checkout only)
            if (activeTab === 'checkout') {
              const priceByBatch = {};
              liveBatches.forEach(b => {
                priceByBatch[`${b.barcode}_${b.batch_id}`] = {
                  selling_price: Number(b.selling_price || 0),
                  msp: Number(b.msp || 0)
                };
              });

              let priceChanged = false;
              const priceUpdatedCart = finalCart.map(cartItem => {
                if (cartItem.is_screw || cartItem.barcode === 'SCREWS') return cartItem;
                const key = `${cartItem.barcode}_${cartItem.batch_id}`;
                const live = priceByBatch[key];
                if (live && Math.abs(live.selling_price - Number(cartItem.selling_price || 0)) > 0.01) {
                  priceChanged = true;
                  const wasCustomized = cartItem.customPriceInput != cartItem.selling_price;
                  return {
                    ...cartItem,
                    selling_price: live.selling_price.toFixed(2),
                    price: live.selling_price,
                    msp: live.msp,
                    msp_price: live.msp.toFixed(2),
                    customPriceInput: wasCustomized ? cartItem.customPriceInput : live.selling_price.toFixed(2)
                  };
                }
                return cartItem;
              });

              if (priceChanged) {
                setCart(priceUpdatedCart);
                setIsCheckingOut(false);
                throw new Error('Prices have been updated since items were scanned. The cart has been refreshed with current prices. Please review and try again.');
              }
            }
          }
        }
      }
      
      // Secondary pass to apply the calculated discounts cleanly
      if (activeTab === 'checkout' && !isShowroomDispatch && checkoutModal.negotiatedTotal !== '') {
        const targetTotal = Number(checkoutModal.negotiatedTotal);
        const currentCartTotal = calculateTotal();
        let totalDiscountToGive = currentCartTotal - targetTotal;

        if (totalDiscountToGive > 0) {
          const screwItem = finalCart.find(i => i.is_screw || i.barcode === 'SCREWS');
          const fixedScrewPrice = screwItem ? Number(screwItem.customPriceInput || screwItem.price || 0) : 0;

          let originalDiscountableItems = finalCart.map((item, index) => {
            if (item.is_screw || item.barcode === 'SCREWS') {
              return {
                __cartIndex: index,
                calcQty: 1,
                currentPrice: fixedScrewPrice,
                maxDiscountableTotal: 0,
                allocatedDiscount: 0
              };
            }
            const qty = item.billableQuantity !== undefined && item.billableQuantity !== '' ? Number(item.billableQuantity) : (item.quantity === '' ? 0 : Number(item.quantity));
            const price = item.customPriceInput !== undefined && item.customPriceInput !== '' ? Number(item.customPriceInput) : Number(item.price || 0);
            const msp = Number(item.msp_price) || Number(item.msp) || Number(item.cost_price) || 0;
            return {
              __cartIndex: index,
              calcQty: qty,
              currentPrice: price,
              maxDiscountableTotal: Math.max(0, (qty * price) - (qty * msp)),
              allocatedDiscount: 0
            };
          }).filter(i => i.maxDiscountableTotal > 0);
          
          let activeDiscountableItems = [...originalDiscountableItems];
          let loopSafety = 0;
          while (totalDiscountToGive > 0.005 && activeDiscountableItems.length > 0 && loopSafety < 100) {
            loopSafety++;
            const currentTotalDiscountable = activeDiscountableItems.reduce((sum, i) => sum + (i.maxDiscountableTotal - i.allocatedDiscount), 0);
            let iterationDiscountToGive = totalDiscountToGive;
            for (let i = 0; i < activeDiscountableItems.length; i++) {
              const item = activeDiscountableItems[i];
              const itemRemDiscountable = item.maxDiscountableTotal - item.allocatedDiscount;
              if (itemRemDiscountable <= 0) continue;
              const discountForThisItem = Math.min(itemRemDiscountable, iterationDiscountToGive * (itemRemDiscountable / currentTotalDiscountable));
              item.allocatedDiscount += discountForThisItem;
              totalDiscountToGive -= discountForThisItem;
            }
            activeDiscountableItems = activeDiscountableItems.filter(i => (i.maxDiscountableTotal - i.allocatedDiscount) > 0.005);
          }

          finalCart = finalCart.map((cartItem, index) => {
            if (cartItem.is_screw || cartItem.barcode === 'SCREWS') {
              // Screw price stays completely untouched — exactly as specified!
              return {
                ...cartItem,
                price: fixedScrewPrice,
                customPriceInput: fixedScrewPrice.toFixed(2),
                selling_price: fixedScrewPrice.toFixed(2),
                discountPct: 0
              };
            }
            const discItem = originalDiscountableItems.find(i => i.__cartIndex === index);
            if (discItem && discItem.allocatedDiscount > 0) {
              const newPriceRaw = discItem.currentPrice - (discItem.allocatedDiscount / discItem.calcQty);
              const newPrice = Math.round((newPriceRaw + Number.EPSILON) * 100) / 100;
              return {
                ...cartItem,
                customPriceInput: newPrice,
                discountPct: Number(cartItem.price) > 0 ? ((Number(cartItem.price) - newPrice) / Number(cartItem.price)) * 100 : 0
              };
            }
            return cartItem;
          });
        }
      }

      // Compute payment amounts for the payload
      const paymentMethod = activeTab === 'checkout' ? (checkoutModal.paymentMethod || 'CASH') : null;
      let cashAmount = 0;
      let upiAmount = 0;
      let totalForPayment = 0;
      if (activeTab === 'checkout') {
        totalForPayment = (!isShowroomDispatch && checkoutModal.negotiatedTotal !== '') ? Number(checkoutModal.negotiatedTotal) : calculateTotal();
        if (paymentMethod === 'CASH') {
          cashAmount = totalForPayment;
        } else if (paymentMethod === 'UPI') {
          upiAmount = totalForPayment;
        } else if (paymentMethod === 'SPLIT') {
          // Record what was actually kept: UPI as paid, cash = rest of the total (any extra
          // cash handed over was returned as change), so Cash + UPI always equals the bill total.
          upiAmount = Math.round(Number(checkoutModal.splitUpi || 0) * 100) / 100;
          cashAmount = Math.round((totalForPayment - upiAmount) * 100) / 100;
        }
      }

      const payload = {
        shop_id: shopSettings?.id || localStorage.getItem('shop_id'),
        p_action: activeTab === 'receive' ? 'RECEIVE' : activeTab === 'transfer' ? 'TRANSFER' : 'SALE',
        p_location: activeTab === 'receive' ? (isWarehouseDisabled ? 'Store' : 'Warehouse-Inbound') : activeTab === 'transfer' ? 'Warehouse-Transfer' : 'Store',
        p_cashier_name: cashierName || 'System',
        p_payment_method: paymentMethod,
        p_cash_amount: cashAmount,
        p_upi_amount: upiAmount,
        p_customer_name: checkoutModal.customerName || null,
        p_customer_phone: checkoutModal.customerPhone || null,
        screw_item: finalCart.find(i => i.is_screw || i.barcode === 'SCREWS') || null,
        p_items: buildTransactionItems(finalCart, activeTab),
        // Bill total the customer pays (checkout only) and a unique reference for this
        // checkout: the database uses it so a retried or re-synced sale is never saved twice.
        p_total_amount: activeTab === 'checkout' ? totalForPayment : null,
        client_ref: generateId(),
      };

      let successData = null;
      // true when the one-call database function saved everything (stock, bill, payment,
      // customer, screws, showroom status, receipt location) in a single transaction
      let usedAtomicSale = false;
      if (navigator.onLine && !serverUnreachable) {
        try {
          const atomic = await processSaleAtomic(saleArgsFromPayload(payload));
          let data;
          let error;
          if (!atomic.unavailable) {
            ({ data, error } = atomic);
            usedAtomicSale = !error;
          } else {
            // Database not updated yet: previous step-by-step path
            ({ data, error } = await supabase.rpc('process_pos_transaction_unsafe', {
              p_action: payload.p_action,
              p_location: payload.p_location,
              p_cashier_name: payload.p_cashier_name,
              p_items: payload.p_items
            }));
          }
          if (error) throw error;
          successData = data;
          if (successData?.bill_id && !usedAtomicSale) {
            const shopId = localStorage.getItem('shop_id');
            const updatePayload = {
              payment_method: payload.p_payment_method,
              cash_amount: payload.p_cash_amount,
              upi_amount: payload.p_upi_amount,
              total_amount: totalForPayment
            };
            if (shopId) {
              updatePayload.shop_id = shopId;
            }
            if (payload.p_customer_name || payload.p_customer_phone) {
              updatePayload.customer_name = payload.p_customer_name;
              updatePayload.customer_phone = payload.p_customer_phone;
            }
            // Mark showroom sales as pending — excluded from revenue until paid
            if (payload.p_payment_method === 'SHOWROOM') {
              updatePayload.status = 'showroom_pending';
            }
            // Stock receipts made with the warehouse disabled are processed with location 'Store'
            // (so stock lands in the store). Re-tag the bill so it never shows up as a sale.
            if (payload.p_action === 'RECEIVE' && payload.p_location === 'Store') {
              updatePayload.location = 'Warehouse-Inbound';
            }

            const screwItem = finalCart.find(i => i.is_screw || i.barcode === 'SCREWS');
            const screwRow = activeTab === 'checkout' ? buildScrewRow(successData.bill_id, shopId, screwItem) : null;

            // Retried automatically; if it still fails it is parked and retried by background sync.
            // The sale itself is already recorded, so this must never fail the checkout.
            const finalizeResult = await finalizeBillMetadata({ billId: successData.bill_id, updatePayload, screwRow });
            if (!finalizeResult.ok) {
              console.warn('Bill payment details queued for retry:', finalizeResult.error);
              setTimeout(() => showAlertRef.current(
                "The sale was saved, but its payment details (Cash/UPI, customer) could not be saved yet. They will be saved automatically when the connection is stable. Do NOT bill this customer again.",
                "Sale Saved"
              ), 100);
            }
          }
        } catch (error) {
          if (error.message === 'Failed to fetch' || error.code === '503') {
            await queueOfflineTransaction(payload);
            successData = { bill_id: offlineReceiptNo(payload.client_ref) };
            setTimeout(() => showAlertRef.current("Transaction queued offline. It will sync automatically when internet returns.", "Offline Mode"), 100);
          } else if (isNetworkishError(error) && atomicSaleKnownAvailable()) {
            // The database recognises this checkout's reference, so resending it can never
            // create a second bill: queue it and let the background sync finish it.
            await queueOfflineTransaction(payload);
            successData = { bill_id: offlineReceiptNo(payload.client_ref) };
            setTimeout(() => showAlertRef.current("The connection dropped while saving. The sale is kept on this device and will be completed automatically (it cannot be billed twice).", "Saved Offline"), 100);
          } else if (isNetworkishError(error)) {
            // The request may or may not have reached the server, so the sale may already be
            // recorded. Never auto-queue here (that could bill twice) — tell the cashier to check.
            throw new Error("The connection dropped while saving this sale, so it may or may not have been recorded. Open 'Sales & Returns' and check for this sale before completing it again, otherwise the customer could be billed twice.");
          } else {
            let msg = error.message;
            if (msg.includes('chk_current_length_nonnegative')) {
              msg = `One or more cut pieces in your cart do not have enough remaining length in the warehouse. Another checkout may have already cut them.`;
            } else if (msg.includes('chk_stock_store_nonnegative')) {
              msg = `Store stock limit exceeded. Another checkout may have already sold this item.`;
            } else if (msg.includes('chk_stock_warehouse_nonnegative')) {
              msg = `Warehouse stock limit exceeded. Another transaction may have already moved this item.`;
            }
            throw new Error(msg);
          }
        }
      } else {
        await queueOfflineTransaction(payload);
        successData = { bill_id: offlineReceiptNo(payload.client_ref) };
        setTimeout(() => showAlertRef.current("Transaction queued offline. It will sync automatically when internet returns.", "Offline Mode"), 100);
      }

      // Manually update local IDB for instant feedback
      for (const item of finalCart) {
        const localItem = await getInventoryItemByBarcode(item.barcode);
        if (localItem) {
          const effectiveStockQty = item.is_cuttable
            ? Number(item.actual_quantity !== undefined && item.actual_quantity !== '' ? item.actual_quantity : item.quantity)
            : Number(item.quantity);

          if (activeTab === 'receive') {
            if (isWarehouseDisabled) {
              localItem.stock_store = (Number(localItem.stock_store) || 0) + effectiveStockQty;
            } else {
              localItem.stock_warehouse = (Number(localItem.stock_warehouse) || 0) + effectiveStockQty;
            }
          } else if (activeTab === 'transfer') {
            localItem.stock_warehouse = Math.max(0, (Number(localItem.stock_warehouse) || 0) - effectiveStockQty);
            localItem.stock_store = (Number(localItem.stock_store) || 0) + effectiveStockQty;
          } else if (activeTab === 'checkout') {
            localItem.stock_store = Math.max(0, (Number(localItem.stock_store) || 0) - effectiveStockQty);
          }

          // Also update specific batch inside localItem.batches for instant tab feedback
          if (localItem.batches && Array.isArray(localItem.batches)) {
            const bIdx = localItem.batches.findIndex(b => (item.batch_id && b.batch_id === item.batch_id) || (item.batch_number !== undefined && b.batch_number === item.batch_number));
            if (bIdx !== -1) {
              if (activeTab === 'receive') {
                if (isWarehouseDisabled) {
                  localItem.batches[bIdx].stock_store = (Number(localItem.batches[bIdx].stock_store) || 0) + effectiveStockQty;
                } else {
                  localItem.batches[bIdx].stock_warehouse = (Number(localItem.batches[bIdx].stock_warehouse) || 0) + effectiveStockQty;
                }
              } else if (activeTab === 'transfer') {
                localItem.batches[bIdx].stock_warehouse = Math.max(0, (Number(localItem.batches[bIdx].stock_warehouse) || 0) - effectiveStockQty);
                localItem.batches[bIdx].stock_store = (Number(localItem.batches[bIdx].stock_store) || 0) + effectiveStockQty;
              } else if (activeTab === 'checkout') {
                localItem.batches[bIdx].stock_store = Math.max(0, (Number(localItem.batches[bIdx].stock_store) || 0) - effectiveStockQty);
              }
            }
          }

          await saveInventoryBatch([localItem]);
        }
      }

      // Safeguard: When warehouse is disabled, ensure server batch and cuttable instances are routed to Store
      // (the one-call database function already puts these receipts into store stock)
      if (activeTab === 'receive' && isWarehouseDisabled && navigator.onLine && !usedAtomicSale) {
        try {
          const shopId = shopSettings?.id || localStorage.getItem('shop_id');
          await routeReceivedStockToStore({
            shopId,
            entries: finalCart.map(item => ({
              barcode: item.barcode,
              batch_id: item.batch_id,
              batch_number: item.batch_number,
              qty: item.is_cuttable
                ? Number(item.actual_quantity !== undefined && item.actual_quantity !== '' ? item.actual_quantity : item.quantity)
                : Number(item.quantity)
            }))
          });
        } catch (e) {
          console.warn("Auto-route warehouse to store fallback:", e);
        }
      }
      queryClient.invalidateQueries({ queryKey: ['inventory'] });
      queryClient.invalidateQueries({ queryKey: ['inventory_item'] });
      queryClient.invalidateQueries({ queryKey: ['product_master'] });
      queryClient.invalidateQueries({ queryKey: ['bills'] });
      queryClient.invalidateQueries({ queryKey: ['dashboard-stats'] });
      queryClient.invalidateQueries({ queryKey: ['sales-trend'] });
      queryClient.invalidateQueries({ queryKey: ['unifiedAuditLogs'] });
      queryClient.invalidateQueries({ queryKey: ['owner-reports'] });
      queryClient.invalidateQueries({ queryKey: ['showroom-sales'] });
      queryClient.invalidateQueries({ queryKey: ['showroom-sales-total'] });

      if (navigator.onLine) {
        // Trigger background sync to ensure true consistency with server
        syncInventoryToLocal(userRole).then(() => {
          queryClient.invalidateQueries({ queryKey: ['inventory'] });
        });
      }

      // Broadcast real-time stock decrements/updates to peer counter terminals
      broadcastStockUpdate({
        type: activeTab,
        items: finalCart,
        shopId: shopSettings?.id || (typeof localStorage !== 'undefined' ? localStorage.getItem('shop_id') : null)
      });

      const rawFinalItemsList = finalCart.map(i => {
        const itemMrp = Number(i.selling_price !== undefined ? i.selling_price : (i.price || 0));
        const finalRate = i.customPriceInput !== undefined && i.customPriceInput !== '' ? Number(i.customPriceInput) : itemMrp;
        const bQty = i.billableQuantity !== undefined && i.billableQuantity !== '' ? Number(i.billableQuantity) : Number(i.quantity);
        return { 
          ...i, 
          quantity: bQty, 
          actual_quantity: Number(i.quantity), 
          finalRate, 
          mrp: itemMrp, 
          lineTotal: finalRate * bQty, 
          pieceCount: 1,
          grams: i.grams !== undefined ? i.grams : (isLooseByWeight(i) ? Math.round(Number(i.quantity) * 1000) : undefined)
        };
      });

      const groupedItemsMap = new Map();
      rawFinalItemsList.forEach(item => {
        const key = `${item.barcode}_${item.finalRate.toFixed(2)}_${item.quantity}_${item.unit}_${item.length || ''}_${item.width || ''}`;
        if (groupedItemsMap.has(key)) {
           const existing = groupedItemsMap.get(key);
           existing.quantity += item.quantity;
           existing.actual_quantity += item.actual_quantity;
           if (existing.grams !== undefined && item.grams !== undefined) existing.grams += item.grams;
           existing.lineTotal += item.lineTotal;
           existing.pieceCount += 1;
        } else {
           groupedItemsMap.set(key, { ...item });
        }
      });
      
      const finalItemsList = Array.from(groupedItemsMap.values()).map(item => {
         if (item.pieceCount > 1) {
            return { ...item, name: `${item.name} (${item.pieceCount} Pieces)` };
         }
         return item;
      });
      const linesTotal = Math.round(finalItemsList.reduce((sum, i) => sum + i.lineTotal, 0) * 100) / 100;
      // On checkout the customer pays the negotiated total. Per-item prices are rounded to paise,
      // so the lines can differ slightly; show that as "Round Off" so NET DUE (and the UPI QR)
      // always match the amount actually charged and recorded on the bill.
      const finalTotalAmount = activeTab === 'checkout' && totalForPayment > 0
        ? Math.round(totalForPayment * 100) / 100
        : linesTotal;
      const roundOff = Math.round((finalTotalAmount - linesTotal) * 100) / 100;

      setLastReceipt({
        // sequential bill number from the database when available, else the short id
        id: successData.bill_no ? String(successData.bill_no) : successData.bill_id.split('-')[0],
        items: finalItemsList,
        total: finalTotalAmount,
        roundOff: Math.abs(roundOff) >= 0.01 ? roundOff : 0,
        date: new Date(),
        type: activeTab,
        paymentMethod: paymentMethod,
        cashAmount: cashAmount,
        upiAmount: upiAmount,
        customerName: checkoutModal.customerName || null,
        customerPhone: checkoutModal.customerPhone || null,
        changeDue: paymentMethod === 'CASH' && checkoutModal.cashGiven !== ''
          ? Math.max(0, Math.round((Number(checkoutModal.cashGiven) - finalTotalAmount) * 100) / 100)
          : paymentMethod === 'SPLIT'
            ? Math.max(0, Math.round((Number(checkoutModal.splitCash || 0) - cashAmount) * 100) / 100)
            : 0,
      });

      if (activeCartTab.startsWith('held_')) {
        setHeldCarts(prev => prev.filter(c => c.id !== activeCartTab));
        setCartSessions(prev => {
          const next = { ...prev };
          delete next[activeCartTab];
          return next;
        });
        switchCartTab('local');
      } else if (activeCartTab !== 'local') {
        // Delete the remote cart
        const currentShopId = shopSettings?.id || localStorage.getItem('shop_id');
        let delQuery = supabase.from('pending_carts').delete().eq('id', activeCartTab);
        if (currentShopId) {
          delQuery = delQuery.eq('shop_id', currentShopId);
        }
        delQuery.then().catch(console.error);
        // Clear local session for this tab and switch to local
        setCartSessions(prev => {
          const next = { ...prev };
          delete next[activeCartTab];
          return next;
        });
        switchCartTab('local');
      } else {
        setCart([]);
        setCartSessions(prev => ({ ...prev, local: [] }));
      }
      
      // Explicitly clear persistent cart storage immediately to prevent stale restore
      try {
        const sId = shopSettings?.id || localStorage.getItem('shop_id');
        if (sId) {
          localStorage.removeItem(`pos_cart_${sId}_${activeTab}`);
        }
        localStorage.removeItem(`pos_cart_${activeTab}`);
      } catch (err) {
        console.warn("Could not clear localStorage cart:", err);
      }

      setScrewsModal({ isOpen: false, price: '', isFree: false });
      setCheckoutModal(prev => ({ 
        ...prev, 
        isOpen: false, 
        cashGiven: '', 
        negotiatedTotal: '', 
        customerName: '',
        customerPhone: '',
        error: '' 
      }));

      if (activeTab === 'checkout') {
        playPaymentSuccessSound();
        setPrintPreviewOpen(true);
      } else {
        showAlert("Stock updated.", "Success");
      }
    } catch (e) {
      showAlert(e.message, "Couldn't update stock");
      if (navigator.onLine) {
        // Force a sync to fix local IDB drift if transaction failed due to stock mismatch
        syncInventoryToLocal(userRole).then(() => {
          queryClient.invalidateQueries({ queryKey: ['inventory'] });
        });
      }
    } finally {
      checkoutInFlightRef.current = false;
      endCriticalWork();
      setIsCheckingOut(false);
    }
  };

  // A scanner types like a keyboard: put back what its digits changed in the focused box
  const undoScanTyping = () => {
    const before = beforeBurstRef.current;
    beforeBurstRef.current = null;
    if (!before?.box) return;
    if (before.box.isConnected && before.box.value !== before.value) {
      const proto = before.box.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      Object.getOwnPropertyDescriptor(proto, 'value').set.call(before.box, before.value);
      before.box.dispatchEvent(new Event('input', { bubbles: true }));
    }
    before.box.blur();
    setCart(before.cart);
    cartRef.current = before.cart;
    if (before.checkoutModal.isOpen) setCheckoutModal(before.checkoutModal);
    // A stock or price warning caused by the typed digits means nothing
    if (!before.alertOpen) closeAlert();
  };

  useEffect(() => {
    const handleGlobalKeyDown = (e) => {
      const isInput = e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA' || e.target.tagName === 'SELECT';

      // 1. HIGH-SPEED HARDWARE BARCODE SCANNER INTERCEPTOR
      // Hardware HID scanners act as high-speed keyboard wedges (10ms-35ms per keystroke).
      // This interceptor tracks burst timing and captures scans even when an input is focused,
      // preventing barcode numbers from polluting form inputs.
      // When the key was pressed, not when this runs: on a slow or busy PC the keys of a scan
      // are handled late and unevenly
      const now = e.timeStamp || Date.now();
      const lastBurstTime = lastScanKeyTime.current || 0;
      const interval = now - lastBurstTime;
      lastScanKeyTime.current = now;

      if (e.key === 'Enter') {
        const burst = scanBurstBuffer.current.trim();
        const timestamps = scanBurstTimestamps.current;

        if (burst.length >= 2 && timestamps.length >= 2) {
          const totalDuration = timestamps[timestamps.length - 1] - timestamps[0];
          const avgInterval = totalDuration / (timestamps.length - 1);

          // In a form box a person can type two digits and Enter quickly; only a longer
          // burst that ends with an immediate Enter is a scanner there
          const inFormBox = isInput && e.target.id !== 'manual-barcode';
          const isScan = avgInterval < 65 && (!inFormBox || (burst.length >= 3 && interval < 100));
          if (isScan) {
            e.preventDefault();
            e.stopPropagation();

            // Clear buffer & burst state
            scanBurstBuffer.current = '';
            scanBurstTimestamps.current = [];
            barcodeBuffer.current = '';

            // Clean up any focused input that received the burst keystrokes
            if (isInput && e.target) {
              if (e.target.id === 'manual-barcode') {
                setManualBarcode('');
                setSuggestions([]);
                setShowSuggestions(false);
              }
              e.target.blur();
            }
            undoScanTyping();

            // The bill is being paid (or a question is open): adding an item now would change
            // what was sold without changing what the customer pays
            if (checkoutModal.isOpen || checkoutInFlightRef.current) {
              playScanErrorSound();
              if (!checkoutInFlightRef.current) showToast('Not added. Close the payment window first, then scan the item.', 5000);
              return;
            }
            if (confirmConfig.isOpen || looseItemModal.isOpen || cuttableModal.isOpen || selectBatchModal.isOpen || screwsModal.isOpen) {
              playScanErrorSound();
              showToast('Not added. Finish or close the open window first, then scan again.', 5000);
              return;
            }

            // Scanning the next item starts the next sale
            if (printPreviewOpen) setPrintPreviewOpen(false);
            processScan(burst);
            return;
          }
        }
        scanBurstBuffer.current = '';
        scanBurstTimestamps.current = [];
      } else if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) {
        if (interval > 75) {
          scanBurstBuffer.current = e.key;
          scanBurstTimestamps.current = [now];
          // What the box and the cart held before this key, in case it starts a scan
          beforeBurstRef.current = {
            box: isInput && e.target.id !== 'manual-barcode' && e.target.tagName !== 'SELECT' ? e.target : null,
            value: e.target.value,
            cart: cartRef.current,
            checkoutModal,
            alertOpen: alertConfig.isOpen,
          };
        } else {
          scanBurstBuffer.current += e.key;
          scanBurstTimestamps.current.push(now);
        }
      }

      // If a hardware scanner burst is actively streaming (keystrokes <= 75ms apart),
      // stop propagation and return immediately to prevent scanner characters (e.g. '-')
      // from bleeding into shortcut handlers or corrupting the cart.
      const isBurstStreaming = (interval <= 75 && scanBurstTimestamps.current.length >= 2);
      if (isBurstStreaming) {
        e.stopPropagation();
        return;
      }

      // 2. If alertConfig or confirmConfig is open, let them handle Esc/Enter
      if (alertConfig.isOpen || confirmConfig.isOpen || printPreviewOpen) {
        return;
      }

      // 3. CHECKOUT MODAL KEYBOARD CONTROLS
      if (checkoutModal.isOpen) {
        if (e.key === 'Escape') {
          e.preventDefault();
          setCheckoutModal(prev => ({ ...prev, isOpen: false, customerName: '', customerPhone: '' }));
          return;
        }
        if (e.key === 'Enter') {
          e.preventDefault();
          handleCompleteTransaction();
          return;
        }

        if (!isInput) {
          if (e.key === '1' || e.key.toUpperCase() === 'C') {
            e.preventDefault();
            // If already in CASH mode, 'C' clears cash given
            if (checkoutModal.paymentMethod === 'CASH' && e.key.toUpperCase() === 'C') {
              setCheckoutModal(prev => ({ ...prev, cashGiven: '', error: '' }));
            } else {
              setCheckoutModal(prev => ({ ...prev, paymentMethod: 'CASH', error: '' }));
            }
            return;
          }
          if (e.key === '2' || e.key.toUpperCase() === 'U') {
            e.preventDefault();
            setCheckoutModal(prev => ({ ...prev, paymentMethod: 'UPI', error: '' }));
            return;
          }
          if (e.key === '3' || e.key.toUpperCase() === 'S') {
            e.preventDefault();
            setCheckoutModal(prev => ({ ...prev, paymentMethod: 'SPLIT', error: '' }));
            return;
          }
          if (e.key === '4' || e.key.toUpperCase() === 'H') {
            e.preventDefault();
            setCheckoutModal(prev => ({ ...prev, paymentMethod: 'SHOWROOM', error: '' }));
            return;
          }
        }
        return;
      }

      // If other modals are open, skip hotkeys
      if (looseItemModal.isOpen || cuttableModal.isOpen || selectBatchModal.isOpen || screwsModal.isOpen) {
        return;
      }

      // 3. FUNCTION KEYS (Work everywhere, even if an input is focused)
      if (e.key === 'F2') {
        e.preventDefault();
        const barcodeInput = document.getElementById('manual-barcode');
        if (barcodeInput) {
          barcodeInput.focus();
          barcodeInput.select();
        }
        return;
      }

      if (e.key === 'F4') {
        e.preventDefault();
        if (cart.length > 0) {
          if (activeTab === 'checkout') {
            handleOpenCheckoutModal();
          } else {
            handleCompleteTransaction();
          }
        }
        return;
      }

      if (e.key === 'F7') {
        e.preventDefault();
        if (cart.length > 0 && activeTab === 'checkout' && activeCartTab === 'local') {
          handleHoldCart();
        }
        return;
      }

      if (e.key === 'F8') {
        e.preventDefault();
        if (cart.length > 0) {
          showConfirm(
            ...clearQuestion(activeTab, handleCancelSale)
          );
        }
        return;
      }

      // Alt + Number tab switches
      if (e.altKey && !e.ctrlKey && !e.metaKey) {
        if (e.key === '1') {
          e.preventDefault();
          navigate('/terminal/checkout');
          return;
        }
        if (e.key === '2') {
          e.preventDefault();
          navigate('/terminal/receive');
          return;
        }
        if (e.key === '3' && !isWarehouseDisabled) {
          e.preventDefault();
          navigate('/terminal/transfer');
          return;
        }
      }

      // 4. HARDWARE BARCODE SCANNER LOGIC (Must capture scanner burst even when not in an input)
      const currentTime = Date.now();
      if (currentTime - lastKeyTime.current > SCAN_TIMEOUT_MS) {
        barcodeBuffer.current = '';
      }
      lastKeyTime.current = currentTime;

      if (!isInput) {
        if (e.key === 'Enter') {
          if (barcodeBuffer.current.length > 0) {
            e.preventDefault();
            processScan(barcodeBuffer.current);
            barcodeBuffer.current = '';
            scanBurstBuffer.current = '';
            scanBurstTimestamps.current = [];
            return;
          }
        }
      }

      // 5. TERMINAL & CART NAVIGATION KEYS (Only when NOT typing inside an input)
      if (isInput) return;

      // Focus barcode search on / (only when buffer is empty)
      if (e.key === '/' && barcodeBuffer.current.length === 0) {
        e.preventDefault();
        barcodeBuffer.current = '';
        const barcodeInput = document.getElementById('manual-barcode');
        if (barcodeInput) {
          barcodeInput.focus();
          barcodeInput.select();
        }
        return;
      }

      // Space to open Pay modal when cart has items (only when buffer is empty)
      if (e.key === ' ' && cart.length > 0 && activeTab === 'checkout' && barcodeBuffer.current.length === 0) {
        e.preventDefault();
        barcodeBuffer.current = '';
        handleOpenCheckoutModal();
        return;
      }

      // Arrow Down: Navigate cart items down
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        if (cart.length > 0) {
          setSelectedCartIndex(prev => {
            if (prev === null || prev >= cart.length - 1) return 0;
            return prev + 1;
          });
        }
        return;
      }

      // Arrow Up: Navigate cart items up
      if (e.key === 'ArrowUp') {
        e.preventDefault();
        if (cart.length > 0) {
          setSelectedCartIndex(prev => {
            if (prev === null || prev <= 0) return cart.length - 1;
            return prev - 1;
          });
        }
        return;
      }

      // Adjust Quantity on selected item (+ / =) (only when not buffering a barcode)
      if ((e.key === '+' || e.key === '=') && barcodeBuffer.current.length === 0 && selectedCartIndex !== null && cart[selectedCartIndex]) {
        e.preventDefault();
        barcodeBuffer.current = '';
        const item = cart[selectedCartIndex];
        const isLooseKg = isLooseByWeight(item);
        if (activeTab === 'checkout' && isLooseKg) {
          const currentGrams = item.grams !== undefined && item.grams !== '' ? Number(item.grams) : (item.quantity !== '' ? Math.round(Number(item.quantity) * 1000) : 0);
          const nextGrams = currentGrams + 50;
          updateQuantity(item.id, nextGrams / 1000, nextGrams);
        } else {
          const curQty = Number(item.quantity) || 0;
          updateQuantity(item.id, curQty + 1);
        }
        return;
      }

      // Adjust Quantity on selected item (-) (only when not buffering a barcode)
      if (e.key === '-' && barcodeBuffer.current.length === 0 && selectedCartIndex !== null && cart[selectedCartIndex]) {
        e.preventDefault();
        barcodeBuffer.current = '';
        const item = cart[selectedCartIndex];
        const isLooseKg = isLooseByWeight(item);
        if (activeTab === 'checkout' && isLooseKg) {
          const currentGrams = item.grams !== undefined && item.grams !== '' ? Number(item.grams) : (item.quantity !== '' ? Math.round(Number(item.quantity) * 1000) : 0);
          const nextGrams = Math.max(0, currentGrams - 50);
          if (nextGrams <= 0) {
            handleRemoveItem(item.id);
          } else {
            updateQuantity(item.id, nextGrams / 1000, nextGrams);
          }
        } else {
          const curQty = Number(item.quantity) || 0;
          if (curQty <= 1) {
            handleRemoveItem(item.id);
          } else {
            updateQuantity(item.id, curQty - 1);
          }
        }
        return;
      }

      // Delete / Backspace: Remove selected item from cart (only when barcode buffer is empty)
      if ((e.key === 'Delete' || e.key === 'Backspace') && barcodeBuffer.current.length === 0 && selectedCartIndex !== null && cart[selectedCartIndex]) {
        e.preventDefault();
        const item = cart[selectedCartIndex];
        handleRemoveItem(item.id);
        return;
      }

      // If Backspace while barcode buffer is active, delete last buffered char
      if (e.key === 'Backspace' && barcodeBuffer.current.length > 0) {
        e.preventDefault();
        barcodeBuffer.current = barcodeBuffer.current.slice(0, -1);
        return;
      }

      // General barcode buffer accumulation for all printable single-char keys
      if (!isInput && e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) {
        barcodeBuffer.current += e.key;
      }
    };

    window.addEventListener('keydown', handleGlobalKeyDown);
    return () => window.removeEventListener('keydown', handleGlobalKeyDown);
  }, [
    alertConfig.isOpen,
    confirmConfig.isOpen,
    checkoutModal.isOpen,
    checkoutModal.paymentMethod,
    checkoutModal.negotiatedTotal,
    calculateTotal,
    printPreviewOpen,
    looseItemModal.isOpen,
    cuttableModal.isOpen,
    cart,
    selectedCartIndex,
    activeTab,
    activeCartTab,
    isWarehouseDisabled,
    navigate,
    processScan,
    handleCompleteTransaction,
    handleHoldCart,
    handleCancelSale,
    updateQuantity,
    handleRemoveItem,
    showConfirm,
    handleOpenCheckoutModal
  ]);

  const cartTotal = calculateTotal();
  const cartUnits = calculateTotalUnits();
  
  const screwInCart = cart.find(i => i.is_screw || i.barcode === 'SCREWS');
  const screwPriceInCart = screwInCart ? Number(screwInCart.customPriceInput || screwInCart.price || 0) : 0;

  const minPossibleTotal = cart.reduce((tot, i) => {
    const qty = i.billableQuantity !== undefined && i.billableQuantity !== '' ? Number(i.billableQuantity) : (i.quantity === '' ? 0 : Number(i.quantity));
    const msp = (i.is_screw || i.barcode === 'SCREWS') ? Number(i.customPriceInput || i.price || 0) : (Number(i.msp_price) || Number(i.msp) || Number(i.cost_price) || 0);
    return tot + Math.round(msp * qty * 100);
  }, 0) / 100;

  const activeTotal = checkoutModal.negotiatedTotal !== '' ? Number(checkoutModal.negotiatedTotal) : cartTotal;

  return (
    <>
      {/* Decomposed Terminal Modals */}
      <CheckoutModal
        isOpen={checkoutModal.isOpen}
        onClose={() => setCheckoutModal(prev => ({ ...prev, isOpen: false, customerName: '', customerPhone: '' }))}
        checkoutModal={checkoutModal}
        setCheckoutModal={setCheckoutModal}
        activeTotal={activeTotal}
        cartTotal={cartTotal}
        minPossibleTotal={minPossibleTotal}
        screwPrice={screwPriceInCart}
        freeScrewValue={screwInCart?.is_free ? (Number(screwInCart.screw_value) || 0) : 0}
        userRole={userRole}
        cashierName={cashierName}
        isCheckingOut={isCheckingOut}
        onCompleteTransaction={handleCompleteTransaction}
        getQuickTenderOptions={getQuickTenderOptions}
      />

      <SelectBatchModal
        isOpen={selectBatchModal.isOpen}
        item={selectBatchModal.item}
        batches={selectBatchModal.batches}
        activeTab={activeTab}
        isWarehouseDisabled={isWarehouseDisabled}
        userRole={userRole}
        calculateMSP={calculateMSP}
        onSelectBatch={handleSelectBatchSubmit}
        onClose={() => setSelectBatchModal({ isOpen: false, item: null, batches: [] })}
      />

      <LooseItemModal
        isOpen={looseItemModal.isOpen}
        looseItemModal={looseItemModal}
        setLooseItemModal={setLooseItemModal}
        activeTab={activeTab}
        isWarehouseDisabled={isWarehouseDisabled}
        onSubmit={handleLooseItemSubmit}
        onClose={() => setLooseItemModal({ isOpen: false, item: null, qty: '' })}
      />

      <CuttableQuantityModal
        isOpen={cuttableModal.isOpen}
        modalData={cuttableModal.modalData}
        cart={cart}
        isWarehouseDisabled={isWarehouseDisabled}
        onSubmit={handleCuttableSubmit}
        onClose={() => setCuttableModal({ isOpen: false, modalData: null })}
      />

      <ScrewsModal
        isOpen={screwsModal.isOpen}
        onClose={() => setScrewsModal({ isOpen: false, price: '', isFree: false })}
        onSave={handleSaveScrews}
        initialPrice={screwsModal.price}
        initialFree={screwsModal.isFree}
        isUpdate={cart.some(i => i.is_screw || i.barcode === 'SCREWS')}
      />

        <div className="flex flex-col flex-1 h-full min-h-0 shadow-sm print:hidden relative overflow-hidden squat:overflow-y-auto md:rounded-lg md:border border-[var(--border-light)] bg-[var(--bg-secondary)] text-[var(--text-primary)]">
          
          {/* Offline Banner */}
          {!isOnline && (
            <div className="w-full bg-[var(--color-error-solid)] text-white text-xs font-semibold text-center py-1 flex items-center justify-center gap-2 relative z-10 shadow-sm">
              <WifiOff className="w-4 h-4" aria-hidden="true" />
              You're offline. Changes will sync when the internet is back.
            </div>
          )}

          {/* Header Block */}
          {activeTab === 'checkout' && (pendingCarts.length > 0 || heldCarts.length > 0) && (
          <div className="flex gap-1.5 p-2 bg-[var(--bg-tertiary)] border-b border-[var(--border-medium)] overflow-x-auto shrink-0 whitespace-nowrap scrollbar-hide items-center">
            <button 
              type="button"
              onClick={() => handleRestoreCart('local')}
              className="px-3 py-1.5 max-md:h-11 short:h-9! text-xs font-bold rounded-md transition-colors shrink-0"
              style={{
                backgroundColor: activeCartTab === 'local' ? 'var(--color-accent-solid)' : 'var(--bg-primary)',
                color: activeCartTab === 'local' ? 'var(--text-on-solid)' : 'var(--text-secondary)',
                border: `1px solid ${activeCartTab === 'local' ? 'var(--color-accent-solid)' : 'var(--border-medium)'}`
              }}
            >
              Current Bill
            </button>
            {heldCarts.map(hc => {
              const isActive = activeCartTab === hc.id;
              return (
                <div
                  key={hc.id}
                  className="inline-flex items-center rounded-md transition-colors text-xs font-semibold overflow-hidden shrink-0"
                  style={{
                    backgroundColor: isActive ? 'var(--color-accent-solid)' : 'var(--bg-primary)',
                    color: isActive ? 'var(--text-on-solid)' : 'var(--text-secondary)',
                    border: `1px solid ${isActive ? 'var(--color-accent-solid)' : 'var(--border-medium)'}`
                  }}
                >
                  <button 
                    type="button"
                    onClick={() => handleRestoreCart(hc.id)}
                    className="px-3 py-1.5 max-md:h-11 short:h-9! flex gap-2 items-center hover:opacity-90 focus:outline-none"
                    title={`Switch to ${hc.name}`}
                  >
                    <span>{hc.name}</span>
                    <span className={`${isActive ? 'bg-white/20' : 'bg-[var(--bg-hover)]'} px-1.5 rounded-full text-xs`}>{hc.items?.length || 0}</span>
                  </button>
                </div>
              );
            })}
            {pendingCarts.map(pc => {
              const isActive = activeCartTab === pc.id;
              return (
                <div
                  key={pc.id}
                  className="inline-flex items-center rounded-md transition-colors text-xs font-semibold overflow-hidden shrink-0"
                  style={{
                    backgroundColor: isActive ? 'var(--color-accent-solid)' : 'var(--bg-primary)',
                    color: isActive ? 'var(--text-on-solid)' : 'var(--text-secondary)',
                    border: `1px solid ${isActive ? 'var(--color-accent-solid)' : 'var(--border-medium)'}`
                  }}
                >
                  <button 
                    type="button"
                    onClick={() => handleRestoreCart(pc.id, pc.items)}
                    className="px-3 py-1.5 max-md:h-11 short:h-9! flex gap-2 items-center hover:opacity-90 focus:outline-none"
                    title={`Switch to ${pc.worker_name}'s Cart`}
                  >
                    <span>{pc.worker_name}'s Cart</span>
                    <span className={`${isActive ? 'bg-white/20' : 'bg-[var(--bg-hover)]'} px-1.5 rounded-full text-xs`}>{pc.items?.length || 0}</span>
                  </button>
                </div>
              );
            })}
          </div>
        )}

        <div className="p-3 short:p-2 md:p-4 shrink-0 flex flex-col short:flex-row short:items-center md:flex-row justify-between gap-3 md:gap-4 border-b border-b-[var(--border-medium)] bg-[var(--bg-tertiary)]">
          <div className="flex flex-col w-full min-w-0 md:w-auto flex-1">
            <h2 className="short:sr-only text-xl sm:text-2xl font-semibold leading-tight text-[var(--text-primary)]">
              {activeTab === 'receive' ? 'Receive Stock' : activeTab === 'transfer' ? 'Move to Store' : 'Checkout'}
            </h2>
            
            <div className="mt-2 short:mt-0 md:mt-3 flex flex-wrap short:flex-nowrap md:flex-nowrap items-center gap-2.5">
              <form onSubmit={(e) => { e.preventDefault(); processScan(manualBarcode); setManualBarcode(''); setShowSuggestions(false); }} className="relative w-full short:flex-1 min-w-0 md:flex-1 md:max-w-[26rem] flex items-center gap-2 md:block">
                <div className="flex items-center w-full h-11 md:h-10 rounded-md overflow-hidden transition-colors focus-within:border-[var(--color-accent)] focus-within:ring-1 focus-within:ring-[var(--color-accent)] border border-[var(--border-input)] bg-[var(--bg-input)]">
                  <Search className="w-4 h-4 ml-3 shrink-0 pointer-events-none text-[var(--text-tertiary)]" aria-hidden="true" />
                  <label htmlFor="manual-barcode" className="sr-only">Barcode</label>
                  <input id="manual-barcode" type="text" value={manualBarcode} onChange={(e) => setManualBarcode(e.target.value)} onFocus={() => { setIsInputFocused(true); manualBarcode.trim().length >= 2 && setShowSuggestions(true); }} onBlur={() => { setIsInputFocused(false); setTimeout(() => setShowSuggestions(false), 200); }} placeholder="Search barcode or name…" className="compact-field h-full w-full pl-2 pr-3 text-sm text-ellipsis placeholder:text-ellipsis focus:outline-none flex-1 min-w-0 bg-transparent border-none outline-none rounded-none focus:ring-0 focus:border-transparent focus:shadow-none" style={{ color: 'var(--text-input)', outline: 'none', border: 'none', boxShadow: 'none' }} autoComplete="off" />
                  <button type="submit" aria-label="Add barcode" className="tap-area relative h-full px-3 text-sm font-semibold focus:outline-none transition-colors border-none rounded-none bg-transparent hover:bg-[var(--bg-hover)] focus:ring-0 focus:outline-none shrink-0" style={{ color: 'var(--color-accent)', outline: 'none', border: 'none' }}>Add</button>
                </div>
                {(activeTab === 'checkout' || activeTab === 'receive' || activeTab === 'transfer') && (
                  <button
                    type="button"
                    onClick={() => setIsCheckoutCameraOpen(v => !v)}
                    aria-pressed={isCheckoutCameraOpen}
                    aria-label={isCheckoutCameraOpen ? 'Close camera scanner' : 'Scan barcode with camera'}
                    title={isCheckoutCameraOpen ? 'Close camera scanner' : 'Scan barcode with camera'}
                    className="md:hidden shrink-0 w-11 h-11 flex items-center justify-center rounded-md border transition-colors"
                    style={isCheckoutCameraOpen
                      ? { backgroundColor: 'var(--color-accent-solid)', borderColor: 'var(--color-accent-solid)', color: 'var(--text-on-solid)' }
                      : { backgroundColor: 'var(--bg-input)', borderColor: 'var(--border-input)', color: 'var(--color-accent)' }}
                  >
                    <ScanLine className="w-5 h-5" aria-hidden="true" />
                  </button>
                )}
                {showSuggestions && suggestions.length > 0 && (
                  <ul className="absolute top-[100%] left-0 w-full bg-[var(--bg-secondary)] border border-[var(--border-medium)] z-50 max-h-72 short:max-h-52 overflow-y-auto shadow-lg mt-1 rounded-md">
                    {suggestions.map((item) => (
                      <li
                        key={item.barcode}
                        className="px-3 py-2 cursor-pointer hover:bg-[var(--bg-hover)] text-sm flex justify-between border-b border-[var(--border-light)] last:border-0"
                        onMouseDown={(e) => {
                          e.preventDefault();
                          const typed = manualBarcode.trim();
                          let targetBarcode = item.barcode;
                          if (typed.startsWith(item.barcode + '-')) {
                            targetBarcode = typed;
                          }
                          setManualBarcode('');
                          setShowSuggestions(false);
                          processScan(targetBarcode);
                        }}
                      >
                        <SuggestionInfo item={item} activeTab={activeTab} isWarehouseDisabled={isWarehouseDisabled} />
                      </li>
                    ))}
                  </ul>
                )}
              </form>

              {/* Screws quick add beside search bar */}
              {activeTab === 'checkout' && (
                <div className="flex items-center shrink-0">
                  {cart.some(i => i.is_screw || i.barcode === 'SCREWS') ? (
                    <div 
                      className="flex items-center h-10 md:h-9 px-3 rounded-md border text-xs font-semibold uppercase tracking-wider gap-2 shadow-sm animate-fade-in bg-[var(--bg-input)] border-[var(--color-accent)] text-[var(--color-accent)]"
                    >
                      <button
                        type="button"
                        onClick={() => {
                          const existing = cart.find(i => i.is_screw || i.barcode === 'SCREWS');
                          setScrewsModal(screwsModalStateFor(existing));
                        }}
                        className="flex items-center gap-1.5 cursor-pointer hover:opacity-80 transition-opacity"
                        title="Click to edit hardware price"
                      >
                        <Check className="w-3.5 h-3.5" aria-hidden="true" />
                        <span>{(() => {
                          const sc = cart.find(i => i.is_screw || i.barcode === 'SCREWS');
                          if (sc?.is_free) return `Hardware: FREE (₹${formatINR(Number(sc.screw_value) || 0, 2)})`;
                          return `Hardware: ₹${formatINR(Number(sc?.customPriceInput !== undefined ? sc.customPriceInput : (sc?.price || 0)), 2)}`;
                        })()}</span>
                      </button>
                      <span className="opacity-30">|</span>
                      <button
                        type="button"
                        onClick={() => setCart(prev => prev.filter(i => !i.is_screw && i.barcode !== 'SCREWS'))}
                        className="tap-area relative w-4 h-4 flex items-center justify-center rounded-md text-[var(--text-secondary)] hover:text-[var(--color-error)] transition-colors cursor-pointer"
                        title="Remove hardware from bill"
                        aria-label="Remove hardware"
                      >
                        <X className="w-3.5 h-3.5" aria-hidden="true" />
                      </button>
                    </div>
                  ) : (
                    <button
                      type="button"
                      onClick={() => setScrewsModal({ isOpen: true, price: '', isFree: false })}
                      className={buttonClass({ variant: 'secondary', size: 'sm', className: 'max-md:h-10 bg-[var(--bg-input)]' })}
                    >
                      <Plus className="w-3.5 h-3.5" style={{ color: 'var(--color-accent)' }} aria-hidden="true" />
                      <span>Include Hardware</span>
                    </button>
                  )}
                </div>
              )}
            </div>
          </div>
          <div className="text-left md:text-right flex flex-row flex-wrap md:flex-col items-baseline md:items-stretch gap-x-3 md:gap-x-0 short:flex-col short:items-end justify-end pt-2 short:pt-0 md:pt-0 border-t short:border-t-0 border-[var(--border-light)] md:border-t-0 shrink-0">
            <span className="text-xs uppercase font-semibold tracking-wider block short:sr-only md:mb-1 text-[var(--text-secondary)]">{activeTab === 'checkout' ? 'Total Price' : 'Total Units'}</span>
            <span className="text-3xl short:text-2xl md:text-4xl xl:text-5xl font-bold tabular-nums leading-none text-[var(--color-accent)]" aria-live="polite">
              {activeTab === 'checkout' ? `₹${formatINR(cartTotal, 2)}` : cartUnits}
            </span>
            {activeTab === 'checkout' && cart.length > 0 && (
              <span className="text-xs md:mt-1.5 tabular-nums text-[var(--text-secondary)]">
                {cart.length} {cart.length === 1 ? 'item' : 'items'}
              </span>
            )}
          </div>
        </div>

        {/* Desktop View */}
        <div
          ref={cartScrollRef}
          className="hidden md:block flex-1 min-h-0 overflow-y-auto overflow-x-auto"
          style={{
            backgroundColor: 'var(--bg-secondary)',
            scrollBehavior: 'smooth',
            WebkitOverflowScrolling: 'touch'
          }}
        >
          <CartTable
            cart={cart}
            selectedCartIndex={selectedCartIndex}
            onSelectCartIndex={setSelectedCartIndex}
            activeTab={activeTab}
            onUpdateQuantity={updateQuantity}
            onEditCuttableItem={handleEditCuttableItem}
            onCustomPriceChange={handleCustomPriceChange}
            onCustomTotalChange={handleCustomTotalChange}
            onCustomPriceBlur={applyCustomPriceBlur}
            onCustomPriceChangeGroup={handleCustomPriceChangeGroup}
            onCustomTotalChangeGroup={handleCustomTotalChangeGroup}
            onCustomPriceBlurGroup={handleCustomPriceBlurGroup}
            onRemoveItem={handleRemoveItem}
            onCancelHeldCart={() => handleCancelHeldCart(activeCartTab)}
            onDiscardWorkerCart={() => showConfirm('Discard this staff cart?', () => handleDiscardPendingCart(activeCartTab), 'Discard Cart', 'Discard', 'Keep Cart', true)}
            onBackToLocal={() => switchCartTab('local')}
          />
        </div>

        {(activeTab === 'checkout' || activeTab === 'receive' || activeTab === 'transfer') && isCheckoutCameraOpen && (
          <Suspense fallback={<div className="md:hidden h-[250px] flex items-center justify-center text-sm text-[var(--text-tertiary)]">Starting camera…</div>}>
            <CheckoutCameraScanner
              onScan={async (code) => { await processScan(code); }}
              onClose={() => setIsCheckoutCameraOpen(false)}
              paused={isCheckoutCameraPaused}
            />
          </Suspense>
        )}

        {/* Mobile View for Checkout */}
        <div
          ref={mobileCartScrollRef}
          className="md:hidden flex-1 min-h-0 overflow-y-auto squat:flex-none squat:overflow-visible"
          style={{
            backgroundColor: 'var(--bg-secondary)',
            borderBottom: '1px solid var(--border-medium)',
            scrollBehavior: 'smooth',
            WebkitOverflowScrolling: 'touch'
          }}
        >
          <CartMobileView
            cart={cart}
            activeTab={activeTab}
            onUpdateQuantity={updateQuantity}
            onEditCuttableItem={handleEditCuttableItem}
            onCustomPriceChange={handleCustomPriceChange}
            onCustomTotalChange={handleCustomTotalChange}
            onCustomPriceBlur={applyCustomPriceBlur}
            onRemoveItem={handleRemoveItem}
            onCancelHeldCart={() => handleCancelHeldCart(activeCartTab)}
            onDiscardWorkerCart={() => showConfirm('Discard this staff cart?', () => handleDiscardPendingCart(activeCartTab), 'Discard Cart', 'Discard', 'Keep Cart', true)}
            onBackToLocal={() => switchCartTab('local')}
          />
        </div>

        {/* Always reachable. Only on phones, and only while something is being typed, does it make
            room for the keyboard and the suggestions. */}
        {cart.length > 0 && !(isPhone && isInputFocused && manualBarcode.trim() !== '') && (
          <div className="p-3 short:p-1.5 md:p-4 squat:sticky squat:bottom-0 squat:z-10 squat:border-t squat:border-[var(--border-medium)] flex flex-row flex-wrap justify-between items-stretch sm:items-center gap-2 md:gap-3 shrink-0 bg-[var(--bg-tertiary)]">
            <div className="flex flex-none gap-2 md:gap-3">
              {activeCartTab.startsWith('held_') ? (
                <button
                  type="button"
                  data-testid="bottom-cancel-held-cart"
                  onClick={() => handleCancelHeldCart(activeCartTab)}
                  className={buttonClass({ variant: 'danger-outline', size: 'lg', className: 'flex-1 short:h-10! sm:flex-none max-md:px-3' })}
                >
                  <Trash2 className="w-4 h-4" aria-hidden="true" />
                  <span>Cancel Held Cart</span>
                </button>
              ) : activeCartTab !== 'local' ? (
                <button
                  type="button"
                  onClick={() => showConfirm(
                    "Discard this staff cart?",
                    () => handleDiscardPendingCart(activeCartTab),
                    'Discard Cart',
                    'Discard',
                    'Keep Cart',
                    true
                  )}
                  className={buttonClass({ variant: 'danger-outline', size: 'lg', className: 'flex-1 short:h-10! sm:flex-none max-md:px-3' })}
                >
                  <span>Discard Cart</span>
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => showConfirm(...clearQuestion(activeTab, handleCancelSale))}
                  className={buttonClass({ variant: 'danger-outline', size: 'lg', className: 'flex-1 short:h-10! sm:flex-none max-md:px-3' })}
                  title="Shortcut: F8"
                >
                  <span className="max-[379px]:hidden">{activeTab === 'checkout' ? 'Cancel Sale' : 'Clear Items'}</span>
                  <span className="hidden max-[379px]:inline">{activeTab === 'checkout' ? 'Cancel' : 'Clear'}</span>
                </button>
              )}
              {activeTab === 'checkout' && activeCartTab === 'local' && (
                <button
                  onClick={handleHoldCart}
                  className={buttonClass({ variant: 'secondary', size: 'lg', className: 'flex-1 short:h-10! sm:flex-none max-md:px-3' })}
                  title="Shortcut: F7"
                >
                  <span className="max-[379px]:hidden">Hold Cart</span>
                  <span className="hidden max-[379px]:inline">Hold</span>
                </button>
              )}
            </div>
            <button
              onClick={() => activeTab === 'checkout' ? handleOpenCheckoutModal() : handleCompleteTransaction()}
              className={buttonClass({ variant: 'primary', size: 'lg', className: 'short:h-10! flex-1 min-w-[7rem] max-[379px]:min-w-0 sm:flex-none sm:w-auto sm:min-w-[200px] text-lg max-md:px-3' })}
              title={activeTab === 'checkout' ? 'Shortcut: F4 or Space' : 'Shortcut: F4'}
            >
              <span>{isCheckingOut ? 'Saving…' : 'Complete'}</span>
              <kbd aria-hidden="true" className="hidden md:inline px-1.5 py-0.5 text-2xs font-mono font-semibold rounded-md bg-[var(--kbd-bg)]">F4</kbd>
            </button>
          </div>
        )}
      </div>
      {/* Hidden Receipt Template for actual browser printing */}
      <ReceiptTemplate lastReceipt={lastReceipt} shopSettings={shopSettings} formatDateTime={formatDateTime} />

      {/* Custom Print Preview Modal */}
      <PrintPreviewModal
        isOpen={printPreviewOpen}
        onClose={() => setPrintPreviewOpen(false)}
        type="receipt"
        title="Receipt"
        lastReceipt={lastReceipt}
        shopSettings={shopSettings}
        summary={<SaleSummary receipt={lastReceipt} />}
        doneLabel="New Sale"
        stayAfterPrint={Number(lastReceipt?.changeDue || 0) > 0}
      >
        <ReceiptTemplate lastReceipt={lastReceipt} shopSettings={shopSettings} formatDateTime={formatDateTime} isPreview={true} />
      </PrintPreviewModal>
    </>
  );
}