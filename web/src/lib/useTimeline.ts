import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { metaQuery, timelineQuery } from "../api/queries";
import { useNow } from "./clock";
import { useUrlState } from "./params";
import { timelineNow, useRefreshAnchor, useRefreshSetting } from "./refresh";
import { TIMELINE_BUCKETS, parseTime, rangeMs, resolveWindow, toIso, type TimeWindow } from "./time";

/** 시간 막대와 개요의 활동 띠가 같이 쓰는 창과 집계. 같은 질의 키라 요청은 한 번만 나간다. */
export function useTimeline() {
  const [url] = useUrlState();
  const now = useNow();
  const meta = useQuery(metaQuery(url.at));
  const oldest = parseTime(meta.data?.oldest);
  const span = rangeMs(url.range);
  // 창의 오른쪽 끝은 갱신 주기에 맞춰서만 움직인다. 자동 갱신이 꺼져 있으면 마지막 새로고침 시각에 멈춘다.
  const setting = useRefreshSetting();
  const anchor = useRefreshAnchor();
  // 과거 시점을 볼 때도 같은 식을 써서, LIVE 와 과거를 오갈 때 막대의 칸이 밀리지 않게 한다.
  const edge = timelineNow(setting, now, anchor);
  // 구간을 골랐으면 창은 구간을 기준으로 잡는다. 재생하면서 커서가 움직여도 막대가 밀리지 않는다.
  const { clip } = url;
  const focus = clip ? (clip.from < edge - span ? (clip.from + clip.to) / 2 : null) : url.atMs;
  const win: TimeWindow = useMemo(
    () => resolveWindow({ now: edge, rangeMs: span, at: focus, oldest }),
    [edge, span, focus, oldest],
  );
  // 가장 오래된 기록(meta)이 오면 창이 잘려 키가 바뀐다. 그 전에 물으면 같은 막대를 두 번 받으므로 meta 를 기다린다.
  const timeline = useQuery({ ...timelineQuery(url.namespace, toIso(win.from), toIso(win.to), TIMELINE_BUCKETS), enabled: !meta.isPending });
  return { win, timeline, now, oldest };
}
