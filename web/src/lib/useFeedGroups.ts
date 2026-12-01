import { useCallback, useMemo, useState } from "react";
import type { ResourceRef } from "../api/types";
import { feedRows } from "./rootGroups";
import { useStoredFlag } from "./storage";

/** 변화 기록과 이벤트가 함께 쓴다. */
const GROUP_FEEDS = "kubescope.feeds.grouped";

type Read<T> = (item: T) => { key: string; ts: number; root: ResourceRef };

/** 목록을 워크로드별 묶음으로 편다. read 는 바뀌지 않는 함수여야 한다. */
export function useFeedGroups<T>(items: readonly T[], read: Read<T>, more: boolean) {
  const [grouped, setGrouped] = useStoredFlag(GROUP_FEEDS, true);
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set());
  const rows = useMemo(
    () => (grouped ? feedRows(items, read, expanded, more) : items.map((item) => ({ type: "item" as const, key: read(item).key, item, inner: false }))),
    [grouped, items, read, expanded, more],
  );
  const toggle = useCallback(
    (group: readonly T[], open: boolean) =>
      setExpanded((prev) => {
        const next = new Set(prev);
        for (const it of group) {
          if (open) next.add(read(it).key);
          else next.delete(read(it).key);
        }
        return next;
      }),
    [read],
  );
  return { grouped, setGrouped, rows, toggle };
}
