import { useState, useEffect } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { supabase } from './supabaseClient';
import { billLabel, formatDateTime, formatINR, getPerformedBy, unitText } from './utils';
import { useApp } from './AppContext';
import { beginCriticalWork } from './services/busyGuard';
import { returnItemsAtomic } from './services/posRpc';
import ReturnItemsModal from './components/ledger/ReturnItemsModal';
import {
  ArrowLeft,
  Phone,
  Undo2
} from 'lucide-react';
import { Badge, buttonClass, TableSkeleton } from './components/ui';
import { LoadFailed } from './SharedUI';
import { lineName } from './services/legacyScrews';

export default function ShowroomDetailsView({
  bill,
  onBack,
  cachedItems,
  onChanged
}) {
  const { showAlert } = useApp();
  const queryClient = useQueryClient();
  const [isReturnOpen, setIsReturnOpen] = useState(false);
  const [currentBill, setCurrentBill] = useState(bill);

  useEffect(() => {
    setCurrentBill(bill);
  }, [bill]);

  // Fetch bill items
  const shopId = currentBill.shop_id || localStorage.getItem('shop_id');
  const { data: loadedItems, isLoading: isLoadingItems, isError: itemsFailed, refetch: refetchItems } = useQuery({
    queryKey: ['showroom_bill_items', shopId, currentBill.id],
    queryFn: async () => {
      let query = supabase
        .from('bill_items')
        .select('*')
        .eq('bill_id', currentBill.id);
      if (shopId) {
        query = query.eq('shop_id', shopId);
      }
      const { data, error } = await query;
      if (error) throw error;
      return data || [];
    },
    initialData: cachedItems,
    staleTime: 1000 * 30
  });
  const items = loadedItems || cachedItems || [];

  const isReturned = currentBill.status === 'voided';

  // Stock sent by mistake (or not sold there) goes back to the batches it came from. The database
  // does the stock, the entry's value and the audit log together, or nothing at all.
  const returnToStore = async (chosen, isAll) => {
    const endCriticalWork = beginCriticalWork(); // holds back app auto-update reloads
    try {
      const res = await returnItemsAtomic({
        billId: currentBill.id,
        items: chosen.map(i => ({ bill_item_id: i.id, quantity: Number(i.returnQuantity) })),
        voidAll: isAll,
        performedBy: getPerformedBy(),
      });
      if (res.unavailable) throw new Error('The database needs its latest update before showroom stock can be returned.');
      if (res.error) throw res.error;
      const newTotal = res.data?.new_total;
      const changed = {
        ...currentBill,
        status: isAll || Number(newTotal) <= 0.001 && newTotal !== null && newTotal !== undefined ? 'voided' : currentBill.status,
        // A fully returned entry keeps its value (crossed out), like a returned bill
        total_amount: isAll || newTotal === null || newTotal === undefined ? currentBill.total_amount : Number(newTotal),
      };
      setCurrentBill(changed);
      onChanged?.(changed);
      setIsReturnOpen(false);
      showAlert(`${isAll ? 'Everything in this entry is' : 'The selected items are'} back in store stock.`, 'Success');
      ['showroom-sales', 'showroom-sales-total', 'showroom_bill_items', 'inventory', 'dashboard-stats'].forEach(key => {
        queryClient.invalidateQueries({ queryKey: [key] });
      });
    } catch (e) {
      console.error(e);
      showAlert(e.message, "Couldn't return to store");
    } finally {
      endCriticalWork();
    }
  };

  const { datePart, timePart } = formatDateTime(currentBill.created_at);

  return (
    <div className="flex-1 max-md:flex-[1_0_auto] flex flex-col h-full max-md:h-auto min-h-0 animate-fade-in text-[var(--text-primary)]">
      {/* TOP NAVIGATION */}
      <div className="flex items-center justify-between pb-3 mb-3 shrink-0">
        <button
          type="button"
          onClick={onBack}
          aria-label="Back to Showroom"
          className={buttonClass({ variant: 'secondary', size: 'sm', className: 'gap-1.5' })}
          title="Back to Showroom"
        >
          <ArrowLeft className="w-4 h-4" />
          <span>Back</span>
        </button>
        {isReturned ? (
          <Badge tone="error">RETURNED</Badge>
        ) : items.length > 0 && (
          <button
            type="button"
            onClick={() => setIsReturnOpen(true)}
            className={buttonClass({ variant: 'secondary', size: 'sm', className: 'gap-1.5' })}
            title="Put this stock back in the store"
          >
            <Undo2 className="w-4 h-4" />
            <span>Return to Store</span>
          </button>
        )}
      </div>

      {/* ESSENTIAL BILL & CUSTOMER INFO HEADER */}
      <div className="bg-[var(--bg-secondary)] rounded-lg border border-[var(--border-light)] p-4 sm:p-5 mb-4 flex flex-col md:flex-row md:items-center justify-between gap-4 shadow-sm shrink-0">
        <div>
          <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-[var(--text-secondary)] mb-1">
            <span>Showroom Dispatch #{billLabel(currentBill)}</span>
            <span>•</span>
            <span>{datePart} at {timePart}</span>
          </div>

          <div className="flex items-center gap-2.5 mt-1 flex-wrap">
            <h1 className="text-xl sm:text-2xl font-semibold text-[var(--text-primary)]">
              {currentBill.customer_name || 'No name'}
            </h1>
            {currentBill.customer_phone && (
              <span className="text-xs font-semibold text-[var(--color-accent)] inline-flex items-center gap-1 bg-[var(--bg-tertiary)] px-2.5 py-0.5 rounded-md border border-[var(--border-medium)]">
                <Phone className="w-3.5 h-3.5" />
                {currentBill.customer_phone}
              </span>
            )}
          </div>
        </div>

        {/* Showroom Dispatched Value */}
        <div className="md:text-right shrink-0">
          <span className="text-xs font-semibold text-[var(--text-secondary)] block mb-0.5">
            Total Dispatched Value
          </span>
          <span className={`text-xl sm:text-2xl font-bold tabular-nums ${isReturned ? 'line-through text-[var(--text-tertiary)]' : 'text-[var(--text-primary)]'}`}>
            ₹{formatINR(Number(currentBill.total_amount || 0), 2)}
          </span>
        </div>
      </div>

      {/* ITEMS LIST */}
      <div className="flex-1 overflow-x-hidden overflow-y-auto max-md:flex-[1_0_auto] max-md:overflow-clip rounded-lg border border-[var(--border-light)] bg-[var(--bg-secondary)] shadow-sm min-h-0 flex flex-col">
        {isLoadingItems ? (
          <TableSkeleton rows={6} cols={5} label="Loading showroom items…" />
        ) : itemsFailed && !loadedItems && !cachedItems ? (
          <LoadFailed what="the items of this dispatch" onRetry={() => refetchItems()} />
        ) : items.length === 0 ? (
          <div className="flex-1 flex items-center justify-center p-8 text-center text-sm text-[var(--text-tertiary)] font-medium">
            No items recorded for this showroom dispatch.
          </div>
        ) : (
          <>
            {/* MOBILE CARD VIEW (< 768px): Completely avoids horizontal scrolling */}
            <div className="block md:hidden divide-y divide-[var(--border-medium)] p-2 space-y-2.5 flex-1">
              {items.map((it, idx) => {
                const unitPrice = Number(it.price_at_sale || 0);
                const qty = Number(it.billable_quantity || it.quantity || 1);
                const lineTotal = unitPrice * qty;

                return (
                  <div
                    key={it.id || idx}
                    className="p-3 bg-[var(--bg-primary)] rounded-lg border border-[var(--border-light)] shadow-sm space-y-2"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0 flex-1">
                        <span className="font-semibold text-sm text-[var(--text-primary)] leading-tight block">
                          {lineName(it)}
                        </span>
                      </div>
                      <div className="text-right shrink-0">
                        <span className="text-xs text-[var(--text-tertiary)] block">Total</span>
                        <span className="font-bold text-sm text-[var(--text-primary)] tabular-nums">
                          ₹{formatINR(lineTotal, 2)}
                        </span>
                      </div>
                    </div>

                    <div className="grid grid-cols-2 gap-2 pt-2 border-t border-[var(--border-medium)] text-center text-xs">
                      <div className="bg-[var(--bg-tertiary)]/50 p-1.5 rounded-md">
                        <span className="text-2xs text-[var(--text-secondary)] uppercase block">Qty Deducted</span>
                        <span className="font-semibold text-[var(--text-primary)] tabular-nums">
                          {qty} <span className="text-xs font-normal">{unitText(it.unit)}</span>
                        </span>
                      </div>

                      <div className="bg-[var(--bg-tertiary)]/50 p-1.5 rounded-md">
                        <span className="text-2xs text-[var(--text-secondary)] uppercase block">Unit Value</span>
                        <span className="font-semibold text-[var(--text-primary)] tabular-nums">
                          ₹{formatINR(unitPrice, 2)}
                        </span>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>

            {/* DESKTOP TABLE VIEW (>= 768px) */}
            <div className="hidden md:block overflow-x-auto w-full flex-1">
              <table className="w-full text-center border-collapse table-auto md:table-fixed">
                <thead className="sticky top-0 z-10" style={{ backgroundColor: 'var(--bg-tertiary)', borderBottom: '1px solid var(--border-medium)' }}>
                  <tr className="h-10 text-2xs font-semibold uppercase tracking-wider" style={{ color: 'var(--text-secondary)' }}>
                    <th className="py-3 px-4 text-center md:w-[40%]" style={{ borderRight: '1px solid var(--border-medium)' }}>Item</th>
                    <th className="py-3 px-4 text-center md:w-[20%]" style={{ borderRight: '1px solid var(--border-medium)' }}>Qty Deducted</th>
                    <th className="py-3 px-4 text-center md:w-[20%]" style={{ borderRight: '1px solid var(--border-medium)' }}>Unit Value</th>
                    <th className="py-3 px-4 text-center md:w-[20%]">Total Value</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--border-medium)]">
                  {items.map((it, idx) => {
                    const unitPrice = Number(it.price_at_sale || 0);
                    const qty = Number(it.billable_quantity || it.quantity || 1);
                    const lineTotal = unitPrice * qty;

                    return (
                      <tr
                        key={it.id || idx}
                        className="hover:bg-[var(--bg-hover)] transition-colors"
                        style={{ borderBottom: '1px solid var(--border-medium)' }}
                      >
                        <td className="py-3 px-4 text-center" style={{ borderRight: '1px solid var(--border-medium)' }}>
                          <div className="font-semibold text-sm text-[var(--text-primary)]">
                            {lineName(it)}
                          </div>
                        </td>

                        <td className="py-3 px-4 text-center" style={{ borderRight: '1px solid var(--border-medium)' }}>
                          <span className="font-semibold text-sm text-[var(--text-primary)] tabular-nums">{qty}</span>
                          <span className="text-xs font-normal text-[var(--text-secondary)] ml-1">{unitText(it.unit)}</span>
                        </td>

                        <td className="py-3 px-4 text-center font-medium text-sm text-[var(--text-secondary)] tabular-nums" style={{ borderRight: '1px solid var(--border-medium)' }}>
                          ₹{formatINR(unitPrice, 2)}
                        </td>

                        <td className="py-3 px-4 text-center font-bold text-sm text-[var(--text-primary)] tabular-nums">
                          ₹{formatINR(lineTotal, 2)}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </>
        )}
      </div>

      {isReturnOpen && (
        <ReturnItemsModal
          isOpen
          showroom
          onClose={() => setIsReturnOpen(false)}
          bill={currentBill}
          items={items}
          onReturnItems={returnToStore}
        />
      )}
    </div>
  );
}
