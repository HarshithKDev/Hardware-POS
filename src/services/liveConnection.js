import { supabase } from '../supabaseClient';

/**
 * Health of the live connection to the database. Changes made while it was down are not sent
 * again later, so when it comes back the app has to ask for everything it may have missed.
 */

const ANSWER_WITHIN_MS = 4000;

const down = new Set(); // names of live subscriptions that are not working right now
let onReconnect = null;
let probeTimer = null;

/** One function is told when a subscription that was down works again (null to stop). */
export function setReconnectListener(fn) {
  onReconnect = fn;
}

/** Status callback for a channel's .subscribe(), so its health is known here. */
export function trackLive(name) {
  return (status) => {
    if (status === 'SUBSCRIBED') {
      if (down.delete(name)) onReconnect?.();
    } else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT') {
      down.add(name);
    }
  };
}

export function forgetLive(name) {
  down.delete(name);
}

/** True while at least one live subscription is not receiving changes. */
export const isLiveDown = () => down.size > 0;

/**
 * A phone that was locked often keeps a connection that looks open but is dead, and the library
 * notices only after up to 50 seconds. This asks the server for a sign of life and, without an
 * answer within 4 seconds, opens a new connection and joins every subscription again.
 */
export function checkLiveConnection() {
  const rt = supabase?.realtime;
  if (probeTimer || !rt?.isConnected?.() || !rt.sendHeartbeat) return;
  if (!rt.pendingHeartbeatRef) rt.sendHeartbeat();
  const asked = rt.pendingHeartbeatRef;
  if (!asked) return;
  probeTimer = setTimeout(() => {
    probeTimer = null;
    if (rt.pendingHeartbeatRef !== asked || !rt.isConnected()) return; // answered, or already reconnecting
    console.warn('[Live] The connection stopped answering, opening a new one.');
    rt.pendingHeartbeatRef = null;
    // A dead connection can take a minute to report that it closed. Report it now: the library
    // then reconnects and joins every subscription again. (Its own disconnect() would throw the
    // subscriptions away.)
    const conn = rt.conn;
    const onClosed = conn.onclose;
    conn.onopen = conn.onerror = conn.onmessage = conn.onclose = null;
    try { conn.close(); } catch { /* already gone */ }
    onClosed?.call(conn, { code: 4000, reason: 'no answer' });
  }, ANSWER_WITHIN_MS);
}
