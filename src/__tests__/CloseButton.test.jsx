import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import { CloseButton, Modal } from '../components/ui';

afterEach(cleanup);

describe('close button', () => {
  it('is the red box with a white X in every pop-up', () => {
    const onClose = vi.fn();
    render(<Modal title="Any pop-up" onClose={onClose}>text</Modal>);
    const button = screen.getByRole('button', { name: 'Close' });
    expect(button.className).toContain('bg-[var(--color-error-solid)]');
    expect(button.className).toContain('text-[var(--text-on-solid)]');
    fireEvent.click(button);
    expect(onClose).toHaveBeenCalledTimes(1);
  });
  it('keeps its own position when placed in a corner', () => {
    render(<CloseButton label="Close camera" className="absolute top-1" />);
    expect(screen.getByRole('button', { name: 'Close camera' }).className).not.toMatch(/(^|\s)relative(\s|$)/);
  });
});
