import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';

const h = vi.hoisted(() => ({ rpc: vi.fn(), signUp: vi.fn(), signIn: vi.fn(), insert: vi.fn() }));
vi.mock('../supabaseClient', () => ({
  supabase: {
    rpc: h.rpc,
    auth: { signUp: h.signUp, signInWithPassword: h.signIn },
    from: () => ({ insert: (rows) => ({ select: () => h.insert(rows) }) }),
  },
}));
vi.mock('../services/authSession', () => ({ setAuthPersistence: vi.fn() }));

import EntryFlow from '../EntryFlow';

const onSetupComplete = vi.fn();
const openForm = () => {
  render(<EntryFlow isSetupNeeded onSetupComplete={onSetupComplete} onLoginSuccess={vi.fn()} />);
  expect(screen.getByText('Owner Login')).toBeInTheDocument(); // login first, even on a new device
  fireEvent.click(screen.getByText(/Register instead/));
  const form = screen.getByText('Register My Shop').closest('form');
  const inputs = [...form.querySelectorAll('input:not([type=file])')];
  ['My Shop', 'Owner', 'owner@example.com', 'secret1', 'secret1']
    .forEach((value, i) => fireEvent.change(inputs[i], { target: { value } }));
  return form;
};

beforeEach(() => {
  localStorage.clear();
  vi.clearAllMocks();
  h.rpc.mockResolvedValue({ data: null, error: { message: 'no function' } });
  h.signUp.mockResolvedValue({ data: { session: {} }, error: null });
  h.signIn.mockResolvedValue({ error: null });
  h.insert.mockResolvedValue({ data: [{ id: 's1' }], error: null });
});

describe('registering a shop', () => {
  it('registers a new shop', async () => {
    fireEvent.submit(openForm());
    await waitFor(() => expect(onSetupComplete).toHaveBeenCalledWith({ id: 's1' }));
    expect(h.signIn).not.toHaveBeenCalled();
  });

  it('creates no login when the system already has a shop', async () => {
    const form = openForm();
    h.rpc.mockResolvedValue({ data: false });
    fireEvent.submit(form);
    await screen.findByText(/already has a shop/);
    expect(screen.getByText('Owner Login')).toBeInTheDocument();
    expect(h.signUp).not.toHaveBeenCalled();
  });

  it('does not try to save the shop while the email is unconfirmed', async () => {
    h.signUp.mockResolvedValue({ data: { session: null }, error: null });
    h.signIn.mockResolvedValue({ error: { message: 'Email not confirmed' } });
    fireEvent.submit(openForm());
    await screen.findByText(/not registered yet/);
    expect(h.insert).not.toHaveBeenCalled();
  });

  it('shows plain words when the database refuses', async () => {
    h.insert.mockResolvedValue({ data: null, error: { code: '42501', message: 'permission denied for table shop_settings' } });
    fireEvent.submit(openForm());
    await screen.findByText(/cannot be registered here/);
    expect(screen.queryByText(/permission denied/)).toBeNull();
  });
});
