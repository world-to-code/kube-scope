import type { SVGProps } from "react";
import { ICON, type IconDef } from "./iconData";

type P = SVGProps<SVGSVGElement>;

/**
 * 24 격자에 선 하나와 옅은 채움 면 하나로 그린다. 크기는 width/height 로 바꾸고(기본 16), 색은 currentColor 를 따른다.
 * 채움은 같은 색을 옅게 깔아 단순한 선 아이콘보다 무게를 준다.
 */
export function Glyph({ def, ...p }: P & { def: IconDef }) {
  return (
    <svg width={16} height={16} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.9} strokeLinecap="round" strokeLinejoin="round" aria-hidden {...p}>
      {def.f ? <path d={def.f} fill="currentColor" fillOpacity={0.16} stroke="none" /> : null}
      <path d={def.l} strokeDasharray={def.dash ? "3 2.2" : undefined} />
      {def.ld ? <path d={def.ld} strokeDasharray="3 2.2" /> : null}
      {def.dot ? <circle cx={def.dot[0]} cy={def.dot[1]} r={2.6} fill="var(--st-error)" stroke="var(--surface)" strokeWidth={1.4} /> : null}
    </svg>
  );
}

const icon = (def: IconDef) => (p: P) => <Glyph def={def} {...p} />;

// 화면 곳곳의 동작
export const SunIcon = icon(ICON.sun);
export const MoonIcon = icon(ICON.moon);
export const MonitorIcon = icon(ICON.system);
export const CheckIcon = icon(ICON.check);
export const CloseIcon = icon(ICON.close);
export const SearchIcon = icon(ICON.search);
export const RefreshIcon = icon(ICON.refresh);
/** 과거 시점 */
export const RewindIcon = icon(ICON.history);
export const ChevronRightIcon = icon(ICON.chevronRight);
export const ChevronLeftIcon = icon(ICON.chevronLeft);
export const ChevronDownIcon = icon(ICON.chevronDown);
export const ArrowRightIcon = icon(ICON.arrowRight);
export const FitIcon = icon(ICON.fit);
export const WarnIcon = icon(ICON.warnings);
export const InfoIcon = icon(ICON.info);
export const ErrorIcon = icon(ICON.error);
export const MenuIcon = icon(ICON.menu);
export const ListIcon = icon(ICON.list);
export const PanelIcon = icon(ICON.panel);
/** 정렬 방향: 위아래 꺾쇠 중 지금 방향만 진하게 */
export const SortIcon = ({ dir, ...p }: P & { dir: "asc" | "desc" | null }) => (
  <svg width={16} height={16} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden {...p}>
    <path d="M7.5 9.5 12 5l4.5 4.5" opacity={dir === "desc" ? 0.25 : 1} />
    <path d="M7.5 14.5 12 19l4.5-4.5" opacity={dir === "asc" ? 0.25 : 1} />
  </svg>
);
export const PlayIcon = icon(ICON.play);
export const PauseIcon = icon(ICON.pause);
export const StepBackIcon = icon(ICON.stepBack);
export const StepForwardIcon = icon(ICON.step);
export const ReplayIcon = icon(ICON.replay);
export const MaximizeIcon = icon(ICON.maximize);
export const MinimizeIcon = icon(ICON.minimize);
export const LinkIcon = icon(ICON.link);
export const ExternalIcon = icon(ICON.external);
export const CopyIcon = icon(ICON.copy);
export const FilterIcon = icon(ICON.filter);
export const KeyIcon = icon(ICON.key);
export const BellIcon = icon(ICON.bell);
export const PlusIcon = icon(ICON.plus);
export const HashIcon = icon(ICON.hash);
export const InboxIcon = icon(ICON.inbox);
export const SendIcon = icon(ICON.send);
export const BotIcon = icon(ICON.bot);
export const UserIcon = icon(ICON.user);
export const ShieldIcon = icon(ICON.shield);
/** 문서 (설명) */
export const FileIcon = icon(ICON.describe);

// 메뉴
export const OverviewIcon = icon(ICON.overview);
export const IncidentIcon = icon(ICON.incident);
export const RolloutIcon = icon(ICON.rollout);
export const PullRequestIcon = icon(ICON.pr);
export const ChangesIcon = icon(ICON.changes);
export const EventsIcon = icon(ICON.events);
export const GraphIcon = icon(ICON.graph);
export const ReachIcon = icon(ICON.reach);
export const WorkloadIcon = icon(ICON.workloads);
export const NetworkIcon = icon(ICON.network);
export const ConfigIcon = icon(ICON.config);
export const StorageIcon = icon(ICON.storage);
/** 애드온 */
export const GearsIcon = icon(ICON.operators);
export const ClusterIcon = icon(ICON.cluster);
export const CoinIcon = icon(ICON.cost);
export const TerminalIcon = icon(ICON.terminal);
export const ChatsIcon = icon(ICON.channels);
export const AccessIcon = icon(ICON.access);
export const PlugIcon = icon(ICON.integrations);
export const AuditIcon = icon(ICON.audit);
/** 보안 관제 */
export const ShieldAlertIcon = icon(ICON.siem);
export const GearIcon = icon(ICON.settings);

// 탭
export const YamlIcon = icon(ICON.yaml);
export const LogsIcon = icon(ICON.logs);
export const ShellIcon = icon(ICON.shell);
export const TimelineIcon = icon(ICON.timeline);
export const UsageIcon = icon(ICON.usage);
export const SavingsIcon = icon(ICON.savings);
export const NamespacesIcon = icon(ICON.namespaces);
export const OrphanIcon = icon(ICON.orphan);
export const IdleIcon = icon(ICON.idle);
export const AlertsIcon = icon(ICON.alerts);
export const RulesIcon = icon(ICON.rules);

/** 가로 점 셋: 더 보기 메뉴 */
export function MoreIcon() {
  return (
    <svg width={16} height={16} viewBox="0 0 16 16" aria-hidden fill="currentColor">
      <circle cx="3.5" cy="8" r="1.4" />
      <circle cx="8" cy="8" r="1.4" />
      <circle cx="12.5" cy="8" r="1.4" />
    </svg>
  );
}
