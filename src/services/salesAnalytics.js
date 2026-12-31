// Sales figures for the Overview dashboard: per-bill revenue and profit, and chart buckets.
// Everything here is pure (no database), so it can be tested.
//
// Same rules as the Revenue and Profit cards:
//  - screws are tracked in sales history but left out of dashboard revenue and profit;
//  - returns are already applied to the bill (returned lines are removed or reduced, fully
//    returned bills are voided and never loaded). A return on a LATER day than the sale is put
//    back on the sale's day and taken off the day it was given (returnPoints), so the figures
//    of a day that is over do not change.

export const isScrewItem = (item) => item?.barcode === 'SCREWS' || item?.name === 'Screws' || Boolean(item?.is_screw);

/** Revenue, cost and profit of one bill line (rupees). */
export function lineFigures(item) {
  const qty = Number(item.billable_quantity || item.quantity || 0);
  const price = Number(item.price_at_sale || 0);
  const rev = price * qty;
  const cost = item.cost_allocated !== undefined && item.cost_allocated !== null
    ? Number(item.cost_allocated)
    : Number(item.cost_at_sale || 0) * Number(item.quantity || 0);
  const profit = item.profit !== undefined && item.profit !== null ? Number(item.profit) : rev - cost;
  return { qty, price, rev, cost, profit };
}

/**
 * One point per bill: { id, t: time in ms, rev, profit, screws, listed } in rupees.
 *  - rev: what the customer paid for everything except screws (bill total minus the screw
 *    lines), so Revenue + Screws = Cash + UPI exactly. Line prices are rounded to paise when a
 *    negotiated discount is spread over them; using the bill total avoids those paise.
 *  - profit: the lines' profit plus that paise round-off (it is money kept or given away).
 *  - listed: the items at their listed prices (for Discount Given = listed - rev).
 * Bills whose lines could not be read fall back to the bill's own total and profit.
 */
export function billPoints(bills, items) {
  const byBill = new Map();
  (items || []).forEach(it => {
    const list = byBill.get(it.bill_id);
    if (list) list.push(it); else byBill.set(it.bill_id, [it]);
  });
  return (bills || []).map(bill => {
    const lines = byBill.get(bill.id);
    const totalCents = bill.total_amount !== undefined && bill.total_amount !== null
      ? Math.round(Number(bill.total_amount) * 100)
      : null;
    let revCents;
    let profitCents;
    let screwCents = 0;
    let listedCents = 0;
    if (lines && lines.length > 0) {
      let linesRevCents = 0;
      let linesProfitCents = 0;
      lines.forEach(it => {
        const f = lineFigures(it);
        if (isScrewItem(it)) {
          screwCents += Math.round(f.rev * 100);
          return;
        }
        linesRevCents += Math.round(f.rev * 100);
        linesProfitCents += Math.round(f.profit * 100);
        listedCents += Math.round(Number(it.selling_price || it.system_price || f.price) * f.qty * 100);
      });
      revCents = totalCents !== null ? Math.max(0, totalCents - screwCents) : linesRevCents;
      profitCents = linesProfitCents + (revCents - linesRevCents);
    } else {
      revCents = totalCents ?? 0;
      profitCents = Math.round(Number(bill.total_profit || 0) * 100);
      listedCents = revCents;
    }
    return {
      id: bill.id,
      t: new Date(bill.created_at).getTime(),
      rev: revCents / 100,
      profit: profitCents / 100,
      screws: screwCents / 100,
      listed: listedCents / 100,
    };
  });
}

/**
 * Two points for each return made on a later day than its sale: its amounts added back at the
 * time of the sale, and taken off at the time of the return. `returns` are rows of
 * { id, created_at, adjust }; returns without `adjust` (made before the database recorded it)
 * stay as they are, on the day of the sale.
 */
export function returnPoints(returns) {
  const out = [];
  (returns || []).forEach(r => {
    const a = r.adjust;
    if (!a || !a.sold_at) return;
    const sold = new Date(a.sold_at);
    const given = new Date(r.created_at);
    if (Number.isNaN(sold.getTime()) || iso(sold) === iso(given)) return;
    const point = (kind, when, sign) => {
      const p = { id: `return-${kind}-${r.id}`, t: when.getTime(), isReturn: true };
      ['rev', 'profit', 'screws', 'listed', 'cash', 'upi'].forEach(k => { p[k] = sign * Math.round((Number(a[k]) || 0) * 100) / 100 || 0; });
      return p;
    };
    out.push(point('sale', sold, 1), point('refund', given, -1));
  });
  return out;
}

const DAY_MS = 24 * 60 * 60 * 1000;
const iso = (d) => d.toLocaleDateString('en-CA');
const atMidnight = (isoDate) => new Date(`${isoDate}T00:00:00`);
const addDays = (d, n) => { const x = new Date(d); x.setDate(x.getDate() + n); return x; };
const shortWeekday = (d) => d.toLocaleDateString('en-US', { weekday: 'short' }).toUpperCase();
const shortDate = (d) => `${d.getDate()} ${d.toLocaleDateString('en-US', { month: 'short' }).toUpperCase()}`;

/** "6 PM" style label for an hour 0-23. */
export function hourLabel(h) {
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return `${h12} ${h < 12 ? 'AM' : 'PM'}`;
}
/** "6–7 PM" style label for the hour starting at h. */
export function hourRangeLabel(h) {
  const end = (h + 1) % 24;
  const sameHalf = (h < 12) === (end < 12) && end !== 0;
  const h12 = (x) => (x % 12 === 0 ? 12 : x % 12);
  return sameHalf ? `${h12(h)}–${h12(end)} ${h < 12 ? 'AM' : 'PM'}` : `${hourLabel(h)}–${hourLabel(end)}`;
}
/** Short axis label: 8a, 12p, 7p */
const hourTick = (h) => `${h % 12 === 0 ? 12 : h % 12}${h < 12 ? 'a' : 'p'}`;

/** Monday of the week that contains the given date (yyyy-mm-dd). */
export function weekStartOf(isoDate) {
  const d = atMidnight(isoDate);
  const back = (d.getDay() + 6) % 7;
  return iso(addDays(d, -back));
}

/**
 * What the date filter means as dates (yyyy-mm-dd):
 *  - start/end: the period the cards show (one day, or the range);
 *  - loadStart/loadEnd: what to read, which for a single day is that day's whole week
 *    (Monday to Sunday, never past today) so the "By day" chart can show the week around it.
 * "today" follows the clock, so a dashboard left open past midnight moves to the new day.
 */
export function resolveSelection(timeframe, customDate, startDate, endDate, now = new Date()) {
  const todayIso = now.toLocaleDateString('en-CA');
  if (timeframe === 'range') {
    let s = startDate || todayIso;
    let e = endDate || todayIso;
    if (s > e) [s, e] = [e, s];
    if (e > todayIso) e = todayIso;
    if (s > e) s = e;
    return { kind: 'range', start: s, end: e, loadStart: s, loadEnd: e, todayIso };
  }
  let day = timeframe === 'today' ? todayIso : (customDate || todayIso);
  if (day > todayIso) day = todayIso;
  const weekStart = weekStartOf(day);
  const sunday = new Date(`${weekStart}T00:00:00`);
  sunday.setDate(sunday.getDate() + 6);
  const weekEnd = sunday.toLocaleDateString('en-CA');
  return {
    kind: 'day', start: day, end: day, day, isToday: day === todayIso,
    weekStart, weekEnd, loadStart: weekStart, loadEnd: weekEnd < todayIso ? weekEnd : todayIso, todayIso,
  };
}

/** The day before a date (yyyy-mm-dd). */
export const previousDay = (isoDate) => iso(addDays(atMidnight(isoDate), -1));

/**
 * Revenue and profit of the chosen day beside the day before it. Today is still running, so it is
 * compared with yesterday up to the same time of day (otherwise every morning would look bad).
 * Null for a date range. `points` must include the day before.
 */
export function compareWithPreviousDay(points, sel, now = new Date()) {
  if (!sel || sel.kind !== 'day') return null;
  const start = atMidnight(sel.day);
  const prevStart = addDays(start, -1);
  const prevEnd = sel.isToday ? addDays(now, -1) : start;
  const sum = (from, to, key) => points.reduce((s, p) => (p.t >= from && p.t < to ? s + Math.round(p[key] * 100) : s), 0) / 100;
  const both = (key) => ({
    current: sum(start.getTime(), addDays(start, 1).getTime(), key),
    previous: sum(prevStart.getTime(), prevEnd.getTime(), key),
  });
  return { rev: both('rev'), profit: both('profit'), isToday: sel.isToday };
}

/**
 * One bar per hour. Shows 8 AM–9 PM by default and widens to any hour that has a sale,
 * so a sale at 7 AM or 10:30 PM is never hidden or counted under another hour.
 */
export function hourlyBuckets(points, metric) {
  const totals = new Array(24).fill(0);
  const has = new Array(24).fill(false);
  points.forEach(p => {
    const h = new Date(p.t).getHours();
    totals[h] += Math.round(p[metric] * 100);
    has[h] = true;
  });
  let first = 8;
  let last = 20;
  has.forEach((v, h) => { if (v) { first = Math.min(first, h); last = Math.max(last, h); } });
  const out = [];
  for (let h = first; h <= last; h++) {
    out.push({ key: `h${h}`, label: hourTick(h), fullLabel: hourRangeLabel(h), value: totals[h] / 100 });
  }
  return out;
}

/**
 * One bar per day from start to end (yyyy-mm-dd), or per week when the span is longer than
 * 31 days. Days after `todayIso` are marked as future (no bar).
 */
export function dailyBuckets(points, metric, startIso, endIso, todayIso, highlightIso) {
  const start = atMidnight(startIso);
  const end = atMidnight(endIso);
  const days = Math.round((end - start) / DAY_MS) + 1;
  const out = [];
  if (days <= 31) {
    const byDay = new Map();
    points.forEach(p => {
      const k = iso(new Date(p.t));
      byDay.set(k, (byDay.get(k) || 0) + Math.round(p[metric] * 100));
    });
    for (let i = 0; i < days; i++) {
      const d = addDays(start, i);
      const k = iso(d);
      out.push({
        key: k,
        label: days <= 7 ? shortWeekday(d) : (days <= 14 ? shortDate(d) : String(d.getDate())),
        fullLabel: d.toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' }),
        value: (byDay.get(k) || 0) / 100,
        future: Boolean(todayIso && k > todayIso),
        highlight: k === highlightIso,
      });
    }
    return out;
  }
  // Long spans: weeks starting on the first day of the range (the last one may be shorter)
  for (let s = 0; s < days; s += 7) {
    const from = addDays(start, s);
    const to = addDays(start, Math.min(s + 6, days - 1));
    const fromMs = from.getTime();
    const toMs = addDays(to, 1).getTime();
    let cents = 0;
    points.forEach(p => { if (p.t >= fromMs && p.t < toMs) cents += Math.round(p[metric] * 100); });
    out.push({
      key: iso(from),
      label: shortDate(from),
      fullLabel: `${from.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })} – ${to.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })}`,
      value: cents / 100,
    });
  }
  return out;
}

/** Short rupee label for chart bars: ₹850, ₹2.5k, ₹1.2L */
export function compactINR(n) {
  const v = Number(n) || 0;
  // One decimal, rounded DOWN, so a label never shows more than was sold (₹10,830 -> ₹10.8k)
  const short = (x) => (Math.floor(x * 10) / 10).toFixed(1).replace(/\.0$/, '');
  if (v >= 100000) return `₹${short(v / 100000)}L`;
  if (v >= 1000) return `₹${short(v / 1000)}k`;
  return `₹${Math.round(v)}`;
}
