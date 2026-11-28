// Held carts shared between the billing screens of a shop (phone, laptop, other counters).
//
// Each device keeps its own copy (so holding a cart works offline) and the database table
// held_carts is the shared copy. To tell "changed here" apart from "changed on another
// device", each device also remembers what the shared copy looked like the last time the two
// agreed (the "synced" snapshot: cart id -> fingerprint of its name and items).
//
//   on this device | in the shared copy | in the snapshot | meaning
//   yes            | no                 | no              | held here, not sent yet       -> send
//   yes            | no                 | yes             | finished/cancelled elsewhere  -> drop here
//   no             | yes                | yes             | finished/cancelled here       -> delete there
//   no             | yes                | no              | held on another device        -> show here
//   yes            | yes                | differs here    | edited here, not sent yet     -> send
//   yes            | yes                | same as here    | maybe edited elsewhere        -> take theirs

import { supabase } from '../supabaseClient';

const SNAPSHOT_PREFIX = 'pos_held_synced_';

// Short, stable fingerprint of a held cart's contents (kept small for localStorage)
export function heldCartFingerprint(cart) {
  const text = JSON.stringify([cart?.name || '', Array.isArray(cart?.items) ? cart.items : []]);
  let h1 = 0x811c9dc5;
  let h2 = 5381;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 16777619);
    h2 = (Math.imul(h2, 33) + c) | 0;
  }
  return `${text.length}:${(h1 >>> 0).toString(36)}:${(h2 >>> 0).toString(36)}`;
}

export function rowToHeldCart(row) {
  return {
    id: row.id,
    name: row.name || 'Held cart',
    items: Array.isArray(row.items) ? row.items : [],
    heldBy: row.held_by || null,
    createdAt: row.created_at || null,
  };
}

/**
 * Three-way merge of this device's held carts with the shared copy.
 * @param {Array} local       held carts on this device
 * @param {Array} serverRows  rows of held_carts (shared copy)
 * @param {Object} snapshot   id -> fingerprint, the shared copy as last seen in agreement
 * @returns {{ next: Array, snapshot: Object, removedIds: string[], updatedIds: string[], changed: boolean }}
 *   next: the held carts this device should show; snapshot: the new snapshot (the shared copy
 *   as it is now); removedIds: carts dropped because they were finished elsewhere; updatedIds:
 *   carts whose contents were replaced by a newer version from another device.
 */
export function mergeHeldCarts(local, serverRows, snapshot) {
  const localList = Array.isArray(local) ? local : [];
  const server = (Array.isArray(serverRows) ? serverRows : []).map(rowToHeldCart);
  const serverById = new Map(server.map(c => [c.id, c]));
  const snap = snapshot || {};
  const nextSnapshot = {};
  const removedIds = [];
  const updatedIds = [];
  let changed = false;

  const next = [];
  for (const l of localList) {
    const s = serverById.get(l.id);
    if (!s) {
      if (snap[l.id] !== undefined) { removedIds.push(l.id); changed = true; continue; }
      next.push(l); // held here, not sent yet
      continue;
    }
    const serverFp = heldCartFingerprint(s);
    nextSnapshot[l.id] = serverFp;
    const localFp = heldCartFingerprint(l);
    const editedHere = snap[l.id] !== undefined && localFp !== snap[l.id];
    if (editedHere || localFp === serverFp) {
      // keep this device's version (it is sent next), only fill in who held it
      if (!l.heldBy && s.heldBy) { next.push({ ...l, heldBy: s.heldBy }); changed = true; }
      else next.push(l);
    } else {
      next.push({ ...l, name: s.name, items: s.items, heldBy: s.heldBy || l.heldBy || null });
      updatedIds.push(l.id);
      changed = true;
    }
  }

  const localIds = new Set(localList.map(c => c.id));
  for (const s of server) {
    if (localIds.has(s.id)) continue;
    nextSnapshot[s.id] = heldCartFingerprint(s);
    if (snap[s.id] !== undefined) continue; // finished/cancelled here: deleted there next
    next.push(s);
    changed = true;
  }

  return { next: changed ? next : localList, snapshot: nextSnapshot, removedIds, updatedIds, changed };
}

/** What has to be sent so the shared copy matches this device. */
export function pendingHeldCartChanges(local, snapshot) {
  const snap = snapshot || {};
  const list = Array.isArray(local) ? local : [];
  const upserts = list.filter(c => heldCartFingerprint(c) !== snap[c.id]);
  const ids = new Set(list.map(c => c.id));
  const deletes = Object.keys(snap).filter(id => !ids.has(id));
  return { upserts, deletes };
}

export function readHeldSnapshot(shopId) {
  try {
    const raw = localStorage.getItem(SNAPSHOT_PREFIX + shopId);
    const parsed = raw ? JSON.parse(raw) : {};
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

export function writeHeldSnapshot(shopId, snapshot) {
  try { localStorage.setItem(SNAPSHOT_PREFIX + shopId, JSON.stringify(snapshot || {})); } catch { /* storage full */ }
}

/** The held_carts table is not in the database yet (update not run): keep carts on the device. */
export function isHeldCartsUnavailable(error) {
  if (!error) return false;
  const msg = String(error.message || '');
  return error.code === '42P01' || error.code === 'PGRST205' || error.code === 'PGRST204' ||
    (/held_carts/i.test(msg) && /does not exist|could not find|schema cache/i.test(msg));
}

export async function fetchSharedHeldCarts(shopId) {
  return supabase.from('held_carts').select('*').eq('shop_id', shopId).order('created_at', { ascending: true });
}

export async function saveSharedHeldCart(cart, shopId) {
  return supabase.from('held_carts').upsert({
    id: cart.id,
    shop_id: shopId,
    name: cart.name || 'Held cart',
    items: Array.isArray(cart.items) ? cart.items : [],
    held_by: cart.heldBy || null,
    updated_at: new Date().toISOString(),
  }, { onConflict: 'id' });
}

export async function deleteSharedHeldCart(id, shopId) {
  return supabase.from('held_carts').delete().eq('id', id).eq('shop_id', shopId);
}

export function subscribeToSharedHeldCarts(shopId, onChange) {
  const channel = supabase
    .channel(`held_carts_${shopId}`)
    .on('postgres_changes', { event: '*', schema: 'public', table: 'held_carts', filter: `shop_id=eq.${shopId}` }, () => onChange())
    .subscribe();
  return () => { try { supabase.removeChannel(channel); } catch { /* already closed */ } };
}
