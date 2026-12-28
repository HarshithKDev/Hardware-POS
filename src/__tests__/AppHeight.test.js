// The app is as tall as the visible screen, not as tall as the phone claims 100dvh is: otherwise
// the end of every page sat under the bottom menu and could not be scrolled to.
import { describe, it, expect, vi, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { watchAppHeight } from '../services/appHeight';

const shown = () => document.documentElement.style.getPropertyValue('--app-height');

describe('app height', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('follows the box pinned to the screen edges', () => {
    let height = 851;
    let resized;
    vi.stubGlobal('ResizeObserver', class {
      constructor(cb) { resized = cb; }
      observe() {}
      disconnect() {}
    });
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(() => ({ height }));
    const stop = watchAppHeight();
    expect(shown()).toBe('851px');
    height = 412; resized(); // turned sideways
    expect(shown()).toBe('412px');
    height = 0; resized(); // hidden: keep the last real height
    expect(shown()).toBe('412px');
    stop();
    expect(shown()).toBe('');
    vi.restoreAllMocks();
  });

  it('is what the app frame uses, and is started with the app', () => {
    expect(readFileSync('src/App.jsx', 'utf8')).toContain('h-[var(--app-height,100dvh)]');
    expect(readFileSync('src/main.jsx', 'utf8')).toContain('watchAppHeight();');
  });
});
