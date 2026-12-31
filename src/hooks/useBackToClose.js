import { useEffect, useRef } from 'react';

/**
 * The phone's Back button (and the browser's) closes the top pop-up instead of leaving the page.
 *
 * While any pop-up is open, one extra history entry for the same page sits on top. Back uses up
 * that entry, and we close the newest pop-up. When the last one closes some other way, the entry is
 * taken off again, so Back never needs an extra press.
 */
const open = []; // pop-ups in the order they opened; each is a ref to its close function
let timer = null;
let steppingBack = false; // we asked for the next Back ourselves

const hasEntry = () => Boolean(window.history.state?.popup);

// Runs a moment later, so closing one pop-up and opening the next, or closing the menu and moving to
// another page, count as one step.
function settle() {
  clearTimeout(timer);
  timer = setTimeout(() => {
    if (open.length > 0 && !hasEntry()) window.history.pushState({ ...window.history.state, popup: true }, '');
    else if (open.length === 0 && hasEntry()) { steppingBack = true; window.history.back(); }
  }, 0);
}

function onBack() {
  // Landed on an old extra entry with nothing open: settle() steps past it
  if (steppingBack) steppingBack = false;
  else if (open.length > 0 && !hasEntry()) open[open.length - 1].current?.();
  settle();
}

export function useBackToClose(isOpen, onClose) {
  const closeRef = useRef(onClose);
  useEffect(() => { closeRef.current = onClose; });
  useEffect(() => {
    if (!isOpen) return undefined;
    window.addEventListener('popstate', onBack); // the same listener is only ever added once
    open.push(closeRef);
    settle();
    return () => {
      open.splice(open.indexOf(closeRef), 1);
      settle();
    };
  }, [isOpen]);
}
