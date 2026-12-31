import { useState } from 'react';
import { supabase } from './supabaseClient';
import { Button, Input } from './components/ui';

/** Shown when the app is opened from the "reset password" email. */
export default function ResetPassword({ onDone }) {
  const [password, setPassword] = useState('');
  const [repeat, setRepeat] = useState('');
  const [error, setError] = useState('');
  const [isSaving, setIsSaving] = useState(false);

  const save = async (e) => {
    e.preventDefault();
    if (password.length < 6) return setError('Password must be at least 6 characters.');
    if (password !== password.trim()) return setError('The password starts or ends with a space. Remove the space.');
    if (password !== repeat) return setError('Passwords do not match.');
    setError('');
    setIsSaving(true);
    try {
      const { error: saveError } = await supabase.auth.updateUser({ password });
      if (saveError) throw saveError;
      await onDone('Password changed. Log in with the new password.');
    } catch (err) {
      setError(/session/i.test(err.message || '') ? 'This link has expired. Go back and ask for a new one.' : err.message);
      setIsSaving(false);
    }
  };

  return (
    <div className="min-h-[100vh] supports-[height:100dvh]:min-h-[100dvh] flex flex-col items-center justify-center p-4 bg-[var(--bg-primary)]">
      <form onSubmit={save} className="w-full max-w-sm p-6 md:p-8 rounded-lg border border-[var(--border-light)] shadow-2xl bg-[var(--bg-secondary)] flex flex-col gap-4">
        <div>
          <h1 className="text-2xl font-semibold mb-1 text-[var(--text-primary)]">New Password</h1>
          <p className="text-sm text-[var(--text-secondary)]">Choose a new password for the owner login.</p>
        </div>
        <Input id="new-owner-password" label="New Password" type="password" autoComplete="new-password" autoFocus value={password} onChange={(e) => setPassword(e.target.value)} />
        <Input id="repeat-owner-password" label="Repeat Password" type="password" autoComplete="new-password" value={repeat} onChange={(e) => setRepeat(e.target.value)} />
        {error && <p role="alert" className="text-sm font-semibold text-[var(--color-error)]">{error}</p>}
        <Button type="submit" variant="primary" size="lg" fullWidth loading={isSaving}>Save Password</Button>
        <Button variant="ghost" fullWidth disabled={isSaving} onClick={() => onDone('')}>Back to Login</Button>
      </form>
    </div>
  );
}
