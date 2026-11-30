import { Suspense } from "react";
import { NavLink, Outlet } from "react-router";
import { useQuery } from "@tanstack/react-query";
import { metaQuery } from "../api/queries";
import { ClockProvider, useNow } from "../lib/clock";
import { CLUSTER_NAMESPACE_PARAM } from "../lib/kinds";
import { carrySearch, useUrlState } from "../lib/params";
import { useTheme, type ThemePref } from "../lib/theme";
import { formatClock, formatFull, formatRelative, parseTime } from "../lib/time";
import { MonitorIcon, MoonIcon, RewindIcon, SunIcon } from "./icons";
import { SkeletonRows } from "./States";
import { TimeBar } from "./TimeBar";

const THEME_NEXT: Record<ThemePref, ThemePref> = { system: "light", light: "dark", dark: "system" };
const THEME_LABEL: Record<ThemePref, string> = { system: "시스템 설정", light: "밝은 테마", dark: "어두운 테마" };

function ThemeToggle() {
  const { pref, setPref } = useTheme();
  const Icon = pref === "system" ? MonitorIcon : pref === "light" ? SunIcon : MoonIcon;
  return (
    <button
      type="button"
      onClick={() => setPref(THEME_NEXT[pref])}
      aria-label={`테마: ${THEME_LABEL[pref]}. 눌러서 ${THEME_LABEL[THEME_NEXT[pref]]}(으)로 바꾸기`}
      title={`테마: ${THEME_LABEL[pref]}`}
      className="inline-flex h-7 w-7 items-center justify-center rounded-md text-ink-2 hover:bg-raised hover:text-ink"
    >
      <Icon />
    </button>
  );
}

function Logo() {
  return (
    <span className="flex items-center gap-2 text-base font-semibold tracking-tight">
      <svg width="20" height="20" viewBox="0 0 32 32" aria-hidden>
        <rect width="32" height="32" rx="7" fill="var(--ink)" />
        <path d="M6 21h3l3-9 4 13 3-8 2 4h5" fill="none" stroke="var(--past-line)" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
      KubeScope
    </span>
  );
}

function TopBar() {
  const [url, update] = useUrlState();
  const now = useNow();
  const meta = useQuery(metaQuery(url.at));
  const carry = carrySearch(url);
  const namespaces = (meta.data?.namespaces ?? []).filter((ns) => ns !== "");
  // URL 의 네임스페이스가 목록에 없어도(과거에만 있던 것 등) 선택 상태가 보이게 한다.
  const extra = url.namespace && url.namespace !== CLUSTER_NAMESPACE_PARAM && !namespaces.includes(url.namespace) ? url.namespace : null;
  const newest = parseTime(meta.data?.newest);
  const lag = newest === null ? null : now - newest;

  const navClass = ({ isActive }: { isActive: boolean }) =>
    `inline-flex h-7 items-center rounded-md px-2.5 text-sm font-medium ${
      isActive ? "bg-raised text-ink" : "text-ink-2 hover:bg-raised hover:text-ink"
    }`;

  return (
    <header className="flex h-11 shrink-0 items-center gap-3 border-b border-line bg-surface px-4">
      <Logo />
      <nav aria-label="화면" className="ml-2 flex items-center gap-0.5">
        <NavLink to={{ pathname: "/", search: carry }} end className={navClass}>
          개요
        </NavLink>
        <NavLink to={{ pathname: "/explore", search: carry }} className={navClass}>
          탐색기
        </NavLink>
      </nav>

      <label className="ml-2 flex min-w-0 items-center gap-1.5 text-xs text-ink-3">
        <span className="shrink-0">네임스페이스</span>
        <select
          value={url.namespace ?? ""}
          onChange={(e) => update({ namespace: e.target.value || null, uid: null }, { replace: false })}
          className="h-7 max-w-[220px] min-w-[150px] rounded-md border border-line bg-surface px-2 font-mono text-xs text-ink hover:border-line-strong"
        >
          <option value="">전체</option>
          {extra ? <option value={extra}>{extra}</option> : null}
          {namespaces.map((ns) => (
            <option key={ns} value={ns}>
              {ns}
            </option>
          ))}
          <option value={CLUSTER_NAMESPACE_PARAM}>클러스터 범위 (Node, PV)</option>
        </select>
      </label>

      <div className="ml-auto flex min-w-0 items-center gap-3 text-xs text-ink-3">
        {meta.data ? (
          <span className="hidden min-w-0 items-center gap-1.5 lg:flex" title={newest === null ? undefined : `마지막으로 변화를 받은 시각: ${formatFull(newest)}`}>
            <span className="truncate font-mono text-ink-2">{meta.data.clusterId}</span>
            {newest === null ? (
              <span>수집된 데이터 없음</span>
            ) : lag !== null && lag > 120_000 ? (
              <span>마지막 변화 {formatRelative(newest, now)}</span>
            ) : (
              <span className="tnum">수집 {formatClock(newest, now)}</span>
            )}
          </span>
        ) : meta.isError ? (
          <span className="text-st-error">백엔드 연결 안 됨</span>
        ) : null}
        <ThemeToggle />
      </div>
    </header>
  );
}

function PastBanner() {
  const [url, update] = useUrlState();
  const now = useNow();
  if (url.atMs === null) return null;
  return (
    <div role="status" className="past-stripes flex h-9 shrink-0 items-center gap-2.5 border-b border-past-line bg-past-soft px-4 text-sm text-past">
      <RewindIcon className="shrink-0" />
      <span className="min-w-0 truncate">
        <strong className="font-semibold">과거 시점 보는 중:</strong>{" "}
        <span className="tnum font-mono font-medium">{formatFull(url.atMs)}</span>
        <span className="ml-2 text-xs opacity-80">{formatRelative(url.atMs, now)} · 자동 갱신 멈춤 · 상대 시간은 이 시점 기준</span>
      </span>
      <button
        type="button"
        onClick={() => update({ at: null }, { replace: false })}
        className="ml-auto inline-flex h-6 shrink-0 items-center rounded-md border border-past bg-surface px-2.5 text-xs font-semibold text-past hover:bg-past hover:text-surface"
      >
        지금으로 돌아가기
      </button>
    </div>
  );
}

export function AppShell() {
  const [url] = useUrlState();
  return (
    <ClockProvider frozen={url.atMs !== null}>
      <div className="flex h-full min-w-0 flex-col">
        <TopBar />
        <PastBanner />
        <main className="min-h-0 min-w-0 flex-1 overflow-hidden">
          <Suspense
            fallback={
              <div className="p-4">
                <SkeletonRows rows={10} />
              </div>
            }
          >
            <Outlet />
          </Suspense>
        </main>
        <TimeBar />
      </div>
    </ClockProvider>
  );
}
