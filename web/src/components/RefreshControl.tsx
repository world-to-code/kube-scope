import { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import { useIsFetching, useQueryClient, type QueryClient } from "@tanstack/react-query";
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
 * 상단 바의 새로고침 단추. 마지막으로 받은 시각은 단추의 제목에 있다.
 * 주기는 lib/refresh.ts 의 설정 하나이고, 모든 질의의 refetchInterval 이 거기서 나온다.
 */
export function RefreshControl() {
  const client = useQueryClient();
  const setting = useRefreshSetting();
  const fetching = useIsFetching() > 0;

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
    <button
      type="button"
      onClick={refreshNow}
      aria-busy={fetching}
      title={`지금 화면의 데이터를 모두 다시 받습니다 (${formatUpdated(updatedAt, Math.max(now, updatedAt))})`}
      aria-label="새로고침"
      className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-md border border-line-strong bg-surface text-ink-2 hover:bg-raised hover:text-ink"
    >
      <RefreshIcon width={16} height={16} className={fetching ? "animate-spin" : ""} />
    </button>
  );
}

/** 자동 갱신 주기 고르기. 계정 메뉴와 설정 화면에 둔다 */
export function RefreshSelect({ className = "" }: { className?: string }) {
  const setting = useRefreshSetting();
  return (
    <select
      value={setting}
      aria-label="자동 갱신 주기"
      onChange={(e) => {
        if (isRefreshKey(e.target.value)) setRefresh(e.target.value);
      }}
      className={`h-8 rounded-md border border-line-strong bg-surface px-2 text-sm font-semibold text-ink hover:border-ink-3 ${className}`}
    >
      {REFRESH_OPTIONS.map((o) => (
        <option key={o.key} value={o.key}>
          {o.key === "off" ? "끔" : `${o.label}마다`}
        </option>
      ))}
    </select>
  );
}
