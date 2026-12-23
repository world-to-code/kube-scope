import { readInspectFrom } from "../lib/inspectFrom";
import { readVia } from "../lib/replay";
import { KubectlBar } from "./KubectlBar";
import { ClusterPicker } from "./ClusterPicker";
import {
  Suspense,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { Link, Outlet, useLocation } from "react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  accessMeQuery,
  channelsQuery,
  fixNewsQuery,
  kindCountsQuery,
  meQuery,
  metaQuery,
} from "../api/queries";
import { ClockProvider, useNow } from "../lib/clock";
import { useMediaQuery } from "../lib/hooks";
import { CLUSTER_NAMESPACE_PARAM, namespaceLabel } from "../lib/kinds";
import {
  carrySearch,
  patchSearchParams,
  scopedCarry,
  useUrlState,
  type ExplorerTab,
} from "../lib/params";
import {
  RESOURCE_GROUPS,
  findGroup,
  groupCountScopes,
  type GroupKey,
} from "../lib/resourceTable";
import { useStoredFlag } from "../lib/storage";
import {
  formatClock,
  formatFull,
  formatRelative,
  parseTime,
} from "../lib/time";
import {
  ChatsIcon,
  AuditIcon,
  AccessIcon,
  PlugIcon,
  ConfigIcon,
  BotIcon,
  HashIcon,
  InboxIcon,
  ChangesIcon,
  ChevronLeftIcon,
  ClusterIcon,
  NetworkIcon,
  ReachIcon,
  StorageIcon,
  ChevronRightIcon,
  FileIcon,
  GearsIcon,
  GraphIcon,
  MenuIcon,
  OverviewIcon,
  RewindIcon,
  IncidentIcon,
  PullRequestIcon,
  RolloutIcon,
  SearchIcon,
  ShieldAlertIcon,
  CoinIcon,
  ShieldIcon,
  TerminalIcon,
  WorkloadIcon,
} from "./icons";
import { Drawer } from "./Drawer";
import { RefreshControl } from "./RefreshControl";
import { TopActions } from "./TopActions";
import { SkeletonRows } from "./States";
import { TimeBar } from "./TimeBar";
import { ChatDock } from "../features/channels/ChatDock";
import { dockHiddenAt, useChatDock } from "../lib/chatDock";

/** 데모 빌드: 로그인이 없어도 수정안·채널 메뉴를 보인다 (가짜 자료를 읽기만 한다) */
const DEMO = import.meta.env.MODE === "demo";

const GROUP_ICON: Record<
  GroupKey,
  (size: { width: number; height: number }) => ReactNode
> = {
  workloads: (p) => <WorkloadIcon {...p} />,
  network: (p) => <NetworkIcon {...p} />,
  config: (p) => <ConfigIcon {...p} />,
  storage: (p) => <StorageIcon {...p} />,
  operators: (p) => <GearsIcon {...p} />,
  cluster: (p) => <ClusterIcon {...p} />,
};

/** 네임스페이스나 시점과 무관한 화면 */
const NO_SCOPE: ReadonlySet<string> = new Set([
  "/settings",
  "/access",
  "/audit",
  "/siem",
  "/clusters",
]);

/** 지금의 기록만 있는 화면(채널·수정안): 과거 시점을 보다가 와도 시간 막대와 과거 표시를 두지 않는다. 시점은 주소에 남아 돌아가면 이어진다. */
const timeless = (pathname: string) =>
  NO_SCOPE.has(pathname) || /^\/(channels|fixes)(\/|$)/.test(pathname);
/** 네임스페이스로 거를 것이 없는 화면. 수정안은 목록만 거른다. */
const scopeless = (pathname: string) =>
  NO_SCOPE.has(pathname) ||
  pathname === "/find" ||
  /^\/(channels(\/|$)|fixes\/)/.test(pathname);

const EXPLORER_TITLE: Record<ExplorerTab, string> = {
  graph: "관계 그래프",
  changes: "기록 · 변화",
  events: "기록 · 이벤트",
};

function Logo({ compact }: { compact: boolean }) {
  return (
    <span
      className={`flex h-14 shrink-0 items-center gap-2.5 text-lg text-rail-ink ${compact ? "justify-center" : "px-4"}`}
    >
      <svg width="28" height="28" viewBox="0 0 64 64" aria-hidden className="shrink-0">
        {/* 기울인 쌍안경: 이름의 scope. 렌즈는 빛이 비치는 유리 */}
        <g transform="translate(0 1.5) rotate(14 32 34)">
          <path d="M6.5 41L11.5 21.5Q11.5 19 14 19H22Q24.5 19 24.5 21.5L29.5 41A11.5 11.5 0 0 1 6.5 41ZM34.5 41L39.5 21.5Q39.5 19 42 19H50Q52.5 19 52.5 21.5L57.5 41A11.5 11.5 0 0 1 34.5 41ZM14.5 12h7a1.5 1.5 0 0 1 1.5 1.5V18H13v-4.5a1.5 1.5 0 0 1 1.5-1.5ZM42.5 12h7a1.5 1.5 0 0 1 1.5 1.5V18H41v-4.5a1.5 1.5 0 0 1 1.5-1.5ZM23.5 24H40.5V34H23.5Z" fill="var(--rail-accent)" />
          <path d="M11 41a7 7 0 1 0 14 0a7 7 0 1 0 -14 0ZM39 41a7 7 0 1 0 14 0a7 7 0 1 0 -14 0Z" fill="#3a4090" />
          <path d="M13.6 41a4.4 4.4 0 1 0 8.8 0a4.4 4.4 0 1 0 -8.8 0ZM41.6 41a4.4 4.4 0 1 0 8.8 0a4.4 4.4 0 1 0 -8.8 0Z" fill="#1f2350" />
          <path d="M14.4 40.5a3.8 3.8 0 0 1 3-3.2M42.4 40.5a3.8 3.8 0 0 1 3-3.2" fill="none" stroke="#ffffff" strokeWidth={1.8} strokeLinecap="round" />
        </g>
      </svg>
      {compact ? (
        <span className="sr-only">KubeScope</span>
      ) : (
        <span className="display">KubeScope</span>
      )}
    </span>
  );
}

function RailLink({
  to,
  active,
  compact,
  icon,
  children,
  onIntent,
  badge,
  badgeLabel,
  badgeAlert = false,
  nested = false,
}: {
  to: { pathname: string; search: string };
  active: boolean;
  compact: boolean;
  icon: ReactNode;
  children: string;
  /** 마우스를 올리거나 포커스했을 때: 갈 화면의 자료를 미리 불러온다 */
  onIntent?: () => void;
  /** 읽지 않은 수 같은 작은 숫자. 0 이면 붙이지 않는다 */
  badge?: number;
  badgeLabel?: string;
  /** 배지를 경고색으로 (발생 중인 알림이 있을 때) */
  badgeAlert?: boolean;
  /** 한 단계 아래 항목: 조금 작게 */
  nested?: boolean;
}) {
  const ref = useRef<HTMLAnchorElement>(null);
  // 화면이 낮으면 메뉴가 스크롤된다. 지금 있는 메뉴는 보이게 한다.
  useEffect(() => {
    if (active) ref.current?.scrollIntoView?.({ block: "nearest" });
  }, [active, compact]);
  return (
    <Link
      ref={ref}
      to={to}
      onMouseEnter={onIntent}
      onFocus={onIntent}
      aria-current={active ? "page" : undefined}
      className={`relative flex shrink-0 rounded-md font-semibold outline-offset-[-2px] focus-visible:outline-rail-accent ${
        compact
          ? "h-[58px] flex-col items-center justify-center gap-1 px-0 text-xs tracking-tighter"
          : nested
            ? "h-9 items-center gap-2.5 px-2.5 text-sm lg:pointer-fine:h-8"
            : "h-10 items-center gap-3 px-3 text-base lg:pointer-fine:h-[34px]"
      } ${active ? "bg-rail-raised text-rail-ink" : "text-rail-ink-2 hover:bg-rail-raised hover:text-rail-ink"}`}
    >
      <span className={`shrink-0 ${active ? "text-rail-accent" : ""}`}>
        {icon}
      </span>
      <span
        className={compact ? "max-w-full truncate" : "min-w-0 flex-1 truncate"}
      >
        {children}
      </span>
      {badge ? (
        <span
          aria-label={badgeLabel}
          className={`rounded-full px-1.5 text-xs leading-5 font-bold ${badgeAlert ? "bg-st-error text-white" : "bg-rail-accent text-rail"} ${compact ? "absolute top-1 right-1" : "shrink-0"}`}
        >
          {badge > 99 ? "99+" : badge}
        </span>
      ) : null}
    </Link>
  );
}

function RailSection({
  compact,
  children,
}: {
  compact: boolean;
  children: string;
}) {
  if (compact)
    return <div className="mx-2 my-2 h-px shrink-0 bg-rail-line" aria-hidden />;
  return (
    <p className="shrink-0 px-3 pt-5 pb-1.5 text-xs font-medium text-rail-ink-2 lg:pointer-fine:pt-3 lg:pointer-fine:pb-1">
      {children}
    </p>
  );
}

/**
 * 왼쪽 메뉴의 채널: "채널 목록" 아래에 볼 수 있는 채널을 한 단계 들여 놓는다 (세로선으로 묶음을 보인다).
 * 채널은 #, 조건에 맞지 않은 알림을 모은 "기타 알림" 은 받은편지함 아이콘. 발생 중인 알림이 있으면 아이콘 모서리에 빨간 점.
 */
function RailChannels({
  compact,
  iconSize,
}: {
  compact: boolean;
  iconSize: { width: number; height: number };
}) {
  const location = useLocation();
  const channels = useQuery(channelsQuery());
  const [open, setOpen] = useStoredFlag("kubescope.rail.channels.open", true);
  // 채널 다음에 내 질문방 (리소스에서 물을 때 저절로 생긴 것)
  const all = channels.data?.items ?? [];
  const items = [...all.filter((c) => !c.room), ...all.filter((c) => c.room)];
  if (items.length === 0) return null;
  const small = compact ? iconSize : { width: 16, height: 16 };
  // 채널을 접었거나 메뉴를 좁혔으면 채널 항목을 숨기고, 새 글 수 합계를 "채널 목록" 에 붙인다. 지금 보고 있는 채널은 그래도 보인다.
  const folded = compact || !open;
  const shown = !folded
    ? items
    : items.filter(
        (c) => location.pathname === `/channels/${encodeURIComponent(c.id)}`,
      );
  const unread = items.reduce((n, c) => n + c.unread, 0);
  const firing = items.some((c) => c.firing > 0);
  return (
    <>
      <RailSection compact={compact}>채널</RailSection>
      <div className="relative flex shrink-0 flex-col">
        <RailLink
          to={{ pathname: "/channels", search: "" }}
          active={location.pathname === "/channels"}
          compact={compact}
          icon={<ChatsIcon {...iconSize} />}
          badge={folded ? unread : 0}
          badgeLabel={`모든 채널의 새 글 ${unread}개`}
          badgeAlert={firing}
        >
          채널 목록
        </RailLink>
        {compact ? null : (
          <button
            type="button"
            aria-expanded={open}
            aria-controls="rail-channels"
            aria-label={open ? "채널 접기" : "채널 펼치기"}
            title={open ? "채널 접기" : "채널 펼치기"}
            onClick={() => setOpen(!open)}
            className={`absolute top-1/2 inline-flex h-7 w-7 -translate-y-1/2 items-center justify-center rounded text-rail-ink-2 hover:bg-rail-line hover:text-rail-ink focus-visible:outline-rail-accent ${open || unread === 0 ? "right-1.5" : "right-10"}`}
          >
            <ChevronRightIcon
              width={16}
              height={16}
              className={`shrink-0 transition-transform ${open ? "rotate-90" : ""}`}
            />
          </button>
        )}
      </div>
      <div
        id="rail-channels"
        role="group"
        aria-label="채널"
        hidden={shown.length === 0}
        className={
          compact
            ? "flex flex-col"
            : "ml-[22px] flex flex-col gap-0.5 border-l border-rail-line py-0.5 pl-2"
        }
      >
        {shown.map((c) => {
          const to = `/channels/${encodeURIComponent(c.id)}`;
          const Icon = c.room
            ? BotIcon
            : c.id === "unsorted"
              ? InboxIcon
              : HashIcon;
          return (
            <RailLink
              key={c.id}
              to={{ pathname: to, search: "" }}
              active={location.pathname === to}
              compact={compact}
              nested={!compact}
              icon={
                <span className="relative block">
                  <Icon {...small} />
                  {c.firing > 0 && c.unread === 0 ? (
                    <span
                      className="absolute -top-0.5 -right-0.5 h-2 w-2 rounded-full bg-st-error ring-2 ring-rail"
                      aria-label={`발생 중 ${c.firing}`}
                    />
                  ) : null}
                </span>
              }
              badge={c.unread}
              badgeLabel={
                c.firing > 0
                  ? `새 글 ${c.unread}개, 발생 중 ${c.firing}개`
                  : `새 글 ${c.unread}개`
              }
              badgeAlert={c.firing > 0}
            >
              {compact && c.room ? c.room.name : c.name}
            </RailLink>
          );
        })}
      </div>
    </>
  );
}

const LINK_VIEWS: ReadonlySet<string> = new Set([
  "clusters",
  "github",
  "integrations",
]);

/** 관리: 권한, 연결·감사 기록(최고 관리자). 설정은 상단 오른쪽에 있다. */
function RailAdmin({
  compact,
  iconSize,
}: {
  compact: boolean;
  iconSize: { width: number; height: number };
}) {
  const location = useLocation();
  const access = useQuery({ ...accessMeQuery(), retry: false });
  // 클러스터와 저장소 연결은 권한이 아니라 바깥과 잇는 일이라 메뉴를 따로 둔다 (화면은 같은 경로의 다른 보기)
  const onLinks =
    location.pathname === "/access" &&
    LINK_VIEWS.has(new URLSearchParams(location.search).get("view") ?? "");
  return (
    <>
      <RailSection compact={compact}>관리</RailSection>
      <RailLink
        to={{ pathname: "/access", search: "" }}
        active={location.pathname === "/access" && !onLinks}
        compact={compact}
        icon={<AccessIcon {...iconSize} />}
      >
        권한
      </RailLink>
      {access.data?.root ? (
        <RailLink
          to={{ pathname: "/access", search: "?view=github" }}
          active={onLinks}
          compact={compact}
          icon={<PlugIcon {...iconSize} />}
        >
          연결
        </RailLink>
      ) : null}
      {access.data?.root ? (
        <RailLink
          to={{ pathname: "/audit", search: "" }}
          active={location.pathname === "/audit"}
          compact={compact}
          icon={<AuditIcon {...iconSize} />}
        >
          감사 기록
        </RailLink>
      ) : null}
      {access.data?.root ? (
        <RailLink
          to={{ pathname: "/siem", search: "" }}
          active={location.pathname === "/siem"}
          compact={compact}
          icon={<ShieldAlertIcon {...iconSize} />}
        >
          보안 관제
        </RailLink>
      ) : null}
    </>
  );
}

function Rail({
  compact,
  onToggle,
  canToggle,
}: {
  compact: boolean;
  onToggle: () => void;
  canToggle: boolean;
}) {
  const [url] = useUrlState();
  const location = useLocation();
  const me = useQuery(meQuery());
  const news =
    useQuery({ ...fixNewsQuery(), enabled: Boolean(me.data?.user) }).data
      ?.fixes ?? 0;
  const queryClient = useQueryClient();
  const onExplore = location.pathname.startsWith("/explore");
  const onReplay = location.pathname.startsWith("/replay/");
  const via = readVia(new URLSearchParams(location.search).get("via"));
  // 자세히 보기는 들어온 곳(?from=)의 메뉴를 그대로 강조한다
  const onInspect = /^\/inspect(\/|$)/.test(location.pathname);
  const inspectFrom = onInspect ? readInspectFrom(new URLSearchParams(location.search).get("from")) : null;
  const carry = scopedCarry(location.pathname, carrySearch(url));

  // 탐색기 안에서 보기만 바꿀 때는 고른 리소스와 필터를 그대로 둔다.
  const exploreTo = (tab: ExplorerTab) => {
    const sp = patchSearchParams(
      new URLSearchParams(onExplore ? location.search : carry),
      { tab },
    );
    const s = sp.toString();
    return { pathname: "/explore", search: s ? `?${s}` : "" };
  };
  const iconSize = { width: 19, height: 19 };

  return (
    <nav
      aria-label="주 메뉴"
      className={`flex h-full shrink-0 flex-col border-r border-rail-line bg-rail ${compact ? "w-[84px]" : "w-[216px]"}`}
    >
      <Logo compact={compact} />
      <div className="flex min-h-0 flex-1 flex-col overflow-y-auto px-2 pb-2">
        <RailLink
          to={{ pathname: "/", search: carry }}
          active={location.pathname === "/" || (onReplay && via === "overview")}
          compact={compact}
          icon={<OverviewIcon {...iconSize} />}
        >
          개요
        </RailLink>

        {/* 무슨 일이 있었나: 문제를 보고 원인을 거슬러 가는 순서 (장애 → 그때의 배포 → 바뀐 것 → 이벤트) */}
        <RailSection compact={compact}>기록</RailSection>
        <RailLink
          to={{ pathname: "/incidents", search: carry }}
          active={
            /^\/incidents(\/|$)/.test(location.pathname) ||
            (onReplay && via === "incidents")
          }
          compact={compact}
          icon={<IncidentIcon {...iconSize} />}
        >
          장애
        </RailLink>
        <RailLink
          to={{ pathname: "/rollouts", search: carry }}
          active={
            /^\/rollouts(\/|$)/.test(location.pathname) ||
            (onReplay && via === "rollouts")
          }
          compact={compact}
          icon={<RolloutIcon {...iconSize} />}
        >
          배포 기록
        </RailLink>
        {me.data?.user || DEMO ? (
          <RailLink
            to={{ pathname: "/fixes", search: carry }}
            active={/^\/fixes(\/|$)/.test(location.pathname)}
            compact={compact}
            icon={<PullRequestIcon {...iconSize} />}
            badge={news}
            badgeLabel={`새 글이 있는 수정안 ${news}건`}
          >
            수정안
          </RailLink>
        ) : null}
        <RailLink
          to={exploreTo(onExplore && url.tab === "events" ? "events" : "changes")}
          active={
            (onExplore && (url.tab === "changes" || url.tab === "events")) ||
            (onReplay && (via === "changes" || via === "events")) ||
            inspectFrom === "changes" ||
            inspectFrom === "events"
          }
          compact={compact}
          icon={<ChangesIcon {...iconSize} />}
        >
          기록
        </RailLink>

        {/* 지금 어떻게 생겼나 */}
        <RailSection compact={compact}>살펴보기</RailSection>
        <RailLink
          to={exploreTo("graph")}
          active={
            (onExplore && url.tab === "graph") || (onReplay && via === "graph") || inspectFrom === "graph"
          }
          compact={compact}
          icon={<GraphIcon {...iconSize} />}
        >
          관계 그래프
        </RailLink>
        <RailLink
          to={{ pathname: "/network", search: carry }}
          active={location.pathname === "/network" || location.pathname.startsWith("/network/")}
          compact={compact}
          icon={<ReachIcon {...iconSize} />}
        >
          통신
        </RailLink>
        <RailLink
          to={{ pathname: "/inspect", search: carry }}
          active={onInspect && inspectFrom === null}
          compact={compact}
          icon={<FileIcon {...iconSize} />}
        >
          자세히 보기
        </RailLink>
        <RailLink
          to={{ pathname: "/security", search: carry }}
          active={
            location.pathname === "/security" ||
            (onReplay && via === "security")
          }
          compact={compact}
          icon={<ShieldIcon {...iconSize} />}
        >
          보안
        </RailLink>
        {me.data?.user ? (
          <RailLink
            to={{ pathname: "/cost", search: carry }}
            active={location.pathname === "/cost"}
            compact={compact}
            icon={<CoinIcon {...iconSize} />}
          >
            비용
          </RailLink>
        ) : null}
        {me.data?.user || DEMO ? (
          <RailLink
            to={{ pathname: "/terminal", search: carry }}
            active={location.pathname === "/terminal"}
            compact={compact}
            icon={<TerminalIcon {...iconSize} />}
          >
            터미널
          </RailLink>
        ) : null}

        {/* 채널은 날마다 드나드는 곳이라 긴 리소스 목록 아래에 두지 않는다 */}
        {me.data?.user || DEMO ? (
          <RailChannels compact={compact} iconSize={iconSize} />
        ) : null}
        <RailSection compact={compact}>리소스</RailSection>
        {RESOURCE_GROUPS.map((g) => (
          <RailLink
            key={g.key}
            to={{ pathname: `/resources/${g.key}`, search: carry }}
            active={location.pathname === `/resources/${g.key}`}
            compact={compact}
            icon={GROUP_ICON[g.key](iconSize)}
            onIntent={() =>
              void queryClient.prefetchQuery(
                kindCountsQuery(groupCountScopes(g, url.namespace), url.at),
              )
            }
          >
            {g.label}
          </RailLink>
        ))}
        <RailLink
          to={{ pathname: "/browse", search: carry }}
          active={location.pathname === "/browse"}
          compact={compact}
          icon={<SearchIcon {...iconSize} />}
        >
          전체 종류
        </RailLink>
        {me.data?.user || DEMO ? (
          <RailAdmin compact={compact} iconSize={iconSize} />
        ) : null}
      </div>

      {canToggle ? (
        <div
          className={`flex shrink-0 border-t border-rail-line p-2 ${compact ? "justify-center" : "justify-end"}`}
        >
          <button
            type="button"
            onClick={onToggle}
            aria-label={compact ? "메뉴 펼치기" : "메뉴 접기"}
            title={compact ? "메뉴 펼치기" : "메뉴 접기"}
            aria-expanded={!compact}
            className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-md text-rail-ink-2 hover:bg-rail-raised hover:text-rail-ink focus-visible:outline-rail-accent"
          >
            {compact ? (
              <ChevronRightIcon width={18} height={18} />
            ) : (
              <ChevronLeftIcon width={18} height={18} />
            )}
          </button>
        </div>
      ) : null}
    </nav>
  );
}

/** onMenu 를 주면 메뉴를 여는 단추를 둔다 (휴대폰). */
function TopBar({ onMenu }: { onMenu?: () => void }) {
  const [url, update] = useUrlState();
  const now = useNow();
  const location = useLocation();
  const meta = useQuery(metaQuery(url.at));
  const namespaces = (meta.data?.namespaces ?? []).filter((ns) => ns !== "");
  // URL 의 네임스페이스가 목록에 없어도(과거에만 있던 것 등) 선택 상태가 보이게 한다.
  const extra =
    url.namespace &&
    url.namespace !== CLUSTER_NAMESPACE_PARAM &&
    !namespaces.includes(url.namespace)
      ? url.namespace
      : null;
  const past = timeless(location.pathname) ? null : url.atMs;
  const newest = parseTime(meta.data?.newest);
  const lag = newest === null ? null : now - newest;
  const group = location.pathname.startsWith("/resources/")
    ? findGroup(location.pathname.split("/")[2])
    : null;
  const title =
    location.pathname === "/"
      ? "개요"
      : location.pathname.startsWith("/explore")
        ? EXPLORER_TITLE[url.tab]
        : /^\/incidents(\/|$)/.test(location.pathname)
          ? "장애"
          : /^\/rollouts(\/|$)/.test(location.pathname)
            ? "배포 기록"
            : location.pathname.startsWith("/replay/")
              ? "재연"
              : location.pathname === "/security"
                ? "보안"
                : location.pathname === "/siem"
                  ? "보안 관제"
                  : location.pathname === "/cost"
                    ? "비용"
                    : location.pathname === "/clusters"
                      ? "클러스터"
                      : location.pathname === "/network" || location.pathname.startsWith("/network/")
                        ? "통신"
                        : location.pathname === "/browse"
                          ? "전체 종류"
                          : location.pathname === "/access"
                            ? LINK_VIEWS.has(
                                new URLSearchParams(location.search).get(
                                  "view",
                                ) ?? "",
                              )
                              ? "연결"
                              : "권한"
                            : location.pathname.startsWith("/channels")
                              ? "채널"
                              : /^\/fixes(\/|$)/.test(location.pathname)
                                ? "수정안"
                                : location.pathname === "/create"
                                  ? "리소스 만들기"
                                  : /^\/(inspect(\/|$)|find$)/.test(
                                        location.pathname,
                                      )
                                    ? "자세히 보기"
                                    : location.pathname === "/settings"
                                      ? "설정"
                                      : location.pathname === "/audit"
                                        ? "감사 기록"
                                        : (group?.label ?? "KubeScope");

  return (
    <header
      className={`flex min-h-14 shrink-0 flex-wrap items-center gap-x-4 gap-y-2 border-b px-3 py-2 sm:px-5 lg:flex-nowrap ${past ? "past-stripes border-past-line bg-past-soft" : "border-line bg-surface"}`}
    >
      {onMenu ? (
        <button
          type="button"
          onClick={onMenu}
          aria-label="메뉴 열기"
          className="-mr-2 inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-md text-ink hover:bg-raised"
        >
          <MenuIcon width={20} height={20} />
        </button>
      ) : null}
      <h1 className="display shrink-0 text-xl">{title}</h1>
      <ClusterPicker />

      {/* 휴대폰에서는 네임스페이스를 둘째 줄 전체로, 새로고침은 첫 줄 오른쪽에 둔다. */}
      <label
        className={`min-w-0 items-center gap-2 text-sm text-ink-2 max-sm:order-last max-sm:w-full ${scopeless(location.pathname) ? "hidden" : "flex"}`}
      >
        <span className="shrink-0">네임스페이스</span>
        <select
          value={url.namespace ?? ""}
          onChange={(e) =>
            update(
              { namespace: e.target.value || null, uid: null },
              { replace: false },
            )
          }
          className="h-9 min-w-[180px] rounded-md max-sm:min-w-0 max-sm:flex-1 sm:max-w-[260px] border border-line-strong bg-surface px-2.5 text-base font-semibold text-ink hover:border-ink-3"
        >
          <option value="">전체</option>
          {extra ? <option value={extra}>{extra}</option> : null}
          {namespaces.map((ns) => (
            <option key={ns} value={ns}>
              {ns}
            </option>
          ))}
          <option value={CLUSTER_NAMESPACE_PARAM}>
            클러스터 공통 (Node, PV 등)
          </option>
        </select>
      </label>
      {url.namespace && !scopeless(location.pathname) ? (
        <button
          type="button"
          onClick={() =>
            update({ namespace: null, uid: null }, { replace: false })
          }
          className="hidden h-9 shrink-0 items-center rounded-md px-2.5 text-sm font-semibold text-accent hover:bg-accent-soft xl:inline-flex"
        >
          {namespaceLabel(url.namespace)}만 보는 중. 전체 보기
        </button>
      ) : null}

      <div className="ml-auto flex min-w-0 items-center gap-4 text-sm text-ink-3">
        {meta.data ? (
          <span
            className="hidden min-w-0 items-center gap-2 2xl:flex"
            title={
              newest === null
                ? undefined
                : `마지막으로 변화를 받은 시각: ${formatFull(newest)}`
            }
          >
            {newest === null ? (
              <span>수집된 데이터 없음</span>
            ) : lag !== null && lag > 120_000 ? (
              <span>마지막 변화 {formatRelative(newest, now)}</span>
            ) : (
              <span className="tnum">수집 {formatClock(newest, now)}</span>
            )}
          </span>
        ) : meta.isError ? (
          <span className="font-semibold text-st-error">백엔드 연결 안 됨</span>
        ) : null}
        {past ? <PastChip at={past} /> : <RefreshControl />}
        <KubectlBar />
        <TopActions />
      </div>
    </header>
  );
}

/** 과거 시점을 보는 동안 새로고침 자리에 두는 시각과 돌아가기. 과거는 바뀌지 않아 새로고침이 필요 없다. */
function PastChip({ at }: { at: number }) {
  const [, update] = useUrlState();
  const now = useNow();
  return (
    <div
      role="status"
      className="flex shrink-0 items-center gap-2 text-past sm:gap-3"
      title={`${formatFull(at)}의 모습입니다. 자동 갱신은 멈췄고, "몇 분 전" 은 이 시점을 기준으로 합니다.`}
    >
      <RewindIcon width={18} height={18} className="shrink-0 max-sm:hidden" />
      <span className="flex items-baseline gap-2">
        <span className="font-bold max-sm:sr-only">과거 시점</span>
        <span className="tnum text-base font-bold whitespace-nowrap">
          {formatClock(at, now)}
        </span>
        <span className="text-sm whitespace-nowrap max-lg:hidden">
          {formatRelative(at, now)}
        </span>
      </span>
      <button
        type="button"
        onClick={() => update({ at: null, clip: null }, { replace: false })}
        className="inline-flex h-9 shrink-0 items-center rounded-md bg-past px-3 text-sm font-bold text-surface hover:opacity-90"
      >
        지금으로
      </button>
    </div>
  );
}

export function AppShell() {
  const [url] = useUrlState();
  const location = useLocation();
  // 메뉴 너비는 모든 화면에서 같아야 한다. 화면마다 다르면 옮길 때마다 본문이 옆으로 밀린다.
  const roomy = useMediaQuery("(min-width: 1440px)");
  const past = url.atMs !== null && !timeless(location.pathname);
  const [railOpen, setRailOpen] = useStoredFlag("kubescope.rail.open", true);
  // 좁은 화면에서는 아이콘과 짧은 이름만 남긴다. 넓으면 사용자가 고른 대로.
  const compact = !roomy || !railOpen;
  // 휴대폰에서는 메뉴가 화면을 크게 차지하므로 단추로 연다.
  const phone = !useMediaQuery("(min-width: 640px)");
  const [menu, setMenu] = useState(false);
  const closeMenu = useCallback(() => setMenu(false), []);
  // 대화 창: 넓으면 본 화면 옆에 나란히, 좁으면 덮는 서랍. 로그인해서 볼 채널이 있을 때만.
  const dock = useChatDock();
  const dockSide = useMediaQuery("(min-width: 1280px)");
  const signedIn = Boolean(useQuery(meQuery()).data?.user);
  const main = useRef<HTMLElement>(null);
  // 다른 메뉴로 옮기면 본문이 짧게 떠오른다. 같은 화면 안에서 고르고 거르는 것은 끊기지 않게 그대로 둔다.
  const screen = location.pathname.split("/")[1] ?? "";
  const from = useRef(screen);
  useLayoutEffect(() => {
    if (from.current === screen) return;
    from.current = screen;
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    main.current?.animate?.([{ opacity: 0 }, { opacity: 1 }], {
      duration: 180,
      easing: "ease-out",
    });
  }, [screen]);
  const docked = dock.open && signedIn && !dockHiddenAt(location.pathname);

  return (
    <ClockProvider frozen={past}>
      <div className="relative flex h-full min-w-0">
        {phone ? null : (
          <Rail
            compact={compact}
            canToggle={roomy}
            onToggle={() => setRailOpen(!railOpen)}
          />
        )}
        <div className="flex h-full min-w-0 flex-1 flex-col">
          <TopBar onMenu={phone ? () => setMenu(true) : undefined} />
          <main ref={main} className="min-h-0 min-w-0 flex-1 overflow-hidden">
            <Suspense
              fallback={
                <div className="p-5">
                  <SkeletonRows rows={10} />
                </div>
              }
            >
              <Outlet />
            </Suspense>
          </main>
          {/* 재연 화면은 자기 시간 축을 가지고 설정과 권한은 시점과 무관하므로, 시점 이동 막대는 두지 않는다. */}
          {location.pathname.startsWith("/replay/") ||
          timeless(location.pathname) ? null : (
            <TimeBar />
          )}
        </div>
        {docked && dockSide ? (
          <div className="h-full w-[420px] shrink-0 border-l border-line">
            <ChatDock />
          </div>
        ) : null}
        {docked && !dockSide ? (
          <Drawer
            label="대화 창"
            side="right"
            className="w-full max-w-[440px]"
            onClose={dock.close}
          >
            <ChatDock />
          </Drawer>
        ) : null}
        {phone && menu ? (
          <Drawer
            label="메뉴"
            side="left"
            className="w-[216px]"
            onClose={closeMenu}
          >
            <div
              className="h-full"
              onClick={(e) => {
                if (e.target instanceof Element && e.target.closest("a"))
                  closeMenu();
              }}
            >
              <Rail compact={false} canToggle={false} onToggle={closeMenu} />
            </div>
          </Drawer>
        ) : null}
      </div>
    </ClockProvider>
  );
}
