import { LogOut } from 'lucide-react';
import { requestSignOut } from '../../services/signOutRequest';

/** Phones: the last tile of the More menu. Asks before signing out, like the button in the laptop's top bar. */
export default function SignOutTile({ onPress }) {
  return (
    <button
      type="button"
      onClick={() => { onPress?.(); requestSignOut(); }}
      className="flex flex-col items-center justify-center gap-2 min-h-[84px] px-2 py-3 rounded-lg border border-[var(--border-medium)] bg-[var(--bg-tertiary)] text-center text-sm font-semibold leading-tight text-[var(--color-error)] transition-colors hover:bg-[var(--bg-hover)]"
    >
      <LogOut size={22} strokeWidth={2} aria-hidden="true" />
      <span>Sign Out</span>
    </button>
  );
}
