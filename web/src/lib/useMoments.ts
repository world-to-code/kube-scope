import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { momentsQuery } from "../api/queries";
import { useUrlState } from "./params";
import { aroundTime, buildMoments, warningsByUid, type Clip } from "./moments";
import { useStoredFlag } from "./storage";
import { TIMELINE_BUCKETS, rangeMs, toIso } from "./time";

/**
 * 고른 구간(없으면 고른 시점의 앞뒤)에서 일어난 일. LIVE 이고 구간도 없으면 비어 있다.
 * 시간 막대와 그래프가 같이 쓴다 (같은 질의 키라 요청은 한 번만 나간다).
 */
export function useMoments() {
  const [url] = useUrlState();
  const [all, setAll] = useStoredFlag("kubescope.moments.all", false);
  const stepMs = rangeMs(url.range) / TIMELINE_BUCKETS;
  const { clip, atMs } = url;
  // 끝이 미래여도 서버는 있는 것만 돌려주므로 지금 시각에 묶지 않는다 (묶으면 질의 키가 계속 바뀐다).
  const span: Clip | null = useMemo(
    () => clip ?? (atMs === null ? null : aroundTime(atMs, stepMs, Number.POSITIVE_INFINITY)),
    [clip, atMs, stepMs],
  );
  const query = useQuery(momentsQuery(url.namespace, span ? toIso(span.from) : "", span ? toIso(span.to) : ""));
  const data = span ? query.data : undefined;
  const moments = useMemo(() => (data ? buildMoments(data.events, data.changes, all) : []), [data, all]);
  const warnings = useMemo(() => warningsByUid(moments), [moments]);
  return { span, query, moments, warnings, truncated: data?.truncated ?? false, all, setAll };
}
