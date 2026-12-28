/**
 * Keeps --app-height equal to the height of the visible screen.
 *
 * Some Android phones report 100dvh taller than the screen in the installed app (by the height of
 * the address bar it does not have). The app then reached below the screen, and the end of every
 * page stayed out of reach under the bottom menu. This measures an invisible box pinned to the top
 * and bottom of the screen, the same edges the bottom menu is pinned to, so the two always agree.
 */
export function watchAppHeight() {
  if (typeof ResizeObserver === 'undefined') return () => {}; // the CSS falls back to 100dvh
  const probe = document.createElement('div');
  probe.setAttribute('aria-hidden', 'true');
  probe.style.cssText = 'position:fixed;top:0;bottom:0;left:0;width:0;visibility:hidden;pointer-events:none';
  document.body.appendChild(probe);

  const update = () => {
    const height = probe.getBoundingClientRect().height;
    if (height > 0) document.documentElement.style.setProperty('--app-height', `${height}px`);
  };
  update();
  const observer = new ResizeObserver(update);
  observer.observe(probe);
  return () => {
    observer.disconnect();
    probe.remove();
    document.documentElement.style.removeProperty('--app-height');
  };
}
