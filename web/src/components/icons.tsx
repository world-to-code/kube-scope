import type { SVGProps } from "react";

type P = SVGProps<SVGSVGElement>;
const base = (p: P): P => ({
  width: 16,
  height: 16,
  viewBox: "0 0 16 16",
  fill: "none",
  stroke: "currentColor",
  strokeWidth: 1.5,
  strokeLinecap: "round",
  strokeLinejoin: "round",
  "aria-hidden": true,
  ...p,
});

export const SunIcon = (p: P) => (
  <svg {...base(p)}>
    <circle cx="8" cy="8" r="3" />
    <path d="M8 1.5v1.5M8 13v1.5M1.5 8H3M13 8h1.5M3.4 3.4l1 1M11.6 11.6l1 1M3.4 12.6l1-1M11.6 4.4l1-1" />
  </svg>
);
export const MoonIcon = (p: P) => (
  <svg {...base(p)}>
    <path d="M13.5 9.5A5.5 5.5 0 0 1 6.5 2.5a5.5 5.5 0 1 0 7 7Z" />
  </svg>
);
export const MonitorIcon = (p: P) => (
  <svg {...base(p)}>
    <rect x="2" y="2.5" width="12" height="8.5" rx="1.5" />
    <path d="M6 14h4M8 11v3" />
  </svg>
);
export const CheckIcon = (p: P) => (
  <svg {...base(p)}>
    <path d="m3.5 8.5 3 3 6-7" />
  </svg>
);
export const CloseIcon = (p: P) => (
  <svg {...base(p)}>
    <path d="m4 4 8 8M12 4l-8 8" />
  </svg>
);
export const SearchIcon = (p: P) => (
  <svg {...base(p)}>
    <circle cx="7" cy="7" r="4.25" />
    <path d="m10.2 10.2 3.3 3.3" />
  </svg>
);
export const RefreshIcon = (p: P) => (
  <svg {...base(p)}>
    <path d="M13.5 8a5.5 5.5 0 1 1-1.6-3.9M13.5 2.5v2.2h-2.2" />
  </svg>
);
/** 시계를 거꾸로 감는 모양: "이 시각으로 이동" */
export const RewindIcon = (p: P) => (
  <svg {...base(p)}>
    <path d="M2.5 8a5.5 5.5 0 1 0 1.6-3.9M2.5 2.5v2.2h2.2" />
    <path d="M8 5v3.2l2 1.3" />
  </svg>
);
export const ChevronRightIcon = (p: P) => (
  <svg {...base(p)}>
    <path d="m6 3.5 4.5 4.5L6 12.5" />
  </svg>
);
export const ArrowRightIcon = (p: P) => (
  <svg {...base(p)}>
    <path d="M2.5 8h11M9.5 4l4 4-4 4" />
  </svg>
);
export const FitIcon = (p: P) => (
  <svg {...base(p)}>
    <path d="M2.5 6V2.5H6M10 2.5h3.5V6M13.5 10v3.5H10M6 13.5H2.5V10" />
  </svg>
);
export const WarnIcon = (p: P) => (
  <svg {...base(p)}>
    <path d="M8 2 14.5 13.5h-13L8 2Z" />
    <path d="M8 6.5v3.2M8 11.6v.1" />
  </svg>
);
export const InfoIcon = (p: P) => (
  <svg {...base(p)}>
    <circle cx="8" cy="8" r="6" />
    <path d="M8 7.2v3.6M8 5.1v.1" />
  </svg>
);
export const MenuIcon = (p: P) => (
  <svg {...base(p)}>
    <path d="M2.5 4h11M2.5 8h11M2.5 12h11" />
  </svg>
);
export const ListIcon = (p: P) => (
  <svg {...base(p)}>
    <path d="M6 4h7.5M6 8h7.5M6 12h7.5M2.5 4h.01M2.5 8h.01M2.5 12h.01" />
  </svg>
);
export const PanelIcon = (p: P) => (
  <svg {...base(p)}>
    <rect x="2" y="2.5" width="12" height="11" rx="1.5" />
    <path d="M10 2.5v11" />
  </svg>
);

export const OverviewIcon = (p: P) => (
  <svg {...base(p)}>
    <path d="M2 9.5h3l2-5 3 8 1.5-3H14" />
  </svg>
);
export const GraphIcon = (p: P) => (
  <svg {...base(p)}>
    <rect x="1.5" y="6" width="4" height="4" rx="1" />
    <rect x="10.5" y="2" width="4" height="4" rx="1" />
    <rect x="10.5" y="10" width="4" height="4" rx="1" />
    <path d="M5.5 8h2.2M7.7 8V4h2.8M7.7 8v4h2.8" />
  </svg>
);
export const ChangesIcon = (p: P) => (
  <svg {...base(p)}>
    <path d="M2.5 5h9M9 2.5 11.5 5 9 7.5M13.5 11h-9M7 8.5 4.5 11 7 13.5" />
  </svg>
);
export const EventsIcon = (p: P) => (
  <svg {...base(p)}>
    <path d="M4 6.5a4 4 0 0 1 8 0c0 3 1.5 4 1.5 4h-11s1.5-1 1.5-4ZM6.5 13a1.6 1.6 0 0 0 3 0" />
  </svg>
);
export const WorkloadIcon = (p: P) => (
  <svg {...base(p)}>
    <path d="m8 2 6 3-6 3-6-3 6-3ZM2 8l6 3 6-3M2 11l6 3 6-3" />
  </svg>
);
/** 로그 화면처럼 왼쪽에 레벨 막대가 있는 줄. 터미널 모양은 exec 와 헷갈려서 쓰지 않는다. */
export const FileIcon = (p: P) => (
  <svg {...base(p)}>
    <path d="M4 1.5h5l3 3v10H4v-13ZM9 1.5v3h3M6 8h4M6 10.5h4" />
  </svg>
);
export const ChevronLeftIcon = (p: P) => (
  <svg {...base(p)}>
    <path d="M10 3.5 5.5 8l4.5 4.5" />
  </svg>
);
export const ChevronDownIcon = (p: P) => (
  <svg {...base(p)}>
    <path d="m3.5 6 4.5 4.5L12.5 6" />
  </svg>
);

export const NetworkIcon = (p: P) => (
  <svg {...base(p)}>
    <circle cx="8" cy="8" r="6" />
    <path d="M2 8h12M8 2c2 2 2 10 0 12M8 2c-2 2-2 10 0 12" />
  </svg>
);
export const ConfigIcon = (p: P) => (
  <svg {...base(p)}>
    <path d="M2.5 4.5h7M12.5 4.5h1M2.5 11.5h1M6.5 11.5h7" />
    <circle cx="11" cy="4.5" r="1.5" />
    <circle cx="5" cy="11.5" r="1.5" />
  </svg>
);
export const StorageIcon = (p: P) => (
  <svg {...base(p)}>
    <ellipse cx="8" cy="4" rx="5.5" ry="2" />
    <path d="M2.5 4v8c0 1.1 2.5 2 5.5 2s5.5-.9 5.5-2V4M2.5 8c0 1.1 2.5 2 5.5 2s5.5-.9 5.5-2" />
  </svg>
);
export const ClusterIcon = (p: P) => (
  <svg {...base(p)}>
    <rect x="2" y="2.5" width="12" height="4.5" rx="1" />
    <rect x="2" y="9" width="12" height="4.5" rx="1" />
    <path d="M4.5 4.75h.01M4.5 11.25h.01" />
  </svg>
);
export const SortIcon = ({ dir, ...p }: P & { dir: "asc" | "desc" | null }) => (
  <svg {...base(p)}>
    <path d="m5 6.5 3-3 3 3" opacity={dir === "desc" ? 0.25 : 1} />
    <path d="m5 9.5 3 3 3-3" opacity={dir === "asc" ? 0.25 : 1} />
  </svg>
);
export const PlayIcon = (p: P) => (
  <svg {...base(p)}>
    <path d="M4.5 3v10l8.5-5z" fill="currentColor" />
  </svg>
);
export const PauseIcon = (p: P) => (
  <svg {...base(p)}>
    <path d="M5 3.5v9M11 3.5v9" strokeWidth={2.2} />
  </svg>
);
export const StepBackIcon = (p: P) => (
  <svg {...base(p)}>
    <path d="M4 3.5v9" />
    <path d="M12.5 3.5 6.5 8l6 4.5z" fill="currentColor" />
  </svg>
);
export const StepForwardIcon = (p: P) => (
  <svg {...base(p)}>
    <path d="M12 3.5v9" />
    <path d="M3.5 3.5 9.5 8l-6 4.5z" fill="currentColor" />
  </svg>
);
/** 필름 한 칸: "재연" */
export const ReplayIcon = (p: P) => (
  <svg {...base(p)}>
    <rect x="2" y="3" width="12" height="10" rx="1.5" />
    <path d="M7 6v4l3.2-2z" fill="currentColor" />
  </svg>
);
/** 위로 뻗는 화살표 묶음: "배포 기록" */
export const RolloutIcon = (p: P) => (
  <svg {...base(p)}>
    <path d="M8 13V3.5M4.5 6.5 8 3l3.5 3.5M3 13h10" />
  </svg>
);
export const PullRequestIcon = (p: P) => (
  <svg {...base(p)}>
    <circle cx="4.5" cy="3.5" r="1.5" />
    <circle cx="4.5" cy="12.5" r="1.5" />
    <circle cx="11.5" cy="12.5" r="1.5" />
    <path d="M4.5 5v6M11.5 11V6.5a2 2 0 0 0-2-2H7M8.5 3 7 4.5 8.5 6" />
  </svg>
);
export const IncidentIcon = (p: P) => (
  <svg {...base(p)}>
    <path d="M9 2 4 9h4l-1 5 5-7H8l1-5Z" />
  </svg>
);
export const ShieldIcon = (p: P) => (
  <svg {...base(p)}>
    <path d="M8 1.8 13 3.6v4c0 3.1-2 5.4-5 6.6-3-1.2-5-3.5-5-6.6v-4z" />
    <path d="m5.8 7.9 1.6 1.6 2.9-3.1" />
  </svg>
);
/** 보안 관제: 느낌표가 있는 방패 */
export const ShieldAlertIcon = (p: P) => (
  <svg {...base(p)}>
    <path d="M8 1.8 13 3.6v4c0 3.1-2 5.4-5 6.6-3-1.2-5-3.5-5-6.6v-4z" />
    <path d="M8 4.9v3.4M8 10.4v.1" />
  </svg>
);
export const CoinIcon = (p: P) => (
  <svg {...base(p)}>
    <ellipse cx="8" cy="4.5" rx="5" ry="2.2" />
    <path d="M3 4.5v3.5c0 1.2 2.2 2.2 5 2.2s5-1 5-2.2V4.5M3 8v3.5c0 1.2 2.2 2.2 5 2.2s5-1 5-2.2V8" />
  </svg>
);
export const TerminalIcon = (p: P) => (
  <svg {...base(p)}>
    <rect x="1.8" y="2.5" width="12.4" height="11" rx="1.5" />
    <path d="m4.5 6.3 2 1.7-2 1.7M8 10h3.5" />
  </svg>
);
export const GearsIcon = (p: P) => (
  <svg {...base(p)}>
    <path d="M2 2.5h5v5H2zM9 8.5h5v5H9zM7 5h4.5v3.5M4.5 7.5V11H9" />
  </svg>
);
export const GearIcon = (p: P) => (
  <svg {...base(p)}>
    <circle cx="8" cy="8" r="2.1" />
    <path d="M8 1.6v1.7M8 12.7v1.7M1.6 8h1.7M12.7 8h1.7M3.5 3.5l1.2 1.2M11.3 11.3l1.2 1.2M12.5 3.5l-1.2 1.2M4.7 11.3l-1.2 1.2" />
  </svg>
);
export const MaximizeIcon = (p: P) => (
  <svg {...base(p)}>
    <path d="M9.5 2.5h4v4M13.5 2.5 9 7M6.5 13.5h-4v-4M2.5 13.5 7 9" />
  </svg>
);
export const MinimizeIcon = (p: P) => (
  <svg {...base(p)}>
    <path d="M13.5 6.5h-4v-4M9.5 6.5 14 2M2.5 9.5h4v4M6.5 9.5 2 14" />
  </svg>
);
export const LinkIcon = (p: P) => (
  <svg {...base(p)}>
    <path d="M6.8 9.2a2.6 2.6 0 0 0 3.7 0l2.2-2.2a2.6 2.6 0 0 0-3.7-3.7l-.9.9M9.2 6.8a2.6 2.6 0 0 0-3.7 0L3.3 9a2.6 2.6 0 0 0 3.7 3.7l.9-.9" />
  </svg>
);
export const KeyIcon = (p: P) => (
  <svg {...base(p)}>
    <circle cx="5.2" cy="10.8" r="2.9" />
    <path d="M7.3 8.7 13.5 2.5M10.6 5.4l2 2" />
  </svg>
);
export const BellIcon = (p: P) => (
  <svg {...base(p)}>
    <path d="M4 11.5V7a4 4 0 0 1 8 0v4.5l1.2 1.3H2.8z" />
    <path d="M6.5 14.2a1.6 1.6 0 0 0 3 0" />
  </svg>
);
export const PlusIcon = (p: P) => (
  <svg {...base(p)}>
    <path d="M8 3v10M3 8h10" />
  </svg>
);
export const HashIcon = (p: P) => (
  <svg {...base(p)}>
    <path d="M6.2 2.5 5 13.5M11 2.5l-1.2 11M2.8 5.8h10.6M2.6 10.2h10.6" />
  </svg>
);
export const InboxIcon = (p: P) => (
  <svg {...base(p)}>
    <path d="M2 9.2 3.8 3h8.4L14 9.2V13H2z" />
    <path d="M2 9.2h3.6l.9 1.6h3l.9-1.6H14" />
  </svg>
);
export const SendIcon = (p: P) => (
  <svg {...base(p)}>
    <path d="M8 13V3M3.5 7.5 8 3l4.5 4.5" />
  </svg>
);
export const BotIcon = (p: P) => (
  <svg {...base(p)}>
    <rect x="2.5" y="5" width="11" height="8" rx="2" />
    <path d="M8 5V2.5M6 9h.01M10 9h.01M6.5 11h3" />
  </svg>
);
/** 채널: 겹친 말풍선 두 개 (알림이 아니라 대화가 모이는 곳). */
export const ChatsIcon = (p: P) => (
  <svg {...base(p)}>
    <path d="M2 3.5A1.5 1.5 0 0 1 3.5 2h6A1.5 1.5 0 0 1 11 3.5v3.5A1.5 1.5 0 0 1 9.5 8.5H6L3.5 10.5V8.5A1.5 1.5 0 0 1 2 7z" />
    <path d="M11 5.5h1.5A1.5 1.5 0 0 1 14 7v3.5a1.5 1.5 0 0 1-1.5 1.5v2L10 12H7.5A1.5 1.5 0 0 1 6 10.5V10" />
  </svg>
);
export const UserIcon = (p: P) => (
  <svg {...base(p)}>
    <circle cx="8" cy="5.5" r="2.7" />
    <path d="M2.8 14a5.2 5.2 0 0 1 10.4 0" />
  </svg>
);
/** 감사 기록: 체크 표시가 있는 문서 */
export const AuditIcon = (p: P) => (
  <svg {...base(p)}>
    <path d="M4 1.8h5.5L12.5 4.8v9.4H4z" />
    <path d="M9.5 1.8v3h3M6 9.3l1.5 1.5L10.5 7.8" />
  </svg>
);
/** 통신: 두 곳 사이를 오가는 화살표 */
export const ReachIcon = (p: P) => (
  <svg {...base(p)}>
    <circle cx="3" cy="8" r="1.75" />
    <circle cx="13" cy="8" r="1.75" />
    <path d="M5.5 6h5l-1.5-1.5M10.5 10h-5l1.5 1.5" />
  </svg>
);
