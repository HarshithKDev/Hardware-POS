import { useEffect, lazy, Suspense } from 'react';
import ErrorBoundary from './ErrorBoundary';
import { useParams, useNavigate } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { Lock } from 'lucide-react';
import { buttonClass } from './components/ui';
import { supabase } from './supabaseClient';
import { useApp } from './AppContext';
import WorkerDashboardView from './WorkerDashboardView';
import { CartProvider } from './contexts/CartContext';
import { PageLoader } from './SharedUI';
import StaffBottomNav from './components/nav/StaffBottomNav';
import StaffSideNav from './components/nav/StaffSideNav';
import { staffRoleFromTag, staffTabsForRole, staffAllowedTabs, staffMenuTabs } from './services/staffRole';

const WorkerTerminal = lazy(() => import('./WorkerTerminal'));
const WorkerScanner = lazy(() => import('./WorkerScanner'));
const WorkerPriceCheck = lazy(() => import('./WorkerPriceCheck'));
const OwnerLedger = lazy(() => import('./OwnerLedger'));
const OwnerExpenses = lazy(() => import('./OwnerExpenses'));
const WorkerPrintBarcode = lazy(() => import('./WorkerPrintBarcode'));
const ScrewBoxesView = lazy(() => import('./ScrewBoxesView'));

// The same panel as the owner's pages
const STAFF_PANEL = 'h-full min-h-0 flex-1 bg-[var(--bg-secondary)] md:rounded-lg md:border md:border-[var(--border-light)] md:shadow-sm';

const TAB_LABELS = {
  dashboard: 'Dashboard',
  checkout: 'Checkout',
  sales: 'Sales & Returns',
  'print-barcode': 'Print Barcodes',
  expenses: 'Expenses',
  'screw-boxes': 'Screw Boxes',
  receive: 'Receive Stock',
  transfer: 'Move to Store',
  lookup: 'Item Lookup',
  scanner: 'Floor Scanner',
};

const DENIED_MESSAGES = {
  checkout: 'Only billing staff can make bills.',
  sales: 'Only billing staff can open Sales & Returns.',
  expenses: 'Only billing staff can open Expenses.',
  'screw-boxes': 'Only billing staff can open screw boxes.',
  'print-barcode': 'Only billing staff and supervisors can print barcodes.',
  receive: 'Only billing staff and stock staff can receive stock.',
  transfer: 'Only billing staff and stock staff can move stock.',
  lookup: 'Only stock staff can open Item Lookup.',
  scanner: 'Only stock staff can open the Floor Scanner.',
};

export default function WorkerBilling({ defaultTab = 'dashboard', hideNav = false }) {
  const { tab } = useParams();
  const activeTab = hideNav ? defaultTab : (tab || 'dashboard');
  const navigate = useNavigate();
  const { shopSettings, cashierName, userRole, isWarehouseDisabled } = useApp();

  const shopId = shopSettings?.id || localStorage.getItem('shop_id');

  const handleTabSwitch = (newTab) => {
    if (!hideNav) navigate(`/terminal/${newTab}`);
  };

  useEffect(() => {
    if (!hideNav && activeTab === 'transfer' && isWarehouseDisabled) {
      navigate('/terminal/dashboard', { replace: true });
    }

    const handleKeyDown = (e) => {
      if (e.altKey && (e.key === 'd' || e.key === 'D')) {
        e.preventDefault();
        if (!hideNav) navigate('/terminal/dashboard');
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [activeTab, isWarehouseDisabled, hideNav, navigate]);

  const { data: workerData, isLoading } = useQuery({
    queryKey: ['workerPermissions', shopId, cashierName],
    queryFn: async () => {
      let query = supabase.from('workers').select('password').eq('name', cashierName);
      if (shopId) {
        query = query.eq('shop_id', shopId);
      }
      const { data, error } = await query.maybeSingle();
      if (error) throw error;
      return data;
    },
    enabled: userRole !== 'owner' && !!cashierName,
  });

  // Remember the last known account type so a non-billable worker doesn't get the checkout
  // while permissions are loading or unavailable (e.g. offline). Workers we have never seen
  // keep the previous default (billable) so offline cashiers are not blocked.
  const roleCacheKey = `pos_worker_role_${shopId || 'default'}_${cashierName}`;
  const billableCacheKey = `pos_worker_billable_${shopId || 'default'}_${cashierName}`;
  useEffect(() => {
    if (userRole === 'owner' || !workerData) return;
    try {
      const role = staffRoleFromTag(workerData.password);
      localStorage.setItem(roleCacheKey, role);
      localStorage.setItem(billableCacheKey, String(role === 'billable'));
    } catch { /* storage full / unavailable */ }
  }, [workerData, roleCacheKey, billableCacheKey, userRole]);

  let staffRole;
  if (userRole === 'owner') {
    staffRole = 'owner';
  } else if (workerData) {
    staffRole = staffRoleFromTag(workerData.password);
  } else {
    let cachedRole = null;
    let cachedBillable = null;
    try {
      cachedRole = localStorage.getItem(roleCacheKey);
      cachedBillable = localStorage.getItem(billableCacheKey);
    } catch { /* ignore */ }
    staffRole = ['billable', 'helper', 'supervisor'].includes(cachedRole)
      ? cachedRole
      : (cachedBillable === 'false' ? 'helper' : 'billable');
  }
  const isBillable = staffRole === 'owner' || staffRole === 'billable';

  if (isLoading) {
    return (
      <div className="h-full flex flex-col items-center justify-center bg-[var(--bg-primary)]">
        <PageLoader text="Loading…" />
      </div>
    );
  }

  // The owner opens checkout / receive / transfer from the owner screens
  const allowedTabs = staffRole === 'owner'
    ? [...staffTabsForRole('billable'), 'receive', 'transfer']
    : staffAllowedTabs(staffRole, { isWarehouseDisabled });
  const tabKey = activeTab === 'price-check' ? 'lookup' : activeTab === 'returns' ? 'sales' : activeTab;
  const canOpen = allowedTabs.includes(tabKey);

  const navRole = staffRole === 'owner' ? 'billable' : staffRole;
  const tabs = staffTabsForRole(navRole, { isWarehouseDisabled }).map(key => ({ key, label: TAB_LABELS[key] || key }));
  const menuTabs = staffMenuTabs(navRole, { isWarehouseDisabled }).map(key => ({ key, label: TAB_LABELS[key] || key }));

  // A page this account cannot open: a calm note, not an error
  const denied = (message) => (
    <div className="flex flex-col items-center justify-center h-full flex-1 p-6 text-center">
      <Lock className="w-8 h-8 mb-3 text-[var(--text-tertiary)]" aria-hidden="true" />
      <h2 className="text-base font-semibold mb-1 text-[var(--text-primary)]">This page isn't available for your account</h2>
      <p className="text-sm max-w-sm text-[var(--text-secondary)]">{message}</p>
      {!hideNav && (
        <button type="button" onClick={() => handleTabSwitch('dashboard')} className={buttonClass({ variant: 'secondary', size: 'md', className: 'mt-5' })}>
          Go to Dashboard
        </button>
      )}
    </div>
  );

  return (
    // On phones the staff bottom bar sits under the screen, so leave room for it
    <div style={{ fontFamily: "var(--font-family)" }} className={`h-full min-h-0 flex flex-col flex-1 ${hideNav ? '' : 'md:flex-row md:gap-4 has-staff-bottom-nav pb-[calc(3.5rem+env(safe-area-inset-bottom,0px))] md:pb-0'}`}>
      {!hideNav && <StaffSideNav tabs={menuTabs} activeTab={tabKey} onSelect={handleTabSwitch} />}
      <div className="flex flex-col h-full w-full min-w-0 min-h-0 flex-1">
        <ErrorBoundary page={tabKey} resetKey={tabKey}>
        <Suspense fallback={<div className="w-full h-full flex-1 flex flex-col items-center justify-center min-h-[300px] p-8"><PageLoader text="Loading…" /></div>}>
          {!canOpen ? (
            denied(DENIED_MESSAGES[tabKey] || 'Ask the shop owner if you need it.')
          ) : tabKey === 'dashboard' ? (
            <WorkerDashboardView isBillable={isBillable} staffRole={staffRole} />
          ) : tabKey === 'scanner' ? (
            <div className={`${STAFF_PANEL} overflow-hidden flex flex-col`}>
              <WorkerScanner cashierName={cashierName} />
            </div>
          ) : tabKey === 'lookup' ? (
            <div className={`${STAFF_PANEL} p-3 md:p-4 overflow-y-auto`}>
              <WorkerPriceCheck />
            </div>
          ) : tabKey === 'screw-boxes' ? (
            <div className={`${STAFF_PANEL} p-3 md:p-4 overflow-y-auto`}>
              <ScrewBoxesView />
            </div>
          ) : tabKey === 'expenses' ? (
            // Same page margins as the other staff screens (it had none on phones)
            <div className={`${STAFF_PANEL} flex flex-col p-3 md:p-4 overflow-y-auto`}>
              <OwnerExpenses isOwner={false} cashierName={cashierName} />
            </div>
          ) : tabKey === 'sales' ? (
            <div className={`${STAFF_PANEL} p-3 md:p-4 overflow-y-auto`}>
              <OwnerLedger isActive={true} />
            </div>
          ) : tabKey === 'print-barcode' ? (
            <div className={`${STAFF_PANEL} p-3 md:p-4 overflow-hidden flex flex-col`}>
              <WorkerPrintBarcode />
            </div>
          ) : (tabKey === 'checkout' || tabKey === 'receive' || tabKey === 'transfer') ? (
            <CartProvider activeTab={activeTab}>
              <WorkerTerminal
                activeTab={activeTab}
                shopSettings={shopSettings}
                cashierName={cashierName}
              />
            </CartProvider>
          ) : (
            denied('Ask the shop owner if you need it.')
          )}
        </Suspense>
        </ErrorBoundary>
      </div>
      {!hideNav && <StaffBottomNav tabs={tabs} activeTab={activeTab} onSelect={handleTabSwitch} />}
    </div>
  );
}