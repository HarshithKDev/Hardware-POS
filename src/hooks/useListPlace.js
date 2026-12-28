import { useCallback, useLayoutEffect, useRef } from 'react';

// The list itself, plus any box inside it that scrolls on its own (laptops): data-list-scroll
const scrollersOf = (root) => (root ? [root, ...root.querySelectorAll('[data-list-scroll]')] : []);

/**
 * Keeps your place in a list while a bill (or similar) is open in its place, so Back returns to
 * the same row and not to the top.
 *  isOpen: true while the details are shown instead of the list
 * Put listRef on the list's outermost element and call remember() just before opening the details.
 */
export function useListPlace(isOpen) {
  const listRef = useRef(null);
  const placeRef = useRef(null);

  const remember = useCallback(() => {
    placeRef.current = scrollersOf(listRef.current).map(el => el.scrollTop);
  }, []);

  useLayoutEffect(() => {
    if (isOpen || !placeRef.current) return;
    const place = placeRef.current;
    placeRef.current = null;
    scrollersOf(listRef.current).forEach((el, i) => { el.scrollTop = place[i] || 0; });
  }, [isOpen]);

  return { listRef, remember };
}
