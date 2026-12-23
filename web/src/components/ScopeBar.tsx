import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import { useLocation } from "react-router";
import { useQuery } from "@tanstack/react-query";
import { incidentsQuery, metaQuery, namespacesQuery } from "../api/queries";
import type { Status } from "../api/types";
import { useNow } from "../lib/clock";
import { CLUSTER_NAMESPACE_PARAM, namespaceLabel } from "../lib/kinds";
import { useUrlState } from "../lib/params";
import { formatClock, formatRelative, parseTime, toIso } from "../lib/time";
import { ClusterPicker } from "./ClusterPicker";
import { STATUS_BG } from "./statusClasses";
import { ChevronDownIcon, RewindIcon, SearchIcon } from "./icons";

const SEGMENT = "flex h-9 min-w-0 items-center gap-2 px-3 text-sm font-semibold hover:bg-raised focus-visible:outline-offset-[-2px]";
const PANEL = "pop-in absolute top-full left-0 z-40 mt-2 w-[300px] max-w-[calc(100vw-24px)] overflow-hidden rounded-lg border border-line bg-surface shadow-lg";
const RECENT_KEY = "kubescope.namespace.recent";

/** 펼친 상자: 바깥을 누르거나 Esc 로 닫는다. 다른 화면으로 가면 닫힌다. */
function useDropdown() {
  const location = useLocation();
  const [openAt, setOpenAt] = useState<string | null>(null);
  const open = openAt === location.pathname + location.search;
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const away = (e: MouseEvent) => {
      if (box.current && e.target instanceof Node && !box.current.contains(e.target)) setOpenAt(null);
    };
    const esc = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpenAt(null);
    };
    document.addEventListener("mousedown", away);
    document.addEventListener("keydown", esc);
    return () => {
      document.removeEventListener("mousedown", away);
      document.removeEventListener("keydown", esc);
    };
  }, [open]);
  return { open, box, setOpen: (v: boolean) => setOpenAt(v ? location.pathname + location.search : null) };
}

function readRecent(): string[] {
  try {
    const v: unknown = JSON.parse(localStorage.getItem(RECENT_KEY) ?? "[]");
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string").slice(0, 3) : [];
  } catch {
    return [];
  }
}

/** 네임스페이스 고르기: 이름을 쳐서 찾고, 문제가 있는 곳은 굵게 상태 점과 수를 붙인다 */
function NamespacePicker() {
  const [url, update] = useUrlState();
  const { open, box, setOpen } = useDropdown();
  const id = useId();
  const [text, setText] = useState("");
  const list = useQuery({ ...namespacesQuery(url.at), enabled: open });
  const meta = useQuery(metaQuery(url.at));
  const items = useMemo(() => {
    const got = (list.data?.items ?? []).filter((n) => n.namespace !== "" && n.namespace !== CLUSTER_NAMESPACE_PARAM);
    if (got.length > 0) return got;
    return (meta.data?.namespaces ?? []).filter((n) => n !== "").map((namespace) => ({ namespace, total: 0, byStatus: {} as Record<Status, number>, worst: "unknown" as Status, warnings: 0 }));
  }, [list.data, meta.data]);
  const recent = open ? readRecent().filter((r) => items.some((i) => i.namespace === r)) : [];
  const q = text.trim().toLowerCase();
  const shown = q ? items.filter((i) => i.namespace.toLowerCase().includes(q)) : items;
  const choose = (ns: string | null) => {
    if (ns && ns !== CLUSTER_NAMESPACE_PARAM) localStorage.setItem(RECENT_KEY, JSON.stringify([ns, ...readRecent().filter((r) => r !== ns)].slice(0, 3)));
    update({ namespace: ns, uid: null }, { replace: false });
    setText("");
    setOpen(false);
  };
  const label = url.namespace ? namespaceLabel(url.namespace) : "전체 네임스페이스";
  const row = (ns: string, key: string) => {
    const n = items.find((i) => i.namespace === ns);
    const err = n?.byStatus.error ?? 0;
    const deg = n?.byStatus.degraded ?? 0;
    return (
      <li key={key}>
        <button type="button" aria-current={url.namespace === ns ? "true" : undefined} onClick={() => choose(ns)} className="flex w-full items-center gap-2.5 px-3 py-1.5 text-left text-sm hover:bg-raised aria-[current=true]:bg-accent-soft">
          <span aria-hidden className={`h-2 w-2 shrink-0 rounded-full ${STATUS_BG[n?.worst ?? "unknown"]}`} />
          <span className={`min-w-0 truncate ${err + deg > 0 ? "font-bold text-ink" : "text-ink"}`}>{ns}</span>
          <span className={`tnum ml-auto shrink-0 text-xs ${err ? "font-bold text-st-error" : deg ? "font-bold text-st-degraded" : "text-ink-3"}`}>{err ? `오류 ${err}` : deg ? `주의 ${deg}` : n?.total ? n.total : ""}</span>
        </button>
      </li>
    );
  };
  return (
    <div ref={box} className="relative min-w-0 border-l border-line-strong">
      <button type="button" aria-label={`네임스페이스: ${label}`} aria-expanded={open} aria-controls={id} onClick={() => setOpen(!open)} className={`${SEGMENT} max-w-[240px] text-ink`}>
        <span className="truncate">{label}</span>
        <ChevronDownIcon width={13} height={13} className="shrink-0 text-ink-3" />
      </button>
      {open ? (
        <div id={id} role="dialog" aria-label="네임스페이스 고르기" className={PANEL}>
          <div className="border-b border-line p-2">
            <label className="flex h-9 items-center gap-2 rounded-md border border-line-strong px-2.5 focus-within:border-accent">
              <SearchIcon width={14} height={14} className="shrink-0 text-ink-3" />
              <input autoFocus value={text} onChange={(e) => setText(e.target.value)} placeholder="네임스페이스 찾기" aria-label="네임스페이스 찾기" className="min-w-0 flex-1 bg-transparent text-sm text-ink outline-none" />
            </label>
          </div>
          <div className="max-h-[360px] overflow-y-auto py-1">
            {!q ? (
              <button type="button" aria-current={url.namespace === null ? "true" : undefined} onClick={() => choose(null)} className="flex w-full items-center px-3 py-1.5 text-left text-sm font-semibold text-ink hover:bg-raised aria-[current=true]:bg-accent-soft">
                전체 네임스페이스
              </button>
            ) : null}
            {!q && recent.length > 0 ? (
              <>
                <p className="px-3 pt-2 pb-1 text-xs font-semibold text-ink-3">최근</p>
                <ul>{recent.map((r) => row(r, `recent-${r}`))}</ul>
              </>
            ) : null}
            <p className="px-3 pt-2 pb-1 text-xs font-semibold text-ink-3">{q ? `맞는 것 ${shown.length}` : `모두 ${items.length}`}</p>
            <ul>{shown.map((i) => row(i.namespace, i.namespace))}</ul>
          </div>
          <button type="button" aria-current={url.namespace === CLUSTER_NAMESPACE_PARAM ? "true" : undefined} onClick={() => choose(CLUSTER_NAMESPACE_PARAM)} className="flex w-full items-center border-t border-line px-3 py-2.5 text-left text-sm text-ink-2 hover:bg-raised aria-[current=true]:bg-accent-soft">
            클러스터 공통 (Node, PV 등)
          </button>
        </div>
      ) : null}
    </div>
  );
}

const AGO: readonly { label: string; ms: number }[] = [
  { label: "15분 전", ms: 15 * 60_000 },
  { label: "1시간 전", ms: 3_600_000 },
  { label: "어제 이 시각", ms: 24 * 3_600_000 },
];

/** datetime-local 입력의 값 (그 기기의 시간대) */
function localInput(ms: number): string {
  const d = new Date(ms - new Date(ms).getTimezoneOffset() * 60_000);
  return d.toISOString().slice(0, 16);
}

/** 시점 고르기: 지금, 몇 분 전, 최근 장애가 시작된 때, 정한 시각 */
function TimePicker() {
  const [url, update] = useUrlState();
  const now = useNow();
  const { open, box, setOpen } = useDropdown();
  const id = useId();
  const [when, setWhen] = useState("");
  // 개요가 이미 받는 24시간 장애를 같이 쓴다 (7일치를 따로 계산하게 하지 않는다). 열려 있는 동안 다시 받지 않는다.
  const incidents = useQuery({ ...incidentsQuery({ namespace: url.namespace, spanMs: 24 * 3_600_000, at: null }), enabled: open, refetchInterval: false, staleTime: 5 * 60_000 });
  const starts = (incidents.data?.items ?? [])
    .map((i) => ({ i, t: parseTime(i.start) }))
    .filter((x): x is { i: (typeof x)["i"]; t: number } => x.t !== null)
    .sort((a, b) => b.t - a.t)
    .slice(0, 3);
  const go = (ms: number | null) => {
    update({ at: ms === null ? null : toIso(ms), clip: null }, { replace: false });
    setOpen(false);
  };
  const past = url.atMs;
  const item = "flex w-full items-center gap-2 px-3 py-2 text-left text-sm text-ink hover:bg-raised";
  return (
    <div ref={box} className="relative min-w-0 border-l border-line-strong">
      <button
        type="button"
        aria-label={past === null ? "시점: 지금" : `시점: ${formatClock(past, now)}`}
        aria-expanded={open}
        aria-controls={id}
        onClick={() => {
          setWhen(localInput(past ?? now));
          setOpen(!open);
        }}
        className={`${SEGMENT} ${past === null ? "text-ink" : "bg-past-soft text-past"}`}
      >
        <RewindIcon width={14} height={14} className="shrink-0" />
        {past === null ? (
          <span>지금</span>
        ) : (
          <span className="flex items-baseline gap-1.5 whitespace-nowrap">
            <span className="tnum">{formatClock(past, now)}</span>
            <span className="text-xs font-normal max-lg:hidden">{formatRelative(past, now)}</span>
          </span>
        )}
        <ChevronDownIcon width={13} height={13} className="shrink-0 opacity-70" />
      </button>
      {open ? (
        <div id={id} role="dialog" aria-label="시점 고르기" className={PANEL}>
          <div className="py-1">
            <button type="button" aria-current={past === null ? "true" : undefined} onClick={() => go(null)} className={`${item} font-semibold aria-[current=true]:bg-accent-soft`}>
              지금
            </button>
            {AGO.map((a) => (
              <button key={a.label} type="button" onClick={() => go(now - a.ms)} className={item}>
                {a.label}
              </button>
            ))}
          </div>
          {starts.length > 0 ? (
            <div className="border-t border-line py-1">
              <p className="px-3 pt-1.5 pb-1 text-xs font-semibold text-ink-3">장애 시작</p>
              {starts.map(({ i, t }) => (
                <button key={i.id} type="button" onClick={() => go(t)} className={item}>
                  <span aria-hidden className={`h-2 w-2 shrink-0 rounded-full ${i.severe ? "bg-st-error" : "bg-st-degraded"}`} />
                  <span className="tnum shrink-0 font-semibold">{formatClock(t, now)}</span>
                  <span className="min-w-0 truncate text-ink-2">{`${i.root.namespace ? `${i.root.namespace}/` : ""}${i.root.name} ${i.reasons[0]?.reason ?? ""}`}</span>
                </button>
              ))}
            </div>
          ) : null}
          <form
            className="flex gap-2 border-t border-line p-2"
            onSubmit={(e) => {
              e.preventDefault();
              const ms = when ? new Date(when).getTime() : NaN;
              if (Number.isFinite(ms)) go(Math.min(ms, now));
            }}
          >
            <input type="datetime-local" aria-label="볼 시각" value={when} max={localInput(now)} onChange={(e) => setWhen(e.target.value)} className="h-9 min-w-0 flex-1 rounded-md border border-line-strong bg-surface px-2 text-sm text-ink" />
            <button type="submit" className="h-9 shrink-0 rounded-md bg-primary px-3 text-sm font-bold text-primary-ink hover:opacity-90">
              이 시각 보기
            </button>
          </form>
        </div>
      ) : null}
    </div>
  );
}

/** 보는 범위 한 줄: 클러스터 / 네임스페이스 / 시점. 화면에 따라 뒤의 둘은 빠진다 */
export function ScopeBar({ namespace, time }: { namespace: boolean; time: boolean }): ReactNode {
  return (
    <div role="group" aria-label="보는 범위" className="flex min-w-0 shrink items-stretch overflow-visible rounded-md border border-line-strong bg-surface">
      <ClusterPicker segment />
      {namespace ? <NamespacePicker /> : null}
      {time ? <TimePicker /> : null}
    </div>
  );
}
