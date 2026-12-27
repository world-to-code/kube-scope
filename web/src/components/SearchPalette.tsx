import { useEffect, useMemo, useRef, useState, type ReactNode, type SVGProps } from "react";
import { useNavigate } from "react-router";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { api } from "../api/client";
import type { Resource } from "../api/types";
import { useDebouncedCallback } from "../lib/hooks";
import { carrySearch, useUrlState } from "../lib/params";
import {
  AccessIcon,
  AuditIcon,
  ChangesIcon,
  ChatsIcon,
  ClusterIcon,
  CoinIcon,
  ConfigIcon,
  FileIcon,
  GearIcon,
  GearsIcon,
  GraphIcon,
  IncidentIcon,
  NetworkIcon,
  OverviewIcon,
  PlusIcon,
  PullRequestIcon,
  ReachIcon,
  RolloutIcon,
  SearchIcon,
  ShieldAlertIcon,
  ShieldIcon,
  StorageIcon,
  TerminalIcon,
  WorkloadIcon,
} from "./icons";
import { STATUS_TEXT } from "./statusClasses";

/** 찾기에 나오는 화면. 왼쪽 메뉴와 같은 이름 */
const SCREENS: readonly { label: string; icon: (p: SVGProps<SVGSVGElement>) => ReactNode; path: string; words?: string }[] = [
  { label: "개요", icon: OverviewIcon, path: "/" },
  { label: "비용", icon: CoinIcon, path: "/cost", words: "cost" },
  { label: "장애", icon: IncidentIcon, path: "/incidents", words: "incident" },
  { label: "배포 기록", icon: RolloutIcon, path: "/rollouts", words: "rollout deploy" },
  { label: "변경·이벤트", icon: ChangesIcon, path: "/explore?tab=changes", words: "기록 변화 이벤트 events changes" },
  { label: "수정안", icon: PullRequestIcon, path: "/fixes", words: "fix pr" },
  { label: "터미널", icon: TerminalIcon, path: "/terminal", words: "terminal shell" },
  { label: "채널", icon: ChatsIcon, path: "/channels", words: "slack chat 대화" },
  { label: "관계 그래프", icon: GraphIcon, path: "/explore", words: "graph" },
  { label: "워크로드", icon: WorkloadIcon, path: "/resources/workloads", words: "pod deployment" },
  { label: "네트워크", icon: NetworkIcon, path: "/resources/network", words: "service ingress" },
  { label: "구성", icon: ConfigIcon, path: "/resources/config", words: "configmap secret hpa" },
  { label: "저장소", icon: StorageIcon, path: "/resources/storage", words: "pvc pv" },
  { label: "클러스터", icon: ClusterIcon, path: "/clusters", words: "cluster" },
  { label: "애드온", icon: GearsIcon, path: "/resources/operators", words: "crd operator" },
  { label: "전체 종류", icon: SearchIcon, path: "/browse", words: "kinds" },
  { label: "리소스 만들기", icon: PlusIcon, path: "/create", words: "create yaml" },
  { label: "워크로드 보안", icon: ShieldIcon, path: "/security", words: "보안 security 격리" },
  { label: "네트워크 정책", icon: ReachIcon, path: "/network", words: "통신 network policy" },
  { label: "자세히 보기", icon: FileIcon, path: "/inspect", words: "inspect" },
  { label: "보안 관제", icon: ShieldAlertIcon, path: "/siem", words: "siem" },
  { label: "감사 기록", icon: AuditIcon, path: "/audit", words: "audit" },
  { label: "권한", icon: AccessIcon, path: "/access", words: "access rbac" },
  { label: "설정", icon: GearIcon, path: "/settings", words: "settings theme 테마" },
];

type Hit = { key: string; group: "리소스" | "화면"; go: string; render: React.ReactNode };

function isTyping(t: EventTarget | null): boolean {
  return t instanceof Element && Boolean(t.closest("input, textarea, select, [contenteditable=true], .xterm, .cm-editor"));
}

/** 리소스·화면 찾기: 상단 바의 칸, ⌘K(Ctrl+K) 나 / 로 연다 */
export function SearchPalette() {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setOpen(true);
      } else if (e.key === "/" && !e.metaKey && !e.ctrlKey && !e.altKey && !isTyping(e.target)) {
        e.preventDefault();
        setOpen(true);
      }
    };
    document.addEventListener("keydown", key);
    return () => document.removeEventListener("keydown", key);
  }, []);
  return (
    <>
      <button type="button" aria-label="리소스·화면 찾기" aria-keyshortcuts="Meta+K Control+K /" onClick={() => setOpen(true)} className="flex h-9 w-full min-w-0 max-w-[340px] items-center gap-2 rounded-md border border-line bg-raised px-3 text-sm text-ink-3 hover:border-line-strong hover:text-ink-2">
        <SearchIcon width={15} height={15} className="shrink-0" />
        <span className="truncate max-md:sr-only">리소스·화면 찾기</span>
        <kbd className="ml-auto shrink-0 rounded border border-line-strong px-1.5 font-mono text-[11px] text-ink-3 max-md:hidden">⌘K</kbd>
      </button>
      {open ? <Palette onClose={() => setOpen(false)} /> : null}
    </>
  );
}

function Palette({ onClose }: { onClose: () => void }) {
  const [url] = useUrlState();
  const navigate = useNavigate();
  const [text, setText] = useState("");
  const [active, setActive] = useState(0);
  const list = useRef<HTMLUListElement>(null);
  const q = text.trim();
  // 글자마다 묻지 않고, 치기를 잠깐 멈췄을 때 묻는다. 화면 이름은 바로 거른다.
  const [asked, setAsked] = useState("");
  const ask = useDebouncedCallback(setAsked, 150);
  useEffect(() => ask(q), [q, ask]);
  const resources = useQuery({
    queryKey: ["palette", asked, url.at] as const,
    queryFn: ({ signal }) => api.resources({ q: asked, limit: 8, ...(url.at ? { at: url.at } : {}) }, signal),
    enabled: asked.length >= 2 && q.length >= 2,
    placeholderData: keepPreviousData,
    staleTime: 10_000,
  });
  const carry = carrySearch(url);
  const hits = useMemo<Hit[]>(() => {
    const lower = q.toLowerCase();
    const res: Hit[] =
      q.length >= 2
        ? (resources.data?.items ?? []).map((r: Resource) => ({
            key: r.uid,
            group: "리소스",
            go: `/inspect/${encodeURIComponent(r.uid)}${carry}`,
            render: (
              <>
                <span className="min-w-0 truncate font-semibold text-ink">{r.name}</span>
                <span className="shrink-0 text-xs text-ink-3">{`${r.kind}${r.namespace ? ` · ${r.namespace}` : ""}`}</span>
                {r.status === "error" || r.status === "degraded" ? <span className={`ml-auto shrink-0 text-xs font-bold ${STATUS_TEXT[r.status]}`}>{r.status === "error" ? "오류" : "주의"}</span> : null}
              </>
            ),
          }))
        : [];
    const screens: Hit[] = SCREENS.filter((s) => !lower || s.label.toLowerCase().includes(lower) || (s.words ?? "").includes(lower))
      .slice(0, lower ? 6 : 8)
      .map((s) => {
        const [path, search = ""] = s.path.split("?");
        const sp = new URLSearchParams(carry);
        for (const [k, v] of new URLSearchParams(search)) sp.set(k, v);
        const qs = sp.toString();
        return { key: s.path, group: "화면", go: `${path}${qs ? `?${qs}` : ""}`, render: (
            <span className="flex items-center gap-2.5 font-semibold text-ink">
              <s.icon width={16} height={16} className="shrink-0 text-ink-3" aria-hidden />
              {s.label}
            </span>
          ),
        };
      });
    return [...res, ...screens];
  }, [q, resources.data, carry]);
  const at = Math.min(active, Math.max(0, hits.length - 1));
  const pick = (h: Hit | undefined) => {
    if (!h) return;
    onClose();
    void navigate(h.go);
  };
  useEffect(() => {
    list.current?.querySelector('[aria-selected="true"]')?.scrollIntoView?.({ block: "nearest" });
  }, [at]);

  let group = "";
  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center bg-scrim/50 px-3 pt-[12vh]" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div role="dialog" aria-modal="true" aria-label="찾기" className="pop-in flex max-h-[70vh] w-full max-w-[620px] flex-col overflow-hidden rounded-xl border border-line bg-surface shadow-pop">
        <label className="flex h-12 shrink-0 items-center gap-2.5 border-b border-line px-4">
          <SearchIcon width={16} height={16} className="shrink-0 text-ink-3" />
          <input
            autoFocus
            role="combobox"
            aria-expanded="true"
            aria-controls="palette-list"
            aria-activedescendant={hits[at] ? `palette-${at}` : undefined}
            aria-label="찾을 이름"
            placeholder="리소스 이름, 화면"
            value={text}
            onChange={(e) => {
              setText(e.target.value);
              setActive(0);
            }}
            onKeyDown={(e) => {
              if (e.key === "ArrowDown") {
                e.preventDefault();
                setActive(Math.min(at + 1, hits.length - 1));
              } else if (e.key === "ArrowUp") {
                e.preventDefault();
                setActive(Math.max(at - 1, 0));
              } else if (e.key === "Enter") {
                e.preventDefault();
                pick(hits[at]);
              } else if (e.key === "Escape") {
                e.preventDefault();
                onClose();
              }
            }}
            className="min-w-0 flex-1 bg-transparent text-base text-ink outline-none placeholder:text-ink-3"
          />
        </label>
        <ul ref={list} id="palette-list" role="listbox" aria-label="찾은 것" className="min-h-0 flex-1 overflow-y-auto py-1">
          {hits.map((h, i) => {
            const head = h.group !== group ? h.group : null;
            group = h.group;
            return (
              <li key={`${h.group}-${h.key}`} role="presentation">
                {head ? <p className="px-4 pt-2.5 pb-1 text-xs font-semibold text-ink-3">{head}</p> : null}
                <div id={`palette-${i}`} role="option" aria-selected={i === at} onMouseEnter={() => setActive(i)} onClick={() => pick(h)} className="flex cursor-pointer items-center gap-2 px-4 py-2 text-sm aria-selected:bg-accent-soft">
                  {h.render}
                </div>
              </li>
            );
          })}
          {q.length >= 2 && resources.isFetching && hits.every((h) => h.group !== "리소스") ? <li className="px-4 py-2 text-sm text-ink-3">찾는 중</li> : null}
          {hits.length === 0 && !resources.isFetching ? <li className="px-4 py-3 text-sm text-ink-3">맞는 것이 없습니다.</li> : null}
        </ul>
        <p className="flex shrink-0 items-center gap-3 border-t border-line px-4 py-2 text-xs text-ink-3">
          <span><kbd className="font-mono">↑↓</kbd> 고르기</span>
          <span><kbd className="font-mono">Enter</kbd> 열기</span>
          <span><kbd className="font-mono">Esc</kbd> 닫기</span>
        </p>
      </div>
    </div>
  );
}
