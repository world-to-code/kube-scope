import { useEffect, useId, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link, useNavigate } from "react-router";
import {
  accessMeQuery,
  clustersQuery,
  meQuery,
  metaQuery,
} from "../api/queries";
import type { ClusterEntry } from "../api/types";
import { useCluster } from "../lib/cluster";
import { useNow } from "../lib/clock";
import { connection } from "../lib/clusterGlance";
import { switchCluster } from "../lib/switchCluster";
import { ChevronDownIcon } from "./icons";

export function Dot({ live }: { live: boolean }) {
  return (
    <span
      aria-hidden
      className={`inline-block h-2 w-2 shrink-0 rounded-full ${live ? "bg-st-healthy" : "bg-st-unknown"}`}
    />
  );
}

/**
 * 상단 클러스터 메뉴. 지금 보는 클러스터를 늘 보이고, 누르면 목록이 펼쳐진다.
 * 이름을 누르면 그 클러스터로 바꾸고, 여러 개를 골라 함께 볼 수 있다 (/clusters).
 * 다른 클러스터는 최고 관리자만 본다 (권한에 아직 클러스터 범위가 없다).
 */
/** segment 면 보는 범위 줄의 첫 칸으로 그린다 (테두리 없이) */
export function ClusterPicker({ segment = false }: { segment?: boolean } = {}) {
  const me = useQuery(meQuery());
  const loggedIn = Boolean(me.data?.user);
  const access = useQuery({
    ...accessMeQuery(),
    retry: false,
    enabled: loggedIn,
  });
  const root = loggedIn && access.data?.root === true;
  const list = useQuery({ ...clustersQuery(), enabled: root });
  const meta = useQuery(metaQuery(null));
  const cluster = useCluster();
  const now = useNow();
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  const box = useRef<HTMLDivElement>(null);
  const id = useId();

  useEffect(() => {
    if (!open) return;
    const away = (e: MouseEvent) => {
      if (
        box.current &&
        e.target instanceof Node &&
        !box.current.contains(e.target)
      )
        setOpen(false);
    };
    const esc = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", away);
    document.addEventListener("keydown", esc);
    return () => {
      document.removeEventListener("mousedown", away);
      document.removeEventListener("keydown", esc);
    };
  }, [open]);

  const items = list.data?.items ?? [];
  const current =
    cluster || meta.data?.clusterId || items.find((c) => c.local)?.id || "";
  if (!current) return null;
  const local = items.find((c) => c.local)?.id ?? (cluster ? "" : current);
  const shown: ClusterEntry[] =
    items.length > 0 ? items : [{ id: current, local: !cluster }];
  const currentEntry = shown.find((c) => c.id === current) ?? {
    id: current,
    local: !cluster,
  };
  const many = root && shown.length > 1;
  const toggle = (cid: string) => {
    const next = new Set(picked);
    if (next.has(cid)) next.delete(cid);
    else next.add(cid);
    setPicked(next);
  };
  const go = (cid: string) => {
    setOpen(false);
    if (cid !== current) switchCluster(cid === local ? "" : cid);
  };

  return (
    <div ref={box} className="relative min-w-0">
      <button
        type="button"
        aria-expanded={open}
        aria-controls={id}
        aria-label={`클러스터 ${current}`}
        onClick={() => setOpen(!open)}
        className={
          segment
            ? `flex h-9 max-w-[220px] min-w-0 items-center gap-2 rounded-l-md px-3 text-sm font-semibold hover:bg-raised focus-visible:outline-offset-[-2px] ${cluster ? "bg-accent-soft text-accent" : "text-ink"}`
            : `flex h-9 max-w-[240px] min-w-0 items-center gap-2 rounded-md border px-2.5 text-sm font-semibold hover:border-ink-3 ${
                cluster
                  ? "border-accent bg-accent-soft text-accent"
                  : "border-line-strong bg-surface text-ink"
              }`
        }
      >
        <span className={segment ? "sr-only" : "shrink-0 font-normal text-ink-2"}>클러스터</span>
        <Dot live={connection(currentEntry, now).live} />
        <span className="truncate">{current}</span>
        {segment ? (
          <ChevronDownIcon width={13} height={13} aria-hidden className="shrink-0 text-ink-3" />
        ) : (
          <span aria-hidden className="text-ink-3">
            ▾
          </span>
        )}
      </button>
      {open ? (
        <div
          id={id}
          role="dialog"
          aria-label="클러스터 고르기"
          className="pop-in absolute top-full left-0 z-40 mt-2 w-[320px] max-w-[calc(100vw-24px)] origin-top-left overflow-hidden rounded-lg border border-line bg-surface shadow-lg"
        >
          <ul className="max-h-[320px] overflow-y-auto py-1">
            {shown.map((c) => {
              const st = connection(c, now);
              return (
                <li
                  key={c.id}
                  className={`flex items-center gap-2 px-3 py-1 ${c.id === current ? "bg-raised" : ""}`}
                >
                  {many ? (
                    <input
                      type="checkbox"
                      aria-label={`${c.id} 함께 보기에 넣기`}
                      checked={picked.has(c.id)}
                      onChange={() => toggle(c.id)}
                      className="h-4 w-4 shrink-0 accent-accent"
                    />
                  ) : null}
                  <button
                    type="button"
                    onClick={() => go(c.id)}
                    aria-current={c.id === current ? "true" : undefined}
                    className="flex min-w-0 flex-1 items-center gap-2 rounded px-1 py-1.5 text-left hover:bg-raised"
                  >
                    <Dot live={st.live} />
                    <span className="truncate text-sm font-semibold text-ink">
                      {c.id}
                    </span>
                    <span className="ml-auto shrink-0 text-xs text-ink-3">
                      {st.text}
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
          <div className="flex flex-col gap-2 border-t border-line px-3 py-2 text-sm">
            {many ? (
              <button
                type="button"
                disabled={picked.size < 2}
                onClick={() => {
                  setOpen(false);
                  navigate(
                    `/clusters?ids=${encodeURIComponent([...picked].join(","))}`,
                  );
                }}
                className="h-8 rounded-md bg-primary px-3 font-bold text-primary-ink disabled:cursor-not-allowed disabled:opacity-40"
              >
                {picked.size < 2
                  ? "두 개 이상 고르면 함께 봅니다"
                  : `함께 보기 (${picked.size})`}
              </button>
            ) : null}
            <div className="flex items-center justify-between gap-2">
              <Link
                to="/clusters"
                onClick={() => setOpen(false)}
                className="font-semibold text-accent hover:underline"
              >
                클러스터 한눈에
              </Link>
              {root ? (
                <Link
                  to="/access?view=clusters"
                  onClick={() => setOpen(false)}
                  className="font-semibold text-accent hover:underline"
                >
                  클러스터 추가
                </Link>
              ) : null}
            </div>
            {!root ? (
              <p className="text-xs text-ink-3">
                다른 클러스터는 최고 관리자가 봅니다.
              </p>
            ) : null}
          </div>
        </div>
      ) : null}
    </div>
  );
}
