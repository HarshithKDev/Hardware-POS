import { Fragment } from 'react';
import { supabase } from './supabaseClient';
import { EmptyState, LoadFailed } from './SharedUI';
import { useQuery } from '@tanstack/react-query';
import { formatDateTime, useSessionState, formatINR } from './utils';
import { ChevronLeft, ChevronRight, Phone } from 'lucide-react';
import ShowroomDetailsView from './ShowroomDetailsView';
import PageTitleReset from './components/PageTitleReset';
import { activatableRow } from './hooks/rowActivation';
import { buttonClass, TableSkeleton } from './components/ui';

const SHOWROOM_PAGE_SIZE = 20;

export default function OwnerShowroom() {
  const shopId = localStorage.getItem('shop_id');
  const [page, setPage] = useSessionState(`pos_showroom_page_${shopId}`, 0);
  const [selectedBill, setSelectedBill] = useSessionState(`pos_showroom_selected_${shopId}`, null);

  const handleResetShowroom = () => {
    setPage(0);
    setSelectedBill(null);
    try {
      window.sessionStorage.removeItem(`pos_showroom_page_${shopId}`);
      window.sessionStorage.removeItem(`pos_showroom_selected_${shopId}`);
    } catch (e) {}
  };

  const { data: bills = [], isLoading, isError, refetch } = useQuery({
    queryKey: ['showroom-sales', shopId, page],
    queryFn: async () => {
      const from = page * SHOWROOM_PAGE_SIZE;
      let query = supabase
        .from('bills')
        .select('*')
        .eq('location', 'Store')
        .or('status.eq.showroom_pending,payment_method.eq.SHOWROOM,status.eq.showroom');
      if (shopId) {
        query = query.eq('shop_id', shopId);
      }
      const { data, error } = await query
        .order('created_at', { ascending: false })
        .range(from, from + SHOWROOM_PAGE_SIZE - 1);
      if (error) throw error;
      return data || [];
    },
    staleTime: 1000 * 60,
  });

  const hasMore = bills.length === SHOWROOM_PAGE_SIZE;

  // Total across ALL dispatches (previously only the current page was summed)
  const { data: totalValue, isError: totalFailed } = useQuery({
    queryKey: ['showroom-sales-total', shopId],
    queryFn: async () => {
      let sum = 0;
      const PAGE = 1000;
      for (let from = 0; ; from += PAGE) {
        let q = supabase
          .from('bills')
          .select('total_amount')
          .eq('location', 'Store')
          .or('status.eq.showroom_pending,payment_method.eq.SHOWROOM,status.eq.showroom');
        if (shopId) q = q.eq('shop_id', shopId);
        const { data, error } = await q.order('created_at', { ascending: false }).order('id').range(from, from + PAGE - 1);
        if (error) throw error;
        (data || []).forEach(b => { sum += Number(b.total_amount || 0); });
        if (!data || data.length < PAGE) break;
      }
      return sum;
    },
    staleTime: 1000 * 60,
  });

  if (selectedBill) {
    return (
      <div className="h-full flex flex-col relative w-full animate-fade-in max-md:overflow-y-auto">
        <ShowroomDetailsView
          bill={selectedBill}
          onBack={() => setSelectedBill(null)}
        />
      </div>
    );
  }

  return (
    <div className="h-full flex flex-col relative w-full animate-fade-in max-md:overflow-y-auto">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:justify-between sm:items-start gap-4 mb-6">
        <PageTitleReset
          title="Showroom"
          subtitle="Stock sent to the showroom. Deducted from store stock and inventory value; not counted as sales."
          onReset={handleResetShowroom}
          tooltip="Reset showroom dispatches to first page"
        />
        {bills.length > 0 && (
          <div className="shrink-0 bg-[var(--bg-secondary)] rounded-lg border border-[var(--border-light)] px-5 py-3 shadow-sm text-left sm:text-right">
            <span className="text-2xs font-bold uppercase tracking-wider text-[var(--text-secondary)] block mb-0.5">
              Total Dispatched (at MRP)
            </span>
            <span className="text-xl sm:text-2xl font-bold tracking-tight text-[var(--text-primary)] tabular-nums">
              {totalValue === undefined ? (totalFailed ? 'Not loaded' : '…') : `₹${formatINR(totalValue, 2)}`}
            </span>
          </div>
        )}
      </div>

      {/* Bills list container */}
      <div className="flex-1 flex flex-col min-h-0">
        <div className="flex-1 overflow-x-hidden overflow-y-auto max-md:flex-[1_0_auto] max-md:overflow-clip shadow-sm min-h-[300px] max-md:min-h-0 rounded-lg border border-[var(--border-light)] bg-[var(--bg-secondary)] mb-4">
          {isLoading ? (
            <TableSkeleton rows={8} cols={5} label="Loading showroom dispatches…" />
          ) : isError && bills.length === 0 ? (
            <LoadFailed what="the showroom dispatches" onRetry={() => refetch()} />
          ) : bills.length === 0 ? (
            <EmptyState message="No showroom dispatches recorded. Items dispatched to showroom will appear here." />
          ) : (
            <table className="block md:table w-full text-center border-collapse">
              <thead className="hidden md:table-header-group sticky top-0 z-20" style={{ backgroundColor: 'var(--bg-tertiary)', borderBottom: '1px solid var(--border-medium)' }}>
                <tr className="h-10 text-2xs font-semibold uppercase tracking-wider" style={{ color: 'var(--text-secondary)' }}>
                  <th className="py-3.5 px-5 text-center md:w-[28%]" style={{ borderRight: '1px solid var(--border-medium)' }}>Date &amp; Time</th>
                  <th className="py-3.5 px-5 text-center md:w-[32%]" style={{ borderRight: '1px solid var(--border-medium)' }}>Customer / Recipient</th>
                  <th className="py-3.5 px-4 text-center md:w-[22%]" style={{ borderRight: '1px solid var(--border-medium)' }}>Phone Number</th>
                  <th className="py-3.5 px-6 text-center md:w-[18%]">Total Value</th>
                </tr>
              </thead>
              <tbody className="block md:table-row-group">
                {bills.map(bill => (
                  <Fragment key={bill.id}>
                    {/* Mobile layout */}
                    <tr
                      className="md:hidden block p-4 border-b border-[var(--border-light)] cursor-pointer hover:bg-[var(--bg-hover)] transition-colors"
                      style={{ borderBottom: '1px solid var(--border-light)' }}
                      onClick={() => setSelectedBill(bill)}
                      {...activatableRow(() => setSelectedBill(bill), `Open showroom dispatch for ${bill.customer_name || 'recipient'}, ${formatDateTime(bill.created_at).full}`)}
                    >
                      <td className="block p-0 border-none">
                        <div className="flex justify-between items-center gap-3">
                          <div className="text-left min-w-0">
                            <p className="text-xs font-semibold text-[var(--text-secondary)]">
                              {formatDateTime(bill.created_at).full}
                            </p>
                            <p className="text-sm font-bold text-[var(--text-primary)] mt-0.5">
                              {bill.customer_name || 'Showroom Recipient'}
                            </p>
                            {bill.customer_phone && (
                              <p className="text-xs text-[var(--text-tertiary)] flex items-center gap-1 mt-0.5">
                                <Phone className="w-3 h-3 text-[var(--color-accent)] inline shrink-0" />
                                {bill.customer_phone}
                              </p>
                            )}
                          </div>
                          <div className="text-right flex items-center gap-2 shrink-0">
                            <div>
                              <p className="text-base font-bold text-[var(--text-primary)] tabular-nums">
                                ₹{formatINR(Number(bill.total_amount), 2)}
                              </p>
                              <span
                                className="text-2xs font-bold px-1.5 py-0.5 rounded-md uppercase inline-block mt-0.5 tracking-wider"
                                style={{ backgroundColor: 'var(--color-accent-bg)', color: 'var(--color-accent)', border: '1px solid var(--color-accent-border)' }}
                              >
                                SHOWROOM
                              </span>
                            </div>
                            <ChevronRight className="w-4 h-4 text-[var(--text-tertiary)]" />
                          </div>
                        </div>
                      </td>
                    </tr>

                    {/* Desktop layout */}
                    <tr
                      className="hidden md:table-row cursor-pointer transition-colors hover:bg-[var(--bg-hover)] border-b border-[var(--border-medium)] group"
                      style={{ borderBottom: '1px solid var(--border-medium)' }}
                      onClick={() => setSelectedBill(bill)}
                      {...activatableRow(() => setSelectedBill(bill), `Open showroom dispatch for ${bill.customer_name || 'recipient'}, ${formatDateTime(bill.created_at).full}`)}
                    >
                      <td className="py-4 px-5 text-sm text-center align-middle" style={{ borderRight: '1px solid var(--border-medium)', color: 'var(--text-primary)' }}>
                        <span className="font-semibold text-xs text-[var(--text-primary)] whitespace-nowrap">{formatDateTime(bill.created_at).full}</span>
                      </td>
                      <td className="py-4 px-5 text-sm font-semibold text-center align-middle" style={{ borderRight: '1px solid var(--border-medium)', color: 'var(--text-primary)' }}>
                        {bill.customer_name || '—'}
                      </td>
                      <td className="py-4 px-4 text-sm text-center align-middle" style={{ borderRight: '1px solid var(--border-medium)', color: 'var(--text-secondary)' }}>
                        {bill.customer_phone ? (
                          <span className="inline-flex items-center justify-center gap-1.5 font-medium text-xs text-[var(--text-primary)]">
                            <Phone className="w-3.5 h-3.5 text-[var(--color-accent)] inline shrink-0" />
                            {bill.customer_phone}
                          </span>
                        ) : (
                          <span className="text-[var(--text-tertiary)]">—</span>
                        )}
                      </td>
                      <td className="py-4 px-6 text-sm font-bold text-center align-middle tabular-nums" style={{ color: 'var(--text-primary)' }}>
                        <div className="flex items-center justify-center gap-2">
                          <span>₹{formatINR(Number(bill.total_amount), 2)}</span>
                          <ChevronRight className="w-4 h-4 text-[var(--text-tertiary)] opacity-100 md:opacity-0 md:group-hover:opacity-100 transition-opacity" />
                        </div>
                      </td>
                    </tr>
                  </Fragment>
                ))}
              </tbody>
            </table>
          )}
        </div>

        {/* Pagination */}
        {(!isLoading && bills.length > 0) && (
          <div className="flex justify-between items-center p-3 mt-auto shadow-sm rounded-lg shrink-0" style={{ backgroundColor: 'var(--bg-tertiary)', border: '1px solid var(--border-medium)' }}>
            <button
              onClick={() => setPage(p => Math.max(0, p - 1))}
              disabled={page === 0}
              className={buttonClass({ variant: 'secondary', size: 'sm', className: 'sm:px-6' })}
              title="Previous Page"
            >
              <ChevronLeft className="w-4 h-4" aria-hidden="true" /><span className="hidden sm:inline">Previous</span>
            </button>
            <span className="text-xs font-medium text-[var(--text-secondary)] text-center tabular-nums">
              Page {page + 1} <span aria-hidden="true">•</span> {bills.length} {bills.length === 1 ? 'dispatch' : 'dispatches'}
            </span>
            <button
              onClick={() => setPage(p => p + 1)}
              disabled={!hasMore}
              className={buttonClass({ variant: 'secondary', size: 'sm', className: 'sm:px-6' })}
              title="Next Page"
            >
              <span className="hidden sm:inline">Next</span><ChevronRight className="w-4 h-4" aria-hidden="true" />
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
