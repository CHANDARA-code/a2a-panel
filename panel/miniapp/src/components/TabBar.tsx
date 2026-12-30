import type { TabId } from "../types";

export interface TabBarProps {
  active: TabId;
  pendingCount: number;
  onSelect: (tab: TabId) => void;
}

const TABS: { id: TabId; label: string; shape: string; mark?: string }[] = [
  {
    id: "overview",
    label: "Overview",
    shape: "M4 10.8 12 4l8 6.8V19a1.5 1.5 0 0 1-1.5 1.5h-13A1.5 1.5 0 0 1 4 19z",
    mark: "M10 20V15h4v5",
  },
  {
    id: "approvals",
    label: "Approvals",
    shape: "M12 3.5a8.5 8.5 0 1 1 0 17 8.5 8.5 0 0 1 0-17z",
    mark: "m8.3 12.2 2.6 2.6 4.9-5.2",
  },
  {
    id: "new",
    label: "New",
    shape: "M7 4h10a3 3 0 0 1 3 3v10a3 3 0 0 1-3 3H7a3 3 0 0 1-3-3V7a3 3 0 0 1 3-3z",
    mark: "M12 8.5v7M8.5 12h7",
  },
  {
    id: "sessions",
    label: "Sessions",
    shape: "M5.5 5h13A2.5 2.5 0 0 1 21 7.5v9a2.5 2.5 0 0 1-2.5 2.5h-13A2.5 2.5 0 0 1 3 16.5v-9A2.5 2.5 0 0 1 5.5 5z",
    mark: "m7.5 9.5 2.5 2.5-2.5 2.5M12.5 14.5h4",
  },
  {
    id: "usage",
    label: "Usage",
    shape: "M4 13.5h3.5V20H4zM10.25 4h3.5v16h-3.5zM16.5 9H20v11h-3.5z",
  },
];

export function TabBar({ active, pendingCount, onSelect }: TabBarProps) {
  return (
    <nav className="tab-bar" aria-label="Main navigation">
      {TABS.map(({ id, label, shape, mark }) => (
        <button
          key={id}
          type="button"
          className={`tab-btn ${id === active ? "tab-active" : ""}`}
          aria-current={id === active ? "page" : undefined}
          onClick={() => onSelect(id)}
        >
          <span className="tab-icon">
            <svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true">
              <path className="tab-shape" d={shape} />
              {mark ? <path className="tab-mark" d={mark} /> : null}
            </svg>
          </span>
          <span className="tab-label">{label}</span>
          {id === "approvals" && pendingCount > 0 ? (
            <span className="tab-badge" aria-label={`${pendingCount} pending`}>
              {pendingCount > 99 ? "99+" : pendingCount}
            </span>
          ) : null}
        </button>
      ))}
    </nav>
  );
}
