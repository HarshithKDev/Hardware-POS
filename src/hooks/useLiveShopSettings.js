import { useEffect } from 'react';
import { supabase } from '../supabaseClient';
import { SETTINGS_CHANGED_EVENT } from '../services/liveRefresh';
import { useLatest } from './useLatest';

/**
 * Loads the shop settings again when another device changes them (name, address, UPI, GSTIN,
 * bill footer, logo, warehouse on/off), so bills and screens use them without a restart.
 * A failed load changes nothing.
 */
export function useLiveShopSettings({ enabled, shopSettings, setShopSettings, userRole, setCashierName }) {
  const latest = useLatest({ shopSettings, userRole });

  useEffect(() => {
    if (!enabled) return undefined;
    let alive = true;
    let loadNumber = 0;
    const reload = async () => {
      const shopId = latest.current.shopSettings?.id || localStorage.getItem('shop_id');
      if (!shopId || !navigator.onLine) return;
      const thisLoad = ++loadNumber;
      try {
        const { data, error } = await supabase.from('shop_settings').select('*').eq('id', shopId).maybeSingle();
        if (error) throw error;
        const current = latest.current.shopSettings;
        if (!alive || !data || thisLoad !== loadNumber || (current && current.id !== data.id)) return;
        if (current && Object.keys(data).every(k => JSON.stringify(data[k]) === JSON.stringify(current[k]))) return;
        const updated = { ...current, ...data };
        setShopSettings(updated);
        try { localStorage.setItem('cached_shop_settings', JSON.stringify(updated)); } catch { /* storage full */ }
        if (latest.current.userRole === 'owner' && data.owner_name) setCashierName(data.owner_name);
      } catch (e) {
        console.warn('Could not refresh the shop settings:', e?.message);
      }
    };
    window.addEventListener(SETTINGS_CHANGED_EVENT, reload);
    return () => {
      alive = false;
      window.removeEventListener(SETTINGS_CHANGED_EVENT, reload);
    };
  }, [enabled, latest, setShopSettings, setCashierName]);
}
