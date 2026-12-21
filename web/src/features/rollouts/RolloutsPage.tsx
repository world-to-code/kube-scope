import { useState } from "react";
import { Link, useSearchParams } from "react-router";
import { useQuery } from "@tanstack/react-query";
import { incidentsQuery, rolloutsQuery } from "../../api/queries";
import type { Incident, Rollout, RolloutSync } from "../../api/types";
import { ChevronRightIcon } from "../../components/icons";
import { KindBadge } from "../../components/KindBadge";
import { EmptyState, ErrorState, SkeletonRows } from "../../components/States";
import { TimeText } from "../../components/TimeText";
import { useNow } from "../../lib/clock";
import { namespaceLabel } from "../../lib/kinds";
import { useUrlState } from "../../lib/params";
import { incidentsLink } from "../../lib/recordLinks";
import { parseTime } from "../../lib/time";
import { DeployCommit, RolloutCommit } from "../../components/RolloutCommit";
import { replaySearch, rolloutDuration, rolloutWindow } from "../../lib/replay";

const HOUR = 3_600_000;
const SPANS = [
  { key: "1h", ms: HOUR, label: "1시간" },
  { key: "6h", ms: 6 * HOUR, label: "6시간" },
  { key: "24h", ms: 24 * HOUR, label: "24시간" },
] as const;
const DEFAULT_SPAN = "6h";

// 넓으면 표, 좁으면 한 건을 여러 줄로 쌓는다 (옆으로 밀지 않게).
const COLS = "lg:grid-cols-[minmax(0,1.3fr)_minmax(0,0.8fr)_minmax(0,1.4fr)_168px_minmax(150px,0.8fr)_72px_92px] lg:gap-4";
const ROW = `flex flex-wrap items-center gap-x-3 gap-y-1.5 px-5 py-3 lg:grid lg:min-h-[52px] lg:py-2 ${COLS}`;

/** 배포한 지 한 시간 안에 같은 워크로드에서 시작된 장애 수. 시간 순서만 본 것이라 원인이라고 하지 않는다. */
function troubleAfter(r: Rollout, incidents: readonly Incident[]): number {
  const at = parseTime(r.startedAt) ?? 0;
  return incidents.filter((i) => {
    const start = parseTime(i.start) ?? 0;
    return i.root.uid === r.workload.uid && start >= at && start <= at + HOUR;
  }).length;
}

function Row({ rollout, namespace, now, trouble }: { rollout: Rollout; namespace: string | null; now: number; trouble: number }) {
  const win = rolloutWindow(rollout, now);
  const unfinished = rollout.finishedAt === null;
  return (
    <li className="border-b border-line">
      {/* 줄 전체가 재연으로 간다: 이름의 링크를 줄 크기로 늘린다. 커밋·PR 링크는 그 위에 따로 있다. */}
      <div className={`group relative ${ROW} hover:bg-raised`}>
        <span className="flex min-w-0 items-center gap-2.5">
          <KindBadge kind={rollout.workload.kind} />
          <Link
            to={{ pathname: `/replay/${encodeURIComponent(rollout.workload.uid)}`, search: replaySearch({ namespace, from: win.from, to: win.to }) }}
            aria-label={`${rollout.workload.name} 재연 보기`}
            title={rollout.workload.name}
            className="truncate text-base font-bold text-ink after:absolute after:inset-0 focus-visible:outline-offset-2"
          >
            {rollout.workload.name}
          </Link>
        </span>
        <span className="truncate text-sm text-ink-2">{namespaceLabel(rollout.workload.namespace)}</span>
        <RolloutCommit rollout={rollout} />
        <TimeText iso={rollout.startedAt} />
        <span
          className={`tnum text-sm ${unfinished ? "text-ink-2" : "font-semibold text-ink"}`}
          title={unfinished ? "Deployment 가 다시 안정된 시각이 기록되지 않았습니다. 아직 진행 중이거나, 알 수 없는 경우입니다. 실패했다는 뜻은 아닙니다." : undefined}
        >
          {rolloutDuration(rollout)}
          {trouble > 0 ? (
            <Link
              to={incidentsLink(rollout.workload)}
              title="배포가 시작된 뒤 한 시간 안에 이 워크로드에서 시작된 장애입니다. 원인이라는 뜻은 아닙니다."
              className="relative z-10 block w-fit text-xs font-bold text-st-error hover:underline"
            >
              {`배포 뒤 장애 ${trouble}건`}
            </Link>
          ) : null}
        </span>
        <span className="tnum text-right text-sm text-ink">
          <span className="lg:hidden">Pod </span>
          {rollout.pods}
        </span>
        <span className="hidden h-8 items-center justify-end gap-1 text-sm font-bold whitespace-nowrap text-accent group-hover:underline lg:inline-flex">
          재연 보기
          <ChevronRightIcon width={14} height={14} />
        </span>
      </div>
    </li>
  );
}

const CHANGE_TEXT = { Created: "생성", Updated: "변경" } as const;

/** 새 ReplicaSet 없이 끝난 Argo CD 동기화. 바뀐 리소스 목록은 펼쳐 본다. */
function SyncRow({ sync }: { sync: RolloutSync }) {
  const [open, setOpen] = useState(false);
  const namespaces = [...new Set(sync.changed.map((c) => c.namespace))];
  const head = sync.changed.slice(0, 2).map((c) => `${c.kind} ${c.name}`).join(", ");
  const summary = `바뀐 리소스 ${sync.changed.length}개: ${head}${sync.changed.length > 2 ? ` 외 ${sync.changed.length - 2}개` : ""}`;
  return (
    <li className="border-b border-line" data-testid="rollout-sync">
      <div className={ROW}>
        <span className="flex min-w-0 items-center gap-2.5">
          <KindBadge kind="Application" />
          <span className="truncate text-base font-bold text-ink" title={sync.application.name}>
            {sync.application.name}
          </span>
        </span>
        <span className="truncate text-sm text-ink-2" title={namespaces.join(", ")}>
          {namespaces.map((n) => namespaceLabel(n)).join(", ")}
        </span>
        <DeployCommit deploy={sync} sub={summary} />
        <TimeText iso={sync.deployedAt} />
        <span className="text-sm text-ink-2" title="새 ReplicaSet 을 만들지 않은 배포입니다. Argo CD 가 동기화를 끝낸 시각을 보여 줍니다.">
          Argo CD 동기화
        </span>
        <span className="tnum text-right text-sm text-ink-3 max-lg:hidden">—</span>
        <button
          type="button"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
          className="inline-flex h-8 items-center justify-end gap-1 text-sm font-bold whitespace-nowrap text-accent hover:underline"
        >
          {open ? "접기" : "바뀐 것 보기"}
        </button>
      </div>
      {open ? (
        <ul aria-label={`${sync.application.name} 동기화로 바뀐 리소스`} className="unfold flex flex-wrap gap-x-5 gap-y-1 px-5 pb-3 pl-14 text-sm text-ink-2">
          {sync.changed.map((c) => (
            <li key={c.uid} className="flex items-center gap-2">
              <KindBadge kind={c.kind} />
              <span className="text-ink">{c.name}</span>
              <span className="text-xs text-ink-3">{CHANGE_TEXT[c.change] ?? c.change}</span>
            </li>
          ))}
        </ul>
      ) : null}
    </li>
  );
}

export default function RolloutsPage() {
  const [url] = useUrlState();
  const [sp, setSp] = useSearchParams();
  const now = useNow();
  const span = SPANS.find((s) => s.key === sp.get("span")) ?? SPANS.find((s) => s.key === DEFAULT_SPAN) ?? SPANS[1];
  const query = useQuery(rolloutsQuery({ namespace: url.namespace, spanMs: span.ms, at: url.at }));
  const items = query.data?.items ?? [];
  const incidents = useQuery(incidentsQuery({ namespace: url.namespace, spanMs: span.ms, at: url.at })).data?.items ?? [];
  const syncs = query.data?.syncs ?? [];
  // 새 ReplicaSet 배포와 Argo CD 동기화를 한 줄로 시간순(최신 먼저)
  const entries = [
    ...items.map((r) => ({ at: r.startedAt, key: `r-${r.replicaSet.uid}-${r.startedAt}`, rollout: r as Rollout | null, sync: null as RolloutSync | null })),
    ...syncs.map((y) => ({ at: y.deployedAt, key: `s-${y.application.uid}-${y.deployedAt}`, rollout: null, sync: y })),
  ].sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
  const scope = url.namespace ? `${namespaceLabel(url.namespace)} 네임스페이스의 ` : "";
  const until = url.at ? "보고 있는 시점까지 " : "최근 ";

  const setSpan = (key: string) =>
    setSp(
      (prev) => {
        const next = new URLSearchParams(prev);
        if (key === DEFAULT_SPAN) next.delete("span");
        else next.set("span", key);
        return next;
      },
      { replace: true },
    );

  return (
    <div className="flex h-full min-h-0 flex-col bg-surface">
      <div className="flex shrink-0 flex-wrap items-center gap-x-4 gap-y-2 border-b border-line px-5 py-3">
        <p className="min-w-0 text-sm text-ink-2">
          <span className="font-bold text-ink">
            {scope}
            {until}
            {span.label} 동안 시작된 배포{query.data ? ` ${entries.length}건` : ""}
          </span>
          <span className="ml-2">새 ReplicaSet 을 만든 배포와 Argo CD 동기화</span>
        </p>
        <div role="group" aria-label="구간" className="ml-auto inline-flex shrink-0 overflow-hidden rounded-md border border-line-strong">
          {SPANS.map((s) => (
            <button
              key={s.key}
              type="button"
              aria-pressed={s.key === span.key}
              onClick={() => setSpan(s.key)}
              className={`h-8 border-l border-line-strong px-3 text-sm font-semibold first:border-l-0 ${s.key === span.key ? "bg-ink text-surface" : "bg-surface text-ink-2 hover:bg-raised"}`}
            >
              {s.label}
            </button>
          ))}
        </div>
      </div>

      {query.isPending ? (
        <SkeletonRows rows={8} height={52} />
      ) : query.isError && !query.data ? (
        <ErrorState error={query.error} onRetry={() => void query.refetch()} />
      ) : entries.length === 0 ? (
        <EmptyState
          title={`${until}${span.label} 동안 시작된 배포가 없습니다`}
          hint={
            <>
              여기서 배포는 <strong>Deployment 가 새 ReplicaSet 을 만든 때</strong>(이미지나 설정이 바뀌어 Pod 를 새로 띄우는 경우)와 <strong>Argo CD 동기화로 리소스가 바뀐 때</strong>를
              말합니다. Argo CD 밖에서 Pod 수만 늘리거나 줄인 것, StatefulSet·DaemonSet 의 변화는 여기에 나오지 않습니다 — 그런 것은 리소스 상세의 "재연 보기" 로 볼 수 있습니다.
            </>
          }
          action={
            span.key !== "24h" ? (
              <button type="button" onClick={() => setSpan("24h")} className="inline-flex h-9 items-center rounded-md border border-line-strong bg-surface px-3 text-sm font-bold hover:bg-raised">
                24시간으로 넓혀 보기
              </button>
            ) : undefined
          }
        />
      ) : (
        <div className="min-h-0 flex-1 overflow-auto">
          <div className="lg:min-w-[980px]">
            <div className={`hidden items-center px-5 lg:grid ${COLS} sticky top-0 z-10 h-10 border-b border-line-strong bg-raised text-xs font-semibold text-ink-2`}>
              <span>워크로드</span>
              <span>네임스페이스</span>
              <span>커밋 · 새 ReplicaSet</span>
              <span>시작 시각</span>
              <span>걸린 시간</span>
              <span className="text-right">Pod 수</span>
              <span />
            </div>
            <ul aria-label="배포 기록">
              {entries.map((e) =>
                e.rollout ? <Row key={e.key} rollout={e.rollout} namespace={url.namespace} now={now} trouble={troubleAfter(e.rollout, incidents)} /> : e.sync ? <SyncRow key={e.key} sync={e.sync} /> : null,
              )}
            </ul>
            {query.data?.truncated ? <p className="px-5 py-3 text-sm text-ink-3">배포가 많아 최근 것만 보여 줍니다. 구간을 줄이거나 네임스페이스를 고르세요.</p> : null}
            {query.isError ? <p className="px-5 py-3 text-sm text-st-error">갱신에 실패해 이전 결과를 보여 주고 있습니다.</p> : null}
          </div>
        </div>
      )}
    </div>
  );
}
