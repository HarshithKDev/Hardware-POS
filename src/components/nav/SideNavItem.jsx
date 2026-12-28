/** One screen in the side menu (owner and staff). */
export default function SideNavItem({ label, icon: Icon, isActive, onClick }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`relative overflow-hidden text-left pl-3.5 pr-2.5 py-3 md:py-2 my-0.5 rounded-lg text-sm flex items-center gap-2.5 md:gap-3 transition-all duration-200 shrink-0 ${
        isActive 
          ? 'bg-[var(--bg-tertiary)] text-[var(--color-accent)] font-semibold shadow-sm' 
          : 'text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]'
      }`}
      aria-current={isActive ? 'page' : undefined}
    >
      {isActive && (
        <div className="absolute left-0 top-0 bottom-0 w-1 bg-[var(--color-accent-solid)]" />
      )}
      <Icon size={18} className={isActive ? 'text-[var(--color-accent)]' : 'text-[var(--text-tertiary)]'} />
      <span title={String(label ?? '')} className="truncate">{label}</span>
    </button>
  );
}
