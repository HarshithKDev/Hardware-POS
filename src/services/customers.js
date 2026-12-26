import { readRows } from './secureRead';

/** The 10-digit mobile number in what was typed ("+91 98765 43210" -> "9876543210"), or ''. */
export const phoneKey = (text) => {
  const digits = String(text || '').replace(/\D/g, '');
  return digits.length >= 10 ? digits.slice(-10) : '';
};

/** Name on this shop's most recent bill for a phone number, or null (also when offline). */
export async function findCustomerName(phone) {
  const key = phoneKey(phone);
  if (!key || (typeof navigator !== 'undefined' && navigator.onLine === false)) return null;
  const shopId = localStorage.getItem('shop_id');
  try {
    const { data, error } = await readRows('bills', (q) => {
      let query = q.select('customer_name')
        .ilike('customer_phone', `%${key}`)
        .not('customer_name', 'is', null)
        .neq('customer_name', '');
      if (shopId) query = query.eq('shop_id', shopId);
      return query.order('created_at', { ascending: false }).limit(1);
    });
    return error ? null : (data?.[0]?.customer_name || null);
  } catch {
    return null; // only a convenience: the cashier can still type the name
  }
}
