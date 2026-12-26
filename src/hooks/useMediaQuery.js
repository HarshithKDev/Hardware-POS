import { useEffect, useState } from 'react';

/**
 * True while the CSS media query matches (e.g. '(max-width: 1023px)' for phones).
 * Returns false where matchMedia is unavailable (tests, very old browsers), so the
 * desktop layout is the fallback.
 */
export function useMediaQuery(query) {
  const get = () => (typeof window !== 'undefined' && typeof window.matchMedia === 'function' ? window.matchMedia(query).matches : false);
  const [matches, setMatches] = useState(get);
  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return undefined;
    const mql = window.matchMedia(query);
    const onChange = () => setMatches(mql.matches);
    onChange();
    mql.addEventListener ? mql.addEventListener('change', onChange) : mql.addListener(onChange);
    return () => { mql.removeEventListener ? mql.removeEventListener('change', onChange) : mql.removeListener(onChange); };
  }, [query]);
  return matches;
}

/** Phone or tablet layout (below the md breakpoint, which this app sets at 1024px). */
export const usePhoneLayout = () => useMediaQuery('(max-width: 1023px)');

/** Phone layout wide enough for two columns of cards (same condition as the tablet: class variant). */
export const useTwoColumnCards = () => useMediaQuery('(min-width: 700px) and (max-width: 1023px)');

/** [a, b, c] -> [[a, b], [c]]: rows of two for a scrolling list that shows cards side by side. */
export const inPairs = (list) => {
  const rows = [];
  for (let i = 0; i < list.length; i += 2) rows.push(list.slice(i, i + 2));
  return rows;
};
