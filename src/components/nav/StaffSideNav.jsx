import { LayoutDashboard } from 'lucide-react';
import SideNavItem from './SideNavItem';
import { STAFF_ICONS } from './staffIcons';

/** Laptops: every screen this account can open, always in view, like the owner's side menu. */
export default function StaffSideNav({ tabs, activeTab, onSelect }) {
  return (
    <nav
      className="hidden md:flex flex-col gap-1 w-48 xl:w-56 shrink-0 px-3 py-4 overflow-y-auto rounded-lg border border-[var(--border-light)] bg-[var(--bg-secondary)] shadow-sm"
      aria-label="Staff screens"
    >
      {tabs.map(({ key, label }) => (
        <SideNavItem
          key={key}
          label={label}
          icon={STAFF_ICONS[key] || LayoutDashboard}
          isActive={activeTab === key}
          onClick={() => onSelect(key)}
        />
      ))}
    </nav>
  );
}
