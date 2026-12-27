const daysIn = (result) => [...new Set((result?.data?.pages || []).flatMap(page => page.days))];

/**
 * Stepping through the days that have activity (from useActiveDays), one at a time.
 * On screen, right / Next is older and left / Previous is newer, as on every list. Also works from a picked date with no activity.
 *  dates: newest first · goTo(index): shows dates[index]
 */
export function useDayStepper({ currentDay, dates, hasMore, loadMore, goTo }) {
  // The days are loaded newest first: a date picked far back may be before all of them
  const loadUntil = async (reached) => {
    let list = dates;
    let more = hasMore;
    while (!reached(list) && more) {
      const result = await loadMore();
      const next = daysIn(result);
      more = Boolean(result?.hasNextPage) && next.length > list.length;
      if (next.length > list.length) list = next;
    }
    return list;
  };

  return {
    hasOlder: hasMore ? dates.length > 0 : dates.some(d => d < currentDay),
    hasNewer: dates.some(d => d > currentDay),
    goOlder: async () => {
      const list = await loadUntil(l => l.some(d => d < currentDay));
      const index = list.findIndex(d => d < currentDay);
      if (index >= 0) goTo(index);
    },
    goNewer: async () => {
      const list = await loadUntil(l => l.some(d => d <= currentDay));
      const index = list.filter(d => d > currentDay).length - 1;
      if (index >= 0) goTo(index);
    },
  };
}
