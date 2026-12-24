import { Link } from "react-router";
import { useQuery } from "@tanstack/react-query";
import { api } from "../../api/client";
import { incidentsQuery, rolloutsQuery } from "../../api/queries";
import type { ResourceRef } from "../../api/types";

type Target = Pick<ResourceRef, "namespace" | "name"> & { kind: string };
const same = (a: Pick<ResourceRef, "namespace" | "name" | "kind">, b: Target) => a.kind === b.kind && a.namespace === b.namespace && a.name === b.name;
import { IncidentIcon, PullRequestIcon, RolloutIcon } from "../../components/icons";
import { headline } from "../../lib/incidents";
import { carrySearch, useUrlState } from "../../lib/params";
import { changesText, rolloutId } from "../../lib/rollouts";
import { formatLasted, parseTime } from "../../lib/time";
import type { TimelineExtra } from "../explorer/Timeline";

const DAY = 24 * 3_600_000;
const LINK = "hover:underline";

/**
 * 기록 탭의 시간 줄에 끼우는 배포, 장애, 수정안. 모두 워크로드에 붙는다 (Pod 를 보면 그 워크로드의 것).
 * 배포는 하루, 장애는 이레 안. 읽지 못하면(권한 등) 그 종류만 빠진다.
 */
export function useRecordExtras(workload: Target, self: ResourceRef, on: boolean): TimelineExtra[] {
  const [url] = useUrlState();
  const ns = workload.namespace || null;
  const deploys = useQuery({ ...rolloutsQuery({ namespace: ns, spanMs: DAY, at: url.at }), enabled: on && workload.kind === "Deployment" && ns !== null });
  const incidents = useQuery({ ...incidentsQuery({ namespace: ns, spanMs: 7 * DAY, at: url.at }), enabled: on && ns !== null });
  const fixes = useQuery({
    queryKey: ["inspectFixes", workload.namespace, workload.kind, workload.name] as const,
    queryFn: ({ signal }) => api.fixes({ namespace: workload.namespace, kind: workload.kind, name: workload.name }, signal),
    enabled: on && ns !== null,
    retry: false,
    staleTime: 30_000,
  });
  const out: TimelineExtra[] = [];
  for (const d of deploys.data?.items ?? []) {
    if (!same(d.workload, workload)) continue;
    const commit = d.origin?.commit;
    const sha = d.origin?.revision?.slice(0, 7);
    const took = d.finishedAt ? (parseTime(d.finishedAt) ?? 0) - (parseTime(d.startedAt) ?? 0) : null;
    const sub = [commit?.title, d.origin ? (d.origin.automated ? "Argo CD 자동 동기화" : "Argo CD 동기화") : null, changesText(d.changes) || null, took !== null && took > 0 ? formatLasted(took) : d.finishedAt ? null : "진행 중"].filter(Boolean).join(" · ");
    out.push({
      key: `d-${rolloutId(d)}`,
      iso: d.startedAt,
      tone: "bg-raised",
      icon: <RolloutIcon width={14} height={14} className="text-ink-2" />,
      title: (
        <Link to={{ pathname: `/rollouts/${encodeURIComponent(rolloutId(d))}`, search: carrySearch(url) }} className={LINK}>
          배포 {sha ?? d.replicaSet.name}
        </Link>
      ),
      sub: sub || undefined,
    });
  }
  for (const i of incidents.data?.items ?? []) {
    if (!same(i.root, workload) && !i.members.some((m) => same(m.resource, workload) || m.resource.uid === self.uid)) continue;
    const link = { pathname: `/incidents/${encodeURIComponent(i.id)}`, search: carrySearch(url) };
    out.push({
      key: `i-${i.id}`,
      iso: i.start,
      tone: "bg-st-error-soft",
      icon: <IncidentIcon width={14} height={14} className="text-st-error" />,
      title: (
        <Link to={link} className={`text-st-error ${LINK}`}>
          장애 시작
        </Link>
      ),
      sub: `${headline(i)}${i.end ? "" : " · 이어지는 중"}`,
    });
    if (i.end) {
      out.push({
        key: `i-${i.id}-end`,
        iso: i.end,
        tone: "bg-st-healthy-soft",
        icon: <IncidentIcon width={14} height={14} className="text-st-healthy" />,
        title: (
          <Link to={link} className={LINK}>
            장애 끝
          </Link>
        ),
        sub: `${formatLasted((parseTime(i.end) ?? 0) - (parseTime(i.start) ?? 0))} 동안`,
      });
    }
  }
  for (const f of fixes.data?.items ?? []) {
    out.push({
      key: `f-${f.id}`,
      iso: f.createdAt,
      tone: "bg-accent-soft",
      icon: <PullRequestIcon width={14} height={14} className="text-accent" />,
      title: (
        <Link to={{ pathname: `/fixes/${encodeURIComponent(f.id)}`, search: carrySearch(url) }} className={LINK}>
          수정안{f.pr ? ` #${f.pr}` : ""} 만듦
        </Link>
      ),
      sub: [f.title, f.label].filter(Boolean).join(" · "),
    });
  }
  return out;
}
