import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { metaQuery, timelineQuery } from "../api/queries";
import { useNow } from "./clock";
import { useUrlState } from "./params";
import { TIMELINE_BUCKETS, parseTime, rangeMs, resolveWindow, toIso, type TimeWindow } from "./time";

/** 시간 막대와 개요의 활동 띠가 같이 쓰는 창과 집계. 같은 질의 키라 요청은 한 번만 나간다. */
export function useTimeline() {
  const [url] = useUrlState();
  const now = useNow();
  const meta = useQuery(metaQuery(url.at));
  const oldest = parseTime(meta.data?.oldest);
  const span = rangeMs(url.range);
  const win: TimeWindow = useMemo(
    () => resolveWindow({ now, rangeMs: span, at: url.atMs, oldest }),
    [now, span, url.atMs, oldest],
  );
  const timeline = useQuery(timelineQuery(url.namespace, toIso(win.from), toIso(win.to), TIMELINE_BUCKETS));
  return { win, timeline, now, oldest };
}
