import { useState, useEffect, useCallback, useRef, lazy, Suspense } from 'react';
import { supabase, openedFromPasswordLink } from './supabaseClient';
import { Modal } from './components/ui';
import { PageLoader } from './SharedUI';
import { MobileScannerModal, ProductInfoModal } from './AppModals';
import { AlertDialog, ConfirmDialog } from './Dialog';
import { Routes, Route, Navigate, useNavigate } from 'react-router-dom';
import { useApp } from './AppContext';
import { SIGN_OUT_REQUEST } from './services/signOutRequest';
import { startBackgroundSync, stopBackgroundSync } from './services/sync';
import { startLiveRefresh, stopLiveRefresh } from './services/liveRefresh';
import { logActivity } from './services/auditLog';
import { isRoleConsistentWithEmail } from './services/roleGuard';
import { setLoginNotice, clearLoginNotice } from './services/loginNotice';
import { useLiveShopSettings } from './hooks/useLiveShopSettings';
import { readStoredSession, isTemporaryAuthFailure } from './services/authSession';
import { escapeIlike } from './utils';
import { stripOwnerOnlyDataFromLocalInventory, getOfflineQueue } from './services/db';
import { WifiOff, Moon, Sun, LogOut, Wifi, RefreshCw, CloudUpload, TriangleAlert } from 'lucide-react';

import { useQuery, useQueryClient } from '@tanstack/react-query';

const WorkerBilling = lazy(() => import('./WorkerBilling'));
const OwnerDashboard = lazy(() => import('./OwnerDashboard'));
const FailedSyncs = lazy(() => import('./OwnerFailedSyncsModal'));
const ResetPassword = lazy(() => import('./ResetPassword'));
const EntryFlow = lazy(() => import('./EntryFlow'));

function App() {
  const {
    shopSettings, setShopSettings,
    userRole, setUserRole,
    cashierName, setCashierName,
    isDarkMode, toggleDarkMode,
    alertConfig, closeAlert,
    confirmConfig, handleConfirm, closeConfirm,
    showToast,
  } = useApp();

  const [isInitialLoad, setIsInitialLoad] = useState(() => {
    // If shop settings are cached, avoid initial loading spinner block for instant cold start.
    // Exception: a stored "owner" role is held until it is verified against the signed-in
    // account, so owner screens are never shown to a tampered staff session.
    const storedRole = sessionStorage.getItem('posUserRole') || localStorage.getItem('posUserRole');
    return !localStorage.getItem('cached_shop_settings') || storedRole === 'owner';
  });
  const [isSetupNeeded, setIsSetupNeeded] = useState(false);
  // Opened from the "reset password" email: ask for the new password before anything else
  const [isResettingPassword, setIsResettingPassword] = useState(openedFromPasswordLink);
  const [showLogoutConfirm, setShowLogoutConfirm] = useState(false);
  useEffect(() => {
    const ask = () => setShowLogoutConfirm(true);
    window.addEventListener(SIGN_OUT_REQUEST, ask);
    return () => window.removeEventListener(SIGN_OUT_REQUEST, ask);
  }, []);
  const [isMobileScannerOpen, setIsMobileScannerOpen] = useState(false);
  const [scannedProduct, setScannedProduct] = useState(null);
  const [isOnline, setIsOnline] = useState(navigator.onLine);
  const [isSyncing, setIsSyncing] = useState(false);
  const [syncCount, setSyncCount] = useState(0);
  const manifestBlobUrlRef = useRef(null);

  const queryClient = useQueryClient();
  const navigate = useNavigate();

  const savedShopId = localStorage.getItem('shop_id');

  // Periodically confirm the logged-in staff member still exists. Removing a worker in
  // Owner > Staff signs them out on their device within seconds.
  // Only a successful "no such worker" answer counts — network errors are ignored so
  // offline counters keep working.
  const { data: workerExists } = useQuery({
    queryKey: ['workerStillExists', savedShopId, cashierName],
    queryFn: async () => {
      let query = supabase.from('workers').select('id').ilike('name', escapeIlike(cashierName));
      if (savedShopId) {
        query = query.eq('shop_id', savedShopId);
      }
      const { data, error } = await query.limit(1);
      if (error) throw error;
      return Array.isArray(data) && data.length > 0;
    },
    enabled: !!cashierName && !!userRole && userRole !== 'owner',
    retry: false,
    // A removed person may no longer receive the shop's live changes, so this also asks regularly
    // (removing someone also ends their session in the database, and open devices are told live)
    refetchInterval: 60 * 1000,
    refetchIntervalInBackground: false,
  });

  useLiveShopSettings({ enabled: Boolean(userRole), shopSettings, setShopSettings, userRole, setCashierName });

  useEffect(() => {
    if (workerExists === false && userRole && userRole !== 'owner') {
      queryClient.clear();
      setUserRole(null);
      setCashierName('');
      sessionStorage.removeItem('posUserRole');
      localStorage.removeItem('posUserRole');
      expectedSignOutRef.current = true;
      supabase.auth.signOut({ scope: 'local' }).catch(() => {});
      navigate('/');
      setLoginNotice('Your staff account was removed by the owner.');
    }
  }, [workerExists, userRole, navigate, setUserRole, setCashierName, queryClient]);




  // Sales saved on this device and not yet sent (shown in the top bar)
  const [pendingCount, setPendingCount] = useState(0);
  // ...and the ones the server refused: somebody has to look at them
  const [failedSales, setFailedSales] = useState([]);
  const [showFailedSales, setShowFailedSales] = useState(false);
  const refreshQueueRef = useRef(() => {});
  useEffect(() => {
    if (!userRole) return undefined;
    let alive = true;
    const refresh = () => {
      getOfflineQueue()
        .then(q => {
          if (!alive) return;
          setPendingCount(q.filter(t => !t.status || t.status === 'pending' || t.status === 'submitting').length);
          const failed = q.filter(t => t.status === 'failed');
          setFailedSales(prev => (prev.length === 0 && failed.length === 0 ? prev : failed));
        })
        .catch(() => {});
    };
    refreshQueueRef.current = refresh;
    refresh();
    const timer = setInterval(refresh, 10000);
    window.addEventListener('queue_sync_end', refresh);
    window.addEventListener('online', refresh);
    return () => {
      alive = false;
      clearInterval(timer);
      window.removeEventListener('queue_sync_end', refresh);
      window.removeEventListener('online', refresh);
    };
  }, [userRole]);

  useEffect(() => {
    const handleOnline = () => {
      setIsOnline(true);
      showToast('Back online. Saved sales are being sent.', { tone: 'success', title: 'Online' });
    };
    const handleOffline = () => setIsOnline(false);
    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);

    // Keep base font-size normalized at standard 16px to prevent layout distortion on Windows screens
    document.documentElement.style.fontSize = '16px';

    const handleSyncStart = (e) => {
      setIsSyncing(true);
      if (e.detail?.count) setSyncCount(e.detail.count);
    };
    const handleSyncEnd = () => {
      setIsSyncing(false);
      setSyncCount(0);
    };
    window.addEventListener('queue_sync_start', handleSyncStart);
    window.addEventListener('queue_sync_end', handleSyncEnd);

    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
      window.removeEventListener('queue_sync_start', handleSyncStart);
      window.removeEventListener('queue_sync_end', handleSyncEnd);
    };
  }, [showToast]);

  // Sign-outs the app starts itself (Log out, removed staff, failed check) set this first, so the
  // listener below only reacts to the server ending the session on its own.
  const expectedSignOutRef = useRef(false);
  const userRoleRef = useRef(userRole);
  useEffect(() => { userRoleRef.current = userRole; }, [userRole]);
  useEffect(() => {
    // Data requests failed because the sign-in could not be refreshed (see supabaseClient.js)
    let refreshWasDelayed = false;
    const onAuthUnreachable = () => { refreshWasDelayed = true; };
    window.addEventListener('pos_auth_unreachable', onAuthUnreachable);

    const sub = supabase.auth?.onAuthStateChange?.((event) => {
      if (event === 'TOKEN_REFRESHED' && refreshWasDelayed) {
        // Connection is back: reload the screens that could not load meanwhile
        refreshWasDelayed = false;
        setTimeout(() => queryClient.invalidateQueries(), 0);
        return;
      }
      if (event !== 'SIGNED_OUT') return;
      if (expectedSignOutRef.current) { expectedSignOutRef.current = false; return; }
      if (!userRoleRef.current) return;
      // The server no longer accepts this login (it expired or was revoked). Go to the login
      // page right away instead of leaving a screen full of zeros.
      setTimeout(() => {
        stopBackgroundSync();
        queryClient.clear();
        setUserRole(null);
        setCashierName('');
        sessionStorage.removeItem('posUserRole');
        localStorage.removeItem('posUserRole');
        navigate('/');
        setLoginNotice('Your sign-in has expired. Please sign in again.');
      }, 0);
    });
    return () => {
      window.removeEventListener('pos_auth_unreachable', onAuthUnreachable);
      sub?.data?.subscription?.unsubscribe();
    };
  }, [queryClient, navigate, setUserRole, setCashierName]);

  useEffect(() => {
    if (userRole) {
      startBackgroundSync(userRole);
      // Refresh sales / dashboard / showroom / expenses screens when another device changes them
      startLiveRefresh(queryClient, localStorage.getItem('shop_id'));
    }
    return () => {
      stopBackgroundSync();
      stopLiveRefresh();
    };
  }, [userRole, queryClient]);

  useEffect(() => {
    const faviconLink = document.getElementById('app-favicon') || document.querySelector('link[rel="icon"]');
    const appleLink = document.getElementById('app-apple-touch-icon') || document.querySelector('link[rel="apple-touch-icon"]');
    const manifestLink = document.getElementById('app-manifest') || document.querySelector('link[rel="manifest"]');

    if (!shopSettings?.shop_name) {
      document.title = 'Hardware POS System';
      if (faviconLink) faviconLink.href = '/favicon.ico';
      return;
    }

    document.title = shopSettings.shop_name;

    const updateManifest = (icon192Url, icon512Url) => {
      try {
        const dynamicManifest = {
          name: shopSettings.shop_name || 'Hardware POS System',
          short_name: (shopSettings.shop_name || 'Hardware POS').slice(0, 16),
          description: 'Point of Sale & Inventory Management System',
          // Full addresses: this manifest is served from a blob: link, against which a plain '/'
          // is invalid, so the browser ignored it and the home-screen app opened on whichever
          // page it was installed from.
          id: `${window.location.origin}/`,
          start_url: `${window.location.origin}/`,
          scope: `${window.location.origin}/`,
          display: 'standalone',
          theme_color: '#121212',
          background_color: '#121212',
          icons: [
            {
              src: icon192Url,
              sizes: '192x192',
              type: 'image/png',
              purpose: 'any'
            },
            {
              src: icon512Url,
              sizes: '512x512',
              type: 'image/png',
              purpose: 'any'
            },
            {
              src: icon512Url,
              sizes: '512x512',
              type: 'image/png',
              purpose: 'maskable'
            }
          ]
        };

        const blob = new Blob([JSON.stringify(dynamicManifest, null, 2)], { type: 'application/manifest+json' });
        const blobUrl = URL.createObjectURL(blob);

        if (manifestBlobUrlRef.current) {
          URL.revokeObjectURL(manifestBlobUrlRef.current);
        }
        manifestBlobUrlRef.current = blobUrl;

        if (manifestLink) {
          manifestLink.href = blobUrl;
        }
      } catch (err) {
        console.error('Failed to inject dynamic manifest:', err);
      }
    };

    const setIcons = (faviconUrl, appleTouchUrl, icon192Url, icon512Url) => {
      if (faviconLink) faviconLink.href = faviconUrl;
      if (appleLink) appleLink.href = appleTouchUrl;
      updateManifest(icon192Url, icon512Url);
    };

    const renderContainedIcon = (img, size, paddingRatio = 0.15, isCircularFavicon = false) => {
      const canvas = document.createElement('canvas');
      canvas.width = size;
      canvas.height = size;
      const ctx = canvas.getContext('2d');

      if (isCircularFavicon) {
        // Full circular clip for desktop browser tab favicon
        ctx.beginPath();
        ctx.arc(size / 2, size / 2, size / 2, 0, Math.PI * 2);
        ctx.closePath();
        ctx.clip();
        // Transparent outside and behind the circle - no black background border
      } else {
        // Dark background matching #121212 theme for mobile home screen icons
        ctx.fillStyle = '#121212';
        ctx.fillRect(0, 0, size, size);
      }

      if (img) {
        const nw = img.naturalWidth || img.width || 1;
        const nh = img.naturalHeight || img.height || 1;
        const aspect = nw / nh;

        let drawW, drawH;
        if (isCircularFavicon) {
          // Circular desktop favicon: fill the circle edge-to-edge so there are NO black borders
          if (aspect > 1) {
            drawH = size;
            drawW = size * aspect;
          } else {
            drawW = size;
            drawH = size / aspect;
          }
        } else {
          // Mobile PWA / touch icons: safe-zone containment
          const maxDim = size * (1 - paddingRatio * 2);
          if (aspect > 1) {
            drawH = maxDim / aspect;
            drawW = maxDim;
          } else {
            drawW = maxDim * aspect;
            drawH = maxDim;
          }
        }

        const offsetX = (size - drawW) / 2;
        const offsetY = (size - drawH) / 2;

        ctx.drawImage(img, offsetX, offsetY, drawW, drawH);
      }

      return canvas.toDataURL('image/png');
    };

    if (shopSettings.logo_url) {
      const img = new Image();
      img.crossOrigin = 'anonymous';
      img.onload = () => {
        try {
          // 1. Favicon (64x64): edge-to-edge circular logo, 0 padding, no black border
          const favDataUrl = renderContainedIcon(img, 64, 0, true);

          // 2. Apple Touch Icon & PWA 192x192 with safe-zone containment
          const icon192DataUrl = renderContainedIcon(img, 192, 0.15, false);

          // 3. PWA 512x512 high-res maskable icon
          const icon512DataUrl = renderContainedIcon(img, 512, 0.15, false);

          setIcons(favDataUrl, icon192DataUrl, icon192DataUrl, icon512DataUrl);
        } catch (canvasErr) {
          console.warn('Canvas export tainted by CORS, using direct logo URL for icons:', canvasErr);
          setIcons(shopSettings.logo_url, shopSettings.logo_url, shopSettings.logo_url, shopSettings.logo_url);
        }
      };
      img.onerror = () => {
        setIcons(shopSettings.logo_url, shopSettings.logo_url, shopSettings.logo_url, shopSettings.logo_url);
      };
      img.src = shopSettings.logo_url;
    } else {
      // Dynamic avatar when no custom logo is uploaded
      const initial = (shopSettings.shop_name || 'H').trim().charAt(0).toUpperCase();

      const renderInitialIcon = (size, paddingRatio = 0.15, isCircularFavicon = false) => {
        const canvas = document.createElement('canvas');
        canvas.width = size;
        canvas.height = size;
        const ctx = canvas.getContext('2d');

        if (isCircularFavicon) {
          ctx.beginPath();
          ctx.arc(size / 2, size / 2, size / 2, 0, Math.PI * 2);
          ctx.closePath();
          ctx.clip();
          ctx.fillStyle = '#2563eb';
          ctx.fillRect(0, 0, size, size);
        } else {
          ctx.fillStyle = '#121212';
          ctx.fillRect(0, 0, size, size);

          const badgeSize = size * (1 - paddingRatio * 2);
          ctx.fillStyle = '#2563eb';
          ctx.beginPath();
          ctx.arc(size / 2, size / 2, badgeSize / 2, 0, Math.PI * 2);
          ctx.fill();
        }

        const badgeSize = isCircularFavicon ? size : size * (1 - paddingRatio * 2);
        ctx.fillStyle = '#ffffff';
        ctx.font = `bold ${Math.round(badgeSize * 0.55)}px system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(initial, size / 2, size / 2 + Math.round(badgeSize * 0.04));

        return canvas.toDataURL('image/png');
      };

      const favDataUrl = renderInitialIcon(64, 0, true);
      const icon192DataUrl = renderInitialIcon(192, 0.15, false);
      const icon512DataUrl = renderInitialIcon(512, 0.15, false);

      setIcons(favDataUrl, icon192DataUrl, icon192DataUrl, icon512DataUrl);
    }

    return () => {
      if (manifestBlobUrlRef.current) {
        URL.revokeObjectURL(manifestBlobUrlRef.current);
      }
    };
  }, [shopSettings?.shop_name, shopSettings?.logo_url]);

  const fetchInitialData = useCallback(async () => {
    try {
      // 1. Instantly rehydrate remembered shop settings from localStorage
      let cachedShop = null;
      try {
        const raw = localStorage.getItem('cached_shop_settings');
        if (raw) cachedShop = JSON.parse(raw);
      } catch (e) {
        console.warn('Failed to parse cached shop settings:', e);
      }

      const savedShopId = localStorage.getItem('shop_id') || cachedShop?.id;

      if (cachedShop) {
        setShopSettings(cachedShop);
        if (cachedShop.id && !localStorage.getItem('shop_id')) {
          localStorage.setItem('shop_id', cachedShop.id);
        }
      }

      // If we have either a saved shop ID or cached shop settings, the shop is remembered!
      const shopIsRegistered = Boolean(savedShopId || cachedShop);
      setIsSetupNeeded(!shopIsRegistered);

      // 2. Check active Supabase authentication session
      // If the token needs refreshing and the server can't be reached, the library keeps retrying
      // for about 30 seconds. Don't keep the counter waiting that long when a saved login exists.
      const hasStoredLogin = Boolean(readStoredSession(supabase.auth.storageKey));
      const sessionResult = await Promise.race([
        supabase.auth.getSession(),
        ...(hasStoredLogin
          ? [new Promise(resolve => setTimeout(() => resolve({ data: { session: null }, error: new Error('Sign-in check timed out') }), 6000))]
          : []),
      ]);
      const { data: { session: liveSession }, error: sessionError } = sessionResult;
      let session = liveSession;
      // The sign-in token expires after an hour. If refreshing it failed only because the server
      // could not be reached (phone just woke up, weak signal, offline), the saved login is still
      // valid: keep the user signed in instead of sending them back to the login page.
      let sessionUnreachable = false;
      if (!session && isTemporaryAuthFailure(sessionError)) {
        const stored = readStoredSession(supabase.auth.storageKey);
        if (stored) {
          session = stored;
          sessionUnreachable = true;
        }
      }
      let currentShop = cachedShop;

      if (session) {
        // If authenticated and we have a shopId, refresh shop settings from database in background
        let settingsRow = null;
        let settingsUnreachable = sessionUnreachable;
        if (savedShopId && !sessionUnreachable) {
          try {
            let settingsQuery = supabase
              .from('shop_settings')
              .select('*')
              .eq('id', savedShopId);
            // Don't hang start-up on a dead connection: give up after 8s and use the cached copy
            if (typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function') {
              settingsQuery = settingsQuery.abortSignal(AbortSignal.timeout(8000));
            }
            const { data: settingsData, error: settingsError } = await settingsQuery.maybeSingle();

            if (settingsError) {
              // Could not check with the server (network, timeout, server error): use the cached
              // copy. Only a successful answer that disagrees with the login signs the user out.
              settingsUnreachable = true;
              console.warn('Could not refresh shop settings from server:', settingsError);
            }
            if (settingsData) {
              settingsRow = settingsData;
              currentShop = settingsData;
              setShopSettings(settingsData);
              try {
                localStorage.setItem('cached_shop_settings', JSON.stringify(settingsData));
                localStorage.setItem('shop_id', settingsData.id);
              } catch (e) {}
            }
          } catch (settingsErr) {
            settingsUnreachable = true;
            console.warn('Could not refresh shop settings from server:', settingsErr);
          }
        }

        // Restore active user role if rememberMe or session exists
        const savedRole = sessionStorage.getItem('posUserRole') || localStorage.getItem('posUserRole');
        if (savedRole) {
          // The stored role is editable in the browser, so verify it against the account that
          // actually logged in. For "owner" we trust the admin email from the server; only when
          // the server is unreachable (offline) do we fall back to the cached copy.
          const adminEmail = settingsRow?.admin_email
            || (settingsUnreachable || !savedShopId ? cachedShop?.admin_email : null);
          const roleIsGenuine = isRoleConsistentWithEmail(savedRole, session.user?.email, {
            adminEmail,
            shopId: savedShopId,
          });

          if (roleIsGenuine) {
            setUserRole(savedRole);
            const displayName = savedRole === 'owner'
              ? (currentShop?.owner_name || 'Administrator')
              : savedRole;
            setCashierName(displayName);
          } else {
            console.warn('[Auth] Stored role does not match the signed-in account. Signing out.');
            sessionStorage.removeItem('posUserRole');
            localStorage.removeItem('posUserRole');
            setUserRole(null);
            setCashierName('');
            queryClient.clear();
            expectedSignOutRef.current = true;
            try { await supabase.auth.signOut({ scope: 'local' }); } catch (e) {}
            setLoginNotice('Your sign-in could not be verified. Please sign in again.');
          }
        }
      } else {
        // Ephemeral session expired or not authenticated
        sessionStorage.removeItem('posUserRole');
        localStorage.removeItem('posUserRole');
      }
    } catch (error) {
      console.error('System Load Error:', error.message);
    } finally {
      setIsInitialLoad(false);
    }
  }, [setShopSettings, setUserRole, setCashierName, queryClient]);

  useEffect(() => { fetchInitialData(); }, [fetchInitialData]);

  const closeMobileScanner = useCallback(() => setIsMobileScannerOpen(false), []);

  const handleLoginSuccess = (role, rememberMe = false) => {
    clearLoginNotice();
    if (alertConfig?.isOpen) closeAlert();
    setUserRole(role);
    if (rememberMe) {
      localStorage.setItem('posUserRole', role);
      sessionStorage.removeItem('posUserRole');
    } else {
      sessionStorage.setItem('posUserRole', role);
      localStorage.removeItem('posUserRole');
    }
    const displayName = role === 'owner'
      ? (shopSettings?.owner_name || 'Administrator')
      : role;
    setCashierName(displayName);
    logActivity({
      action: 'LOGIN',
      itemName: role === 'owner' ? 'Owner sign-in' : 'Staff sign-in',
      changes: `${role === 'owner' ? displayName + ' (owner)' : role} signed in${rememberMe ? ' · stay signed in' : ''}`,
      performedBy: role === 'owner' ? displayName : role,
    });
    if (role === 'owner') navigate('/owner/dashboard');
    else navigate('/terminal/dashboard');
  };

  const confirmLogout = async () => {
    // Record the sign-out while still signed in (waits at most ~1.5 s)
    await logActivity({ action: 'LOGOUT', itemName: 'Sign-out', changes: `${cashierName || 'User'} signed out`, timeoutMs: 1500 });
    // Stop background sync first so it can't re-download cost data while we strip it
    stopBackgroundSync();
    if (userRole === 'owner') {
      try {
        await stripOwnerOnlyDataFromLocalInventory();
      } catch (e) {
        console.warn('Could not clear owner-only data from this device:', e);
      }
    }
    expectedSignOutRef.current = true;
    // This device only: the default ("global") also signed out every other phone and
    // counter using the same account
    await supabase.auth.signOut({ scope: 'local' });
    queryClient.clear();
    setUserRole(null);
    setCashierName('');
    sessionStorage.removeItem('posUserRole');
    localStorage.removeItem('posUserRole');
    setShowLogoutConfirm(false);
    navigate('/');
  };

  if (isInitialLoad) {
    return (
      <div
        className="w-full min-h-[100vh] supports-[height:100dvh]:min-h-[100dvh] flex flex-col items-center justify-center bg-[var(--bg-tertiary)] text-[var(--text-primary)]"
      >
        <PageLoader text="Loading your shop…" />
      </div>
    );
  }

  if (isResettingPassword) {
    return (
      <Suspense fallback={<div className="w-full min-h-[100vh] supports-[height:100dvh]:min-h-[100dvh] flex items-center justify-center bg-[var(--bg-tertiary)]"><PageLoader text="Loading…" /></div>}>
        <ResetPassword
          onDone={async (message) => {
            expectedSignOutRef.current = true;
            sessionStorage.removeItem('posUserRole');
            localStorage.removeItem('posUserRole');
            try { await supabase.auth.signOut({ scope: 'local' }); } catch { /* signed out below anyway */ }
            queryClient.clear();
            setUserRole(null);
            setCashierName('');
            if (message) setLoginNotice(message);
            navigate('/', { replace: true });
            setIsResettingPassword(false);
          }}
        />
      </Suspense>
    );
  }

  if (isSetupNeeded || !userRole) {
    return (
      <Suspense fallback={<div className="w-full min-h-[100vh] supports-[height:100dvh]:min-h-[100dvh] flex items-center justify-center bg-[var(--bg-tertiary)]"><PageLoader text="Loading…" /></div>}>
        <EntryFlow
          onLoginSuccess={handleLoginSuccess}
          isSetupNeeded={isSetupNeeded}
          onSetupComplete={(s) => {
            queryClient.clear();
            setShopSettings(s);
            try {
              localStorage.setItem('cached_shop_settings', JSON.stringify(s));
            } catch (e) {}
            setIsSetupNeeded(false);
          }}
          shopSettings={shopSettings}
        />
      </Suspense>
    );
  }

  return (
    <div
      className="w-full max-w-[1920px] mx-auto h-[var(--app-height,100vh)] supports-[height:100dvh]:h-[var(--app-height,100dvh)] flex flex-col overflow-hidden relative pl-[env(safe-area-inset-left)] pr-[env(safe-area-inset-right)] bg-[var(--bg-primary)] text-[var(--text-primary)]"
    >
      {!isOnline && (
        <div role="status" className="w-full flex items-center justify-center gap-2 text-sm font-semibold text-center py-1.5 print:hidden bg-[var(--color-warning-bg)] text-[var(--color-warning)] border-b border-b-[var(--color-warning-border)]">
          <WifiOff size={15} aria-hidden="true" />
          <span>Offline: sales are saved on this device and sent when the internet is back.</span>
        </div>
      )}
      {isOnline && isSyncing && (
        <div role="status" className="w-full flex items-center justify-center gap-2 text-sm font-semibold text-center py-1.5 print:hidden bg-[var(--color-accent-bg)] text-[var(--color-accent)] border-b border-b-[var(--color-accent-border)]">
          <RefreshCw size={14} className="animate-spin" aria-hidden="true" />
          <span>Sending {syncCount} saved sale{syncCount !== 1 ? 's' : ''} to the server…</span>
        </div>
      )}
      {failedSales.length > 0 && (
        <button
          type="button"
          onClick={() => setShowFailedSales(true)}
          className="w-full flex items-center justify-center gap-2 text-sm font-semibold text-center px-3 py-1.5 print:hidden bg-[var(--color-error-bg)] text-[var(--color-error)] border-0 cursor-pointer"
        >
          <TriangleAlert size={15} className="shrink-0" aria-hidden="true" />
          <span>{failedSales.length} sale{failedSales.length !== 1 ? 's' : ''} made on this device could not be saved. <span className="underline">Review</span></span>
        </button>
      )}
      <Modal
        isOpen={showFailedSales}
        onClose={() => setShowFailedSales(false)}
        title="Sales not saved"
        subtitle="These were made on this device. Press Retry after fixing the reason shown."
        titleId="failed-sales-title"
        size="xl"
        zIndex={90}
        bodyClassName="p-0"
      >
        <Suspense fallback={<div className="p-8"><PageLoader text="Loading…" /></div>}>
          <FailedSyncs failedSyncs={failedSales} onChanged={() => refreshQueueRef.current()} />
        </Suspense>
      </Modal>
      {/* SHARED DIALOGS — rendered from context state */}
      <AlertDialog
        isOpen={alertConfig.isOpen}
        title={alertConfig.title}
        message={alertConfig.message}
        onClose={closeAlert}
      />
      <ConfirmDialog
        isOpen={confirmConfig.isOpen}
        title={confirmConfig.title}
        message={confirmConfig.message}
        onConfirm={handleConfirm}
        onCancel={closeConfirm}
        confirmLabel={confirmConfig.confirmLabel}
        cancelLabel={confirmConfig.cancelLabel}
        isDestructive={confirmConfig.isDestructive}
      />

      <ConfirmDialog
        isOpen={showLogoutConfirm}
        title="Sign Out"
        message="You will be logged out of the current session. Any unsaved data will be lost. Continue?"
        confirmLabel="Sign Out"
        onConfirm={confirmLogout}
        onCancel={() => setShowLogoutConfirm(false)}
      />

      {isMobileScannerOpen && (
        <MobileScannerModal
          onClose={closeMobileScanner}
          setScannedProduct={setScannedProduct}
        />
      )}

      {scannedProduct && (
        <ProductInfoModal
          product={scannedProduct}
          onClose={() => setScannedProduct(null)}
        />
      )}


      {/* NAVBAR */}
      <nav
        className="w-full md:w-auto shadow-sm h-[46px] short:h-9 md:h-[58px] flex-shrink-0 relative z-(--z-header) print:hidden md:mx-3 md:my-2 lg:mx-4 lg:my-3 md:rounded-lg border-b md:border border-[var(--border-medium)] md:border-[var(--border-light)] bg-[var(--bg-secondary)]"
        role="navigation"
        aria-label="Main navigation"
      >
        <div className="w-full flex items-center justify-between h-full">
          <div className="h-full flex items-center gap-2.5 flex-shrink-0 max-md:flex-1 max-md:shrink min-w-0 px-3 md:px-4 w-auto md:w-56 lg:w-auto">
            {shopSettings?.logo_url ? (
              <img src={shopSettings.logo_url} alt="" className="w-7 h-7 short:w-6 short:h-6 md:w-8 md:h-8 rounded-md object-cover shrink-0 border border-[var(--border-light)]" />
            ) : (
              <span aria-hidden="true" className="w-7 h-7 short:w-6 short:h-6 md:w-8 md:h-8 rounded-md shrink-0 flex items-center justify-center text-sm font-semibold text-white bg-[var(--color-accent-solid)]">
                {(shopSettings?.shop_name || 'H').trim().charAt(0).toUpperCase()}
              </span>
            )}
            <div className="min-w-0 leading-tight short:flex short:items-baseline short:gap-2">
              <p className="text-sm font-semibold truncate md:max-w-[260px] text-[var(--text-primary)]" title={shopSettings?.shop_name || ''}>
                {shopSettings?.shop_name || 'Hardware POS'}
              </p>
              <p className="text-xs truncate md:max-w-[260px] text-[var(--text-secondary)]">
                {cashierName}{userRole ? ` · ${userRole === 'owner' ? 'Owner' : 'Staff'}` : ''}
              </p>
            </div>
          </div>

          <div className="flex-1 max-md:flex-none min-w-0 flex items-center justify-end gap-1 md:gap-3 h-full pl-2 pr-1.5 md:pr-4 overflow-x-hidden md:overflow-x-auto hide-scrollbar" style={{ scrollbarWidth: 'none' }}>
            {pendingCount > 0 && (
              <span
                className="inline-flex items-center gap-1.5 h-8 md:h-9 px-2.5 rounded-md text-xs font-semibold whitespace-nowrap shrink-0 border text-[var(--color-warning)] bg-[var(--color-warning-bg)] border-[var(--color-warning-border)]"
                title="Sales saved on this device that have not reached the server yet"
              >
                <CloudUpload size={14} aria-hidden="true" />
                <span>{pendingCount}<span className="hidden md:inline"> waiting to send</span></span>
              </span>
            )}
            <span
              role="status"
              className="inline-flex items-center justify-center max-md:flex-col max-md:gap-0.5 short:h-7! short:w-auto! short:px-2! short:flex-row! short:gap-1.5! md:gap-2 h-10 w-12 md:h-9 md:w-28 px-0 rounded-md text-2xs md:text-xs font-semibold leading-none whitespace-nowrap shrink-0 border"
              style={!isOnline
                ? { color: 'var(--color-warning)', backgroundColor: 'var(--color-warning-bg)', borderColor: 'var(--color-warning-border)' }
                : isSyncing
                  ? { color: 'var(--color-accent)', backgroundColor: 'var(--color-accent-bg)', borderColor: 'var(--color-accent-border)' }
                  : { color: 'var(--color-success)', backgroundColor: 'var(--color-success-bg)', borderColor: 'var(--color-success-border)' }}
              title={!isOnline ? 'No internet: sales are saved on this device' : isSyncing ? 'Sending saved sales' : 'Connected'}
            >
              {!isOnline ? <WifiOff size={15} aria-hidden="true" /> : isSyncing ? <RefreshCw size={15} className="animate-spin" aria-hidden="true" /> : <Wifi size={15} aria-hidden="true" />}
              <span>{!isOnline ? 'Offline' : isSyncing ? 'Sending…' : 'Online'}</span>
            </span>



            <button
              type="button"
              onClick={toggleDarkMode}
              className="tap-area relative h-10 min-w-12 px-1 max-md:flex-col max-md:gap-0.5 short:h-7! short:px-2! short:flex-row! short:gap-1.5! max-md:border-transparent md:h-9 md:w-28 rounded-md text-2xs md:text-xs font-semibold leading-none transition-colors shrink-0 flex items-center justify-center md:gap-2 border md:border-[var(--border-medium)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] hover:border-[var(--border-heavy)] cursor-pointer"
              aria-label={isDarkMode ? 'Switch to light theme' : 'Switch to dark theme'}
              title={isDarkMode ? 'Switch to light theme' : 'Switch to dark theme'}
            >
              {isDarkMode ? <Sun size={15} strokeWidth={2.25} /> : <Moon size={15} strokeWidth={2.25} />}
              <span>{isDarkMode ? 'Light' : 'Dark'}</span>
            </button>
            {/* On phones this is in the More menu */}
            <button
              onClick={() => setShowLogoutConfirm(true)}
              className="tap-area relative md:h-9 md:w-28 rounded-md text-xs font-semibold leading-none transition-colors shrink-0 hidden md:flex items-center justify-center md:gap-2 border border-[var(--border-medium)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] hover:border-[var(--border-heavy)] cursor-pointer"
              aria-label="Sign Out"
              title="Sign Out"
            >
              <LogOut size={15} strokeWidth={2.25} className="md:order-last" />
              <span className="whitespace-nowrap">Sign Out</span>
            </button>
          </div>
        </div>
      </nav>

      {/* MAIN CONTENT */}
      <main
        className="flex-1 flex flex-col w-full md:px-3 md:pb-3 lg:px-4 lg:pb-4 overflow-y-auto min-h-0 relative z-10 print:static"
        role="main"
        aria-label="Application content"
      >
        <Suspense fallback={<div className="w-full h-full flex-1 flex flex-col items-center justify-center min-h-[300px] p-8"><PageLoader text="Loading…" /></div>}>
          <Routes>
            {userRole === 'owner' && (
              <>
                <Route path="/owner/:tab" element={<OwnerDashboard />} />
                <Route path="/owner" element={<Navigate to="/owner/dashboard" replace />} />
              </>
            )}
            {userRole && (
              <>
                <Route path="/terminal/:tab" element={<WorkerBilling />} />
                <Route path="/terminal" element={<Navigate to="/terminal/dashboard" replace />} />
              </>
            )}
            <Route path="*" element={<Navigate to={userRole === 'owner' ? "/owner/dashboard" : "/terminal/dashboard"} replace />} />
          </Routes>
        </Suspense>
      </main>
    </div>
  );
}

export default App;