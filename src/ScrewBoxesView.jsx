import { useState, useEffect, useCallback, useMemo } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Search } from 'lucide-react';
import { useApp } from './AppContext';
import { getLocalScrewBoxes } from './services/db';
import { openScrewBox, storeBoxCount } from './services/screwBox';
import { PageLoader } from './SharedUI';
import { Button } from './components/ui';
import PageTitleReset from './components/PageTitleReset';
import OpenBoxBatchModal from './components/terminal/OpenBoxBatchModal';

/**
 * Billable staff: list of screw boxes with store stock. "Open 1 Box" asks which batch the
 * box comes from, then removes one box from that batch's store stock so its screws can be
 * sold loose at the counter (not a sale).
 */
export default function ScrewBoxesView() {
  const { showAlert, isWarehouseDisabled, shopSettings } = useApp();
  const queryClient = useQueryClient();
  const shopId = shopSettings?.id || localStorage.getItem('shop_id');
  const [items, setItems] = useState([]);
  const [isLoading, setIsLoading] = useState(true);
  const [search, setSearch] = useState('');
  const [openingBarcode, setOpeningBarcode] = useState(null);
  const [pickingItem, setPickingItem] = useState(null);

  const load = useCallback(async () => {
    try {
      setItems(await getLocalScrewBoxes(shopId));
    } catch (e) {
      console.error('Could not load screw boxes:', e);
    } finally {
      setIsLoading(false);
    }
  }, [shopId]);

  useEffect(() => {
    load();
    const onSync = () => load();
    window.addEventListener('inventory_sync_complete', onSync);
    return () => window.removeEventListener('inventory_sync_complete', onSync);
  }, [load]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return items;
    return items.filter(i => String(i.name || '').toLowerCase().includes(q) || String(i.barcode || '').includes(q));
  }, [items, search]);

  const handleOpen = (item) => {
    if (storeBoxCount(item, isWarehouseDisabled) < 1) {
      showAlert(`No boxes of ${item.name} left in store stock.`, 'No Boxes in Store');
      return;
    }
    setPickingItem(item);
  };

  const handleConfirmBatch = async (batch) => {
    const item = pickingItem;
    if (!item) return;
    setOpeningBarcode(item.barcode);
    try {
      await openScrewBox({ item, batch, shopId, isWarehouseDisabled });
      queryClient.invalidateQueries({ queryKey: ['inventory'] });
      queryClient.invalidateQueries({ queryKey: ['inventory_item'] });
      setPickingItem(null);
      await load();
      showAlert(`1 box of ${item.name} (Batch ${item.barcode}-${String(batch.batch_number || 1).padStart(2, '0')}) opened for loose sale.`, 'Box Opened');
    } catch (err) {
      showAlert(err.message || 'Could not open the box.', "Couldn't open box");
      await load();
    } finally {
      setOpeningBarcode(null);
    }
  };

  return (
    <div className="flex-1 flex flex-col h-full min-h-0 overflow-y-auto p-3 md:p-4 animate-fade-in">
      <div className="w-full flex flex-col gap-4">
        <PageTitleReset
          title="Screw Boxes"
          subtitle="Opening a box for loose sale removes 1 box from store stock. It is not a sale."
        />

        <div className="relative w-full md:max-w-md">
          <Search className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none text-[var(--text-tertiary)]" aria-hidden="true" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search screw box name or barcode…"
            aria-label="Search screw boxes"
            className="w-full h-10 pl-9 pr-3 text-sm rounded-md bg-[var(--bg-input)] text-[var(--text-input)] border border-[var(--border-input)] focus:outline-none focus:border-[var(--color-accent)]"
          />
        </div>

        {isLoading ? (
          <div className="py-16 flex justify-center"><PageLoader text="Loading screw boxes…" /></div>
        ) : filtered.length === 0 ? (
          <p className="py-16 text-center text-sm text-[var(--text-secondary)]">
            {items.length === 0 ? 'No Screw Box products yet. The owner can add them in Add Items (type: Screw Box).' : 'No screw boxes match your search.'}
          </p>
        ) : (
          <div className="grid grid-cols-1 tablet:grid-cols-2 md:grid-cols-2 xl:grid-cols-3 gap-3">
            {filtered.map(item => {
              const count = storeBoxCount(item, isWarehouseDisabled);
              const isOpening = openingBarcode === item.barcode;
              return (
                <div key={item.barcode} className="flex items-center justify-between gap-3 p-3 rounded-lg border border-[var(--border-light)] bg-[var(--bg-secondary)]">
                  <div className="min-w-0">
                    <p title={String(item.name ?? '')} className="font-semibold text-sm text-[var(--text-primary)] leading-snug line-clamp-2 break-words">{item.name}</p>
                    <p className="text-xs text-[var(--text-secondary)]">
                      <span className="font-mono">#{item.barcode}</span> · <span className={count < 1 ? 'text-[var(--color-error)] font-semibold' : ''}>{count} {count === 1 ? 'box' : 'boxes'} in store</span>
                    </p>
                  </div>
                  <Button
                    variant="success"
                    size="sm"
                    onClick={() => handleOpen(item)}
                    disabled={count < 1}
                    loading={isOpening}
                  >
                    Open 1 Box
                  </Button>
                </div>
              );
            })}
          </div>
        )}
      </div>
      {pickingItem && (
        <OpenBoxBatchModal
          key={pickingItem.barcode}
          item={items.find(i => i.barcode === pickingItem.barcode) || pickingItem}
          isWarehouseDisabled={isWarehouseDisabled}
          isOpening={openingBarcode === pickingItem.barcode}
          onClose={() => setPickingItem(null)}
          onConfirm={handleConfirmBatch}
        />
      )}
    </div>
  );
}
