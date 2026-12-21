import { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import { useIsFetching, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { useUrlState } from "../lib/params";
import { REFRESH_OPTIONS, bumpRefreshAnchor, formatUpdated, isRefreshKey, setRefresh, useRefreshSetting } from "../lib/refresh";
import { RefreshIcon } from "./icons";

/** 화면에 쓰이고 있는 질의 중 가장 최근에 받은 시각 (ms). 없으면 0. */
function newestUpdate(client: QueryClient): number {
  let newest = 0;
  for (const q of client.getQueryCache().getAll()) {
    if (q.getObserversCount() > 0 && q.state.dataUpdatedAt > newest) newest = q.state.dataUpdatedAt;
  }
  return newest;
}

/**
 * 상단 바의 새로고침 버튼과 자동 갱신 주기.
 * 주기는 lib/refresh.ts 의 설정 하나이고, 모든 질의의 refetchInterval 이 거기서 나온다.
 */
export function RefreshControl() {
  const client = useQueryClient();
  const [url] = useUrlState();
  const setting = useRefreshSetting();
  const fetching = useIsFetching() > 0;
  const past = url.at !== null;

  const cache = client.getQueryCache();
  const updatedAt = useSyncExternalStore(
    useCallback((cb: () => void) => cache.subscribe(cb), [cache]),
    () => newestUpdate(client),
    () => 0,
  );
  // "N초 전" 이 흐르도록 5초마다 다시 그린다.
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), 5_000);
    return () => window.clearInterval(id);
  }, []);

  // 주기가 바뀌면 이미 걸려 있는 타이머를 새 주기로 다시 건다 (옵션을 다시 넣으면 관찰자가 주기를 다시 계산한다).
  useEffect(() => {
    for (const q of cache.getAll()) {
      for (const observer of q.observers) observer.setOptions(observer.options);
    }
  }, [setting, cache]);

  const refreshNow = () => {
    bumpRefreshAnchor();
    setNow(Date.now());
    void client.refetchQueries({ type: "active" });
  };

  return (
    <div className="flex shrink-0 items-center gap-2">
      <span className="tnum hidden text-sm text-ink-3 xl:inline" aria-live="off">
        {formatUpdated(updatedAt, Math.max(now, updatedAt))}
      </span>
      <button
        type="button"
        onClick={refreshNow}
        aria-busy={fetching}
        title="지금 화면의 데이터를 모두 다시 받습니다"
        aria-label="새로고침"
        className="inline-flex h-9 items-center gap-1.5 rounded-md border border-line-strong bg-surface px-2.5 text-sm font-bold text-ink hover:bg-raised sm:px-3"
      >
        <RefreshIcon width={15} height={15} className={fetching ? "animate-spin" : ""} />
        <span className="max-sm:hidden">새로고침</span>
      </button>
      <label className="flex items-center gap-1.5 text-sm max-sm:hidden text-ink-2" title={past ? "과거 시점은 바뀌지 않습니다" : "자동으로 다시 받는 주기"}>
        <span className="hidden shrink-0 2xl:inline">자동 갱신</span>
        <select
          value={setting}
          disabled={past}
          aria-label="자동 갱신 주기"
          onChange={(e) => {
            if (isRefreshKey(e.target.value)) setRefresh(e.target.value);
          }}
          className="h-9 rounded-md border border-line-strong bg-surface px-2 text-sm font-semibold text-ink hover:border-ink-3 disabled:cursor-not-allowed disabled:border-line disabled:text-ink-3"
        >
          {REFRESH_OPTIONS.map((o) => (
            <option key={o.key} value={o.key}>
              {o.key === "off" ? "자동 갱신 끔" : `${o.label}마다`}
            </option>
          ))}
        </select>
      </label>
      {past ? <span className="hidden text-xs text-ink-3 lg:inline">과거 시점은 바뀌지 않습니다</span> : null}
    </div>
  );
}
