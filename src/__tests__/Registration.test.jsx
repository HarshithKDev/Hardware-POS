import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';

const h = vi.hoisted(() => ({ signUp: vi.fn(), signIn: vi.fn(), insert: vi.fn(), find: vi.fn(), update: vi.fn() }));
vi.mock('../supabaseClient', () => ({
  supabase: {
    auth: { signUp: h.signUp, signInWithPassword: h.signIn },
    from: () => ({
      insert: (rows) => ({ select: () => h.insert(rows) }),
      select: () => ({ ilike: () => ({ maybeSingle: h.find }) }),
      update: (row) => ({ eq: (_c, id) => h.update(row, id) }),
    }),
  },
}));
vi.mock('../services/authSession', () => ({ setAuthPersistence: vi.fn() }));

import EntryFlow from '../EntryFlow';
import { forgetPreviousShop } from '../services/shopSwitch';
import { flushPendingBillPatches, getPendingBillPatchCount } from '../services/billFinalize';

const onSetupComplete = vi.fn();
const show = () => {
  render(<EntryFlow isSetupNeeded onSetupComplete={onSetupComplete} onLoginSuccess={vi.fn()} />);
  expect(screen.getByText('Owner Login')).toBeInTheDocument(); // login first, even on a new device
};
const openForm = () => {
  show();
  fireEvent.click(screen.getByText('New shop? Register here'));
  const form = screen.getByText('Register My Shop').closest('form');
  const inputs = [...form.querySelectorAll('input:not([type=file])')];
  ['My Shop', 'Owner', 'owner@example.com', 'secret1', 'secret1']
    .forEach((value, i) => fireEvent.change(inputs[i], { target: { value } }));
  return form;
};
const logIn = () => {
  show();
  fireEvent.change(screen.getByPlaceholderText('you@example.com'), { target: { value: 'owner@example.com' } });
  fireEvent.change(screen.getByPlaceholderText('Password'), { target: { value: 'secret1' } });
  fireEvent.click(screen.getByText('Log In'));
};

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  vi.clearAllMocks();
  h.signUp.mockResolvedValue({ data: { session: {} }, error: null });
  h.signIn.mockResolvedValue({ data: { user: { user_metadata: {} } }, error: null });
  h.insert.mockResolvedValue({ data: [{ id: 's1' }], error: null });
  h.find.mockResolvedValue({ data: null, error: null });
  h.update.mockResolvedValue({ error: null });
});

describe('registering a shop', () => {
  it('registers a new shop and opens it', async () => {
    fireEvent.submit(openForm());
    await waitFor(() => expect(onSetupComplete).toHaveBeenCalledWith({ id: 's1' }));
    expect(h.insert.mock.calls[0][0][0]).toMatchObject({ shop_name: 'My Shop', admin_email: 'owner@example.com' });
    expect(localStorage.getItem('shop_id')).toBe('s1');
  });

  it('asks to confirm the email first when Supabase wants that, and saves nothing yet', async () => {
    h.signUp.mockResolvedValue({ data: { session: null }, error: null });
    h.signIn.mockResolvedValue({ data: {}, error: { message: 'Email not confirmed' } });
    fireEvent.submit(openForm());
    await screen.findByText(/Open the link sent to this email/);
    expect(screen.getByText('Owner Login')).toBeInTheDocument();
    expect(h.insert).not.toHaveBeenCalled();
    expect(h.signUp.mock.calls[0][0].options.data.new_shop.shop_name).toBe('My Shop');
  });

  it('creates the shop at the first login after the email is confirmed', async () => {
    h.signIn.mockResolvedValue({ data: { user: { user_metadata: { new_shop: { shop_name: 'My Shop', owner_name: 'Owner' } } } }, error: null });
    logIn();
    await waitFor(() => expect(onSetupComplete).toHaveBeenCalledWith({ id: 's1' }));
    expect(h.insert.mock.calls[0][0][0]).toMatchObject({ shop_name: 'My Shop', admin_email: 'owner@example.com' });
  });

  it('opens the existing shop at login and never makes a second one', async () => {
    h.find.mockResolvedValue({ data: { id: 'old' }, error: null });
    logIn();
    await waitFor(() => expect(onSetupComplete).toHaveBeenCalledWith({ id: 'old' }));
    expect(h.insert).not.toHaveBeenCalled();
  });

  it('offers the form to a login that has no shop', async () => {
    logIn();
    await screen.findByText(/This email has no shop yet/);
    expect(screen.getByText('Register My Shop')).toBeInTheDocument();
  });

  it('shows plain words when the email has a shop or the database refuses', async () => {
    h.insert.mockResolvedValue({ data: null, error: { code: '23505', message: 'duplicate key' } });
    const form = openForm();
    fireEvent.submit(form);
    await screen.findByText(/already has a shop/);
    h.insert.mockResolvedValue({ data: null, error: { code: '42501', message: 'permission denied for table shop_settings' } });
    fireEvent.submit(form);
    await screen.findByText(/could not be saved/);
    expect(screen.queryByText(/permission denied/)).toBeNull();
  });
});

describe('two shops on one device', () => {
  it('drops leftovers of the earlier shop, but keeps each shop\'s own storage', () => {
    forgetPreviousShop('a');
    localStorage.setItem('pos_cart_checkout', '[1]');
    localStorage.setItem('owner_name', 'A owner');
    localStorage.setItem('pos_cart_a_checkout', '[2]');
    forgetPreviousShop('a');
    expect(localStorage.getItem('pos_cart_checkout')).toBe('[1]'); // same shop: untouched
    forgetPreviousShop('b');
    expect(localStorage.getItem('pos_cart_checkout')).toBeNull();
    expect(localStorage.getItem('owner_name')).toBeNull();
    expect(localStorage.getItem('pos_cart_a_checkout')).toBe('[2]');
  });

  it('keeps unsent payment details until their own shop is open again', async () => {
    localStorage.setItem('pos_pending_bill_patches', JSON.stringify([{ billId: 'b1', shopId: 'a', updatePayload: { cash_amount: 5 } }]));
    localStorage.setItem('shop_id', 'b');
    await flushPendingBillPatches();
    expect(h.update).not.toHaveBeenCalled();
    expect(getPendingBillPatchCount()).toBe(1);
    localStorage.setItem('shop_id', 'a');
    await flushPendingBillPatches();
    expect(h.update).toHaveBeenCalledWith({ cash_amount: 5 }, 'b1');
    expect(getPendingBillPatchCount()).toBe(0);
  });
});
