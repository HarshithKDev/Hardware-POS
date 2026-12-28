import { createContext, useContext, useState, useCallback, useEffect, useRef } from 'react';
import { useApp } from '../AppContext';
import { CATCH_UP_EVENT } from '../services/liveRefresh';
import {
  mergeHeldCarts, pendingHeldCartChanges, heldCartFingerprint, readHeldSnapshot, writeHeldSnapshot, isHeldCartsUnavailable,
  fetchSharedHeldCarts, saveSharedHeldCart, deleteSharedHeldCart, subscribeToSharedHeldCarts,
} from '../services/heldCartsSync';

const CartContext = createContext(null);
const EMPTY_CART = [];

export function useCart() {
  const ctx = useContext(CartContext);
  if (!ctx) throw new Error('useCart must be used within a CartProvider');
  return ctx;
}

export function CartProvider({ children, activeTab }) {
  const { showToast, shopSettings, cashierName } = useApp();
  const shopId = shopSettings?.id || (typeof localStorage !== 'undefined' ? localStorage.getItem('shop_id') : '') || 'default';
  const [activeCartTab, setActiveCartTab] = useState('local');

  // Held carts first: the local cart is cleaned against them below
  const [heldCarts, setHeldCarts] = useState(() => {
    try {
      const scoped = localStorage.getItem(`pos_held_carts_${shopId}_${activeTab}`);
      if (scoped) return JSON.parse(scoped);
      const legacy = localStorage.getItem(`pos_held_carts_${activeTab}`);
      return legacy ? JSON.parse(legacy) : [];
    } catch {
      return [];
    }
  });

  // Lines that belong to a held cart are never also in the local cart. Older versions saved
  // whichever cart was on screen as "the local cart", so a held cart that was open when the
  // app closed (or the user switched account) came back twice: as itself and as the local cart.
  const withoutHeldLines = (items) => {
    if (!Array.isArray(items) || items.length === 0) return Array.isArray(items) ? items : [];
    const heldIds = new Set();
    (Array.isArray(heldCarts) ? heldCarts : []).forEach(hc => (hc?.items || []).forEach(i => { if (i?.id) heldIds.add(i.id); }));
    if (heldIds.size === 0) return items;
    const kept = items.filter(i => !heldIds.has(i?.id));
    return kept.length === items.length ? items : kept;
  };

  const [cartSessions, setCartSessions] = useState(() => {
    try {
      const scoped = localStorage.getItem(`pos_cart_sessions_${shopId}_${activeTab}`);
      const legacy = scoped ? null : localStorage.getItem(`pos_cart_sessions_${activeTab}`);
      const parsed = scoped ? JSON.parse(scoped) : (legacy ? JSON.parse(legacy) : { local: [] });
      // Held carts reload from the held-cart list (which may have been changed on another
      // screen meanwhile), so their old open copies are not restored
      const restored = {};
      Object.keys(parsed || {}).forEach(key => {
        if (key !== 'local' && !key.startsWith('held_') && Array.isArray(parsed[key])) restored[key] = parsed[key];
      });
      restored.local = withoutHeldLines(Array.isArray(parsed?.local) ? parsed.local : []);
      return restored;
    } catch {
      return { local: [] };
    }
  });
  
  const [cart, setCart] = useState(() => {
    try {
      const scoped = localStorage.getItem(`pos_cart_${shopId}_${activeTab}`);
      if (scoped) return withoutHeldLines(JSON.parse(scoped));
      const legacy = localStorage.getItem(`pos_cart_${activeTab}`);
      return legacy ? withoutHeldLines(JSON.parse(legacy)) : [];
    } catch {
      return [];
    }
  });

  // Save cart sessions to localStorage whenever they change
  useEffect(() => {
    const timer = setTimeout(() => {
      localStorage.setItem(`pos_cart_sessions_${shopId}_${activeTab}`, JSON.stringify(cartSessions));
    }, 300);
    return () => clearTimeout(timer);
  }, [cartSessions, activeTab, shopId]);

  // The saved "local cart" is always the local cart, even while a held or worker cart is open
  // on screen (saving the open cart here made a held cart show up twice after a reload)
  const localCartToSave = activeCartTab === 'local' ? cart : (cartSessions.local || EMPTY_CART);
  useEffect(() => {
    const timer = setTimeout(() => {
      localStorage.setItem(`pos_cart_${shopId}_${activeTab}`, JSON.stringify(localCartToSave));
    }, 300);
    return () => clearTimeout(timer);
  }, [localCartToSave, activeTab, shopId]);

  useEffect(() => {
    const timer = setTimeout(() => {
      localStorage.setItem(`pos_held_carts_${shopId}_${activeTab}`, JSON.stringify(heldCarts));
    }, 300);
    return () => clearTimeout(timer);
  }, [heldCarts, activeTab, shopId]);

  // Syncing cart changes to active session and held carts
  useEffect(() => {
    setCartSessions(prev => {
      if (prev[activeCartTab] === cart) return prev;
      return { ...prev, [activeCartTab]: cart };
    });
    if (activeCartTab && activeCartTab.startsWith('held_')) {
      setHeldCarts(prev => {
        const target = prev.find(c => c.id === activeCartTab);
        if (!target || target.items === cart) return prev;
        return prev.map(c => c.id === activeCartTab ? { ...c, items: cart } : c);
      });
    }
  }, [cart, activeCartTab]);


  // ---- Held carts shared with the shop's other billing screens (phone, laptop, counters) ----
  const shareHeldCarts = activeTab === 'checkout' && Boolean(shopId) && shopId !== 'default';
  const heldCartsRef = useRef(heldCarts);
  heldCartsRef.current = heldCarts;
  const heldSnapshotRef = useRef(null);
  if (heldSnapshotRef.current === null) heldSnapshotRef.current = shareHeldCarts ? readHeldSnapshot(shopId) : {};
  const heldSyncOffRef = useRef(false); // database not updated yet: keep held carts on this device
  const heldPushRef = useRef({ running: false, again: false });
  const heldRemoteRef = useRef({ removed: [], updated: [] });
  const [heldRemoteTick, setHeldRemoteTick] = useState(0);

  // Send this device's held-cart changes (new, edited, finished) to the shared copy
  const pushHeldCarts = useCallback(async () => {
    if (!shareHeldCarts || heldSyncOffRef.current) return;
    if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
    const state = heldPushRef.current;
    if (state.running) { state.again = true; return; }
    state.running = true;
    try {
      do {
        state.again = false;
        const { upserts, deletes } = pendingHeldCartChanges(heldCartsRef.current, heldSnapshotRef.current);
        for (const hc of upserts) {
          const sent = { ...hc, heldBy: hc.heldBy || cashierName || null };
          const { error } = await saveSharedHeldCart(sent, shopId);
          if (error) {
            if (isHeldCartsUnavailable(error)) { heldSyncOffRef.current = true; return; }
            throw error;
          }
          heldSnapshotRef.current = { ...heldSnapshotRef.current, [hc.id]: heldCartFingerprint(hc) };
        }
        for (const id of deletes) {
          const { error } = await deleteSharedHeldCart(id, shopId);
          if (error) {
            if (isHeldCartsUnavailable(error)) { heldSyncOffRef.current = true; return; }
            throw error;
          }
          const nextSnap = { ...heldSnapshotRef.current };
          delete nextSnap[id];
          heldSnapshotRef.current = nextSnap;
        }
        writeHeldSnapshot(shopId, heldSnapshotRef.current);
      } while (state.again);
    } catch (err) {
      // Offline or a passing error: the changes stay pending and are sent on the next try
      console.warn('Held carts not shared yet:', err?.message || err);
    } finally {
      state.running = false;
    }
  }, [shareHeldCarts, shopId, cashierName]);

  // Bring in held carts held, edited or finished on other devices
  const refreshHeldCarts = useCallback(async () => {
    if (!shareHeldCarts || heldSyncOffRef.current) return;
    if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
    try {
      const { data, error } = await fetchSharedHeldCarts(shopId);
      if (error) {
        if (isHeldCartsUnavailable(error)) heldSyncOffRef.current = true;
        return;
      }
      const result = mergeHeldCarts(heldCartsRef.current, data || [], heldSnapshotRef.current);
      heldSnapshotRef.current = result.snapshot;
      writeHeldSnapshot(shopId, result.snapshot);
      if (result.changed) {
        heldCartsRef.current = result.next;
        setHeldCarts(result.next);
        if (result.removedIds.length || result.updatedIds.length) {
          heldRemoteRef.current = { removed: result.removedIds, updated: result.updatedIds };
          setHeldRemoteTick(t => t + 1);
        }
      }
      pushHeldCarts();
    } catch (err) {
      console.warn('Could not load shared held carts:', err?.message || err);
    }
  }, [shareHeldCarts, shopId, pushHeldCarts]);

  // Local changes are sent shortly after they happen
  useEffect(() => {
    if (!shareHeldCarts) return undefined;
    const timer = setTimeout(() => { pushHeldCarts(); }, 500);
    return () => clearTimeout(timer);
  }, [heldCarts, shareHeldCarts, pushHeldCarts]);

  // Load on open, then live updates; also when the internet returns or the app comes back on
  // screen, and every 45 s as a fallback in case live updates are unavailable
  useEffect(() => {
    if (!shareHeldCarts) return undefined;
    let timer = null;
    const soon = () => { clearTimeout(timer); timer = setTimeout(() => { refreshHeldCarts(); }, 250); };
    refreshHeldCarts();
    let unsubscribe = () => {};
    try { unsubscribe = subscribeToSharedHeldCarts(shopId, soon); } catch { /* live updates unavailable */ }
    const onVisible = () => { if (document.visibilityState === 'visible') soon(); };
    window.addEventListener('online', soon);
    window.addEventListener(CATCH_UP_EVENT, soon);
    document.addEventListener('visibilitychange', onVisible);
    const poll = setInterval(() => { if (document.visibilityState !== 'hidden') refreshHeldCarts(); }, 45000);
    return () => {
      clearTimeout(timer);
      clearInterval(poll);
      unsubscribe();
      window.removeEventListener('online', soon);
      window.removeEventListener(CATCH_UP_EVENT, soon);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [shareHeldCarts, shopId, refreshHeldCarts]);

  // A held cart changed or finished on another device: refresh what this screen shows
  useEffect(() => {
    if (heldRemoteTick === 0) return;
    const { removed, updated } = heldRemoteRef.current;
    heldRemoteRef.current = { removed: [], updated: [] };
    const touched = [...removed, ...updated];
    if (touched.length) {
      setCartSessions(prev => {
        if (!touched.some(id => id in prev)) return prev;
        const next = { ...prev };
        touched.forEach(id => { delete next[id]; });
        return next;
      });
    }
    if (removed.includes(activeCartTab)) {
      setActiveCartTab('local');
      setCart(cartSessions.local || []);
      showToast?.('This held cart was billed or cancelled on another screen');
    } else if (updated.includes(activeCartTab)) {
      const hc = heldCartsRef.current.find(c => c.id === activeCartTab);
      if (hc) setCart(hc.items || []);
    }
  // Runs only when another device changed held carts (heldRemoteTick)
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [heldRemoteTick]);

  const switchCartTab = useCallback((tabId, overrideItems = null) => {
    setActiveCartTab(tabId);
    if (overrideItems !== null) {
      setCart(cartSessions[tabId] || overrideItems);
    } else if (tabId === 'local') {
      setCart(cartSessions['local'] || []);
    } else {
      const hc = heldCarts.find(c => c.id === tabId);
      setCart(cartSessions[tabId] || (hc ? hc.items : []));
    }
  }, [cartSessions, heldCarts]);

  const cancelHeldCart = useCallback((cartId) => {
    setHeldCarts(prev => prev.filter(c => c.id !== cartId));
    setCartSessions(prev => {
      const next = { ...prev };
      delete next[cartId];
      return next;
    });
    if (activeCartTab === cartId) {
      setActiveCartTab('local');
      setCart(cartSessions['local'] || []);
    }
    showToast('Held cart canceled');
  }, [activeCartTab, cartSessions, showToast]);

  const clearCart = useCallback(() => {
    setCart([]);
    if (activeCartTab === 'local') {
      setCartSessions(prev => ({ ...prev, local: [] }));
      try {
        if (shopId) {
          localStorage.removeItem(`pos_cart_${shopId}_${activeTab}`);
        }
        localStorage.removeItem(`pos_cart_${activeTab}`);
      } catch {}
    } else {
      setCartSessions(prev => ({ ...prev, [activeCartTab]: [] }));
    }
  }, [activeCartTab, shopId, activeTab]);

  const calculateBillableQuantity = useCallback((actualQty, method = 'exact') => {
    let qty = Number(actualQty) || 0;
    if (method === 'round_up') {
      qty = Math.round(qty);
    }
    // Handle floating point precision issues (e.g. 6.500000001)
    return Math.round(qty * 1000) / 1000;
  }, []);

  const updateQuantity = useCallback((id, newQty) => {
    // Basic validation to prevent negative values or NaN strings
    if (newQty !== '' && (isNaN(newQty) || Number(newQty) < 0)) return;
    
    setCart(prev => prev.map(item => {
      if (item.id === id) {
        const actualQty = newQty;
        const method = item.billing_method || 'exact';
        const billableQty = calculateBillableQuantity(actualQty, method);
        return { ...item, quantity: actualQty, billableQuantity: billableQty };
      }
      return item;
    }));
  }, [calculateBillableQuantity]);

  const updateDimensions = useCallback((id, field, value) => {
    setCart(prev => prev.map(item => {
      if (item.id === id) {
        return { ...item, [field]: value };
      }
      return item;
    }));
  }, []);

  const customPriceChange = useCallback((id, val) => {
    if (val !== '' && (isNaN(val) || Number(val) < 0)) return;
    setCart(prev => prev.map(i => i.id === id ? { ...i, customPriceInput: val } : i));
  }, []);

  const customPriceBlur = useCallback((id) => {
    setCart(prev => prev.map(i => {
      if (i.id === id && (i.customPriceInput === '' || i.customPriceInput === undefined)) {
        return { ...i, customPriceInput: i.price };
      }
      return i;
    }));
  }, []);

  const customPriceChangeGroup = useCallback((groupKey, val) => {
    if (val !== '' && (isNaN(val) || Number(val) < 0)) return;
    setCart(prev => prev.map(i => {
      const iKey = i.barcode + '_' + (i.batch_id || 'default');
      return (iKey === groupKey && i.is_cuttable) ? { ...i, customPriceInput: val } : i;
    }));
  }, []);

  const customPriceBlurGroup = useCallback((groupKey) => {
    setCart(prev => prev.map(i => {
      const iKey = i.barcode + '_' + (i.batch_id || 'default');
      if (iKey === groupKey && i.is_cuttable && (i.customPriceInput === '' || i.customPriceInput === undefined)) {
        return { ...i, customPriceInput: i.price };
      }
      return i;
    }));
  }, []);

  const removeItem = useCallback((id) => {
    setCart(prev => {
      const itemToRemove = prev.find(i => i.id === id);
      if (itemToRemove) {
        const listName = activeTab === 'checkout' ? 'the cart' : 'the list';
        showToast(`${itemToRemove.name} removed from ${listName}`);
      }
      return prev.filter(i => i.id !== id);
    });
  }, [activeTab, showToast]);

  const calculateTotal = useCallback(() => cart.reduce((tot, i) => {
    const qty = i.billableQuantity !== undefined && i.billableQuantity !== '' ? Number(i.billableQuantity) : (i.quantity === '' ? 0 : Number(i.quantity));
    const price = i.customPriceInput !== undefined && i.customPriceInput !== '' ? Number(i.customPriceInput) : Number(i.price || 0);
    return tot + Math.round(price * qty * 100);
  }, 0) / 100, [cart]);
  
  const calculateTotalUnits = useCallback(() => cart.reduce((tot, i) => tot + (i.quantity === '' ? 0 : Number(i.quantity)), 0), [cart]);

  const value = {
    cart, setCart,
    activeCartTab, setActiveCartTab, switchCartTab,
    cartSessions, setCartSessions,
    heldCarts, setHeldCarts,
    cancelHeldCart,
    clearCart,
    updateQuantity,
    updateDimensions,
    customPriceChange,
    customPriceBlur,
    customPriceChangeGroup,
    customPriceBlurGroup,
    removeItem,
    calculateTotal,
    calculateTotalUnits
  };

  return (
    <CartContext.Provider value={value}>
      {children}
    </CartContext.Provider>
  );
}
