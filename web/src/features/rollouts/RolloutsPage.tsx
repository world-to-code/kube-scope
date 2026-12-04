import { Link, useSearchParams } from "react-router";
import { useQuery } from "@tanstack/react-query";
import { rolloutsQuery } from "../../api/queries";
import type { Rollout } from "../../api/types";
import { ChevronRightIcon } from "../../components/icons";
import { KindBadge } from "../../components/KindBadge";
import { EmptyState, ErrorState, SkeletonRows } from "../../components/States";
import { TimeText } from "../../components/TimeText";
import { useNow } from "../../lib/clock";
import { namespaceLabel } from "../../lib/kinds";
import { useUrlState } from "../../lib/params";
import { replaySearch, rolloutDuration, rolloutWindow, shortRevision } from "../../lib/replay";

const HOUR = 3_600_000;
const SPANS = [
  { key: "1h", ms: HOUR, label: "1시간" },
  { key: "6h", ms: 6 * HOUR, label: "6시간" },
  { key: "24h", ms: 24 * HOUR, label: "24시간" },
] as const;
const DEFAULT_SPAN = "6h";

const GRID = "grid grid-cols-[minmax(0,1.3fr)_minmax(0,0.8fr)_minmax(0,1.4fr)_168px_minmax(150px,0.8fr)_72px_92px] items-center gap-4 px-5";

/** 어느 커밋의 배포였나. 원본 커밋(앱 저장소)을 찾았으면 그것을 앞세운다. 모르면 ReplicaSet 이름만. 행 전체가 링크라 여기에는 링크를 두지 않는다. */
function RolloutCommit({ rollout }: { rollout: Rollout }) {
  const o = rollout.origin;
  if (!o) {
    return (
      <span className="truncate text-sm text-ink-2" title={rollout.replicaSet.name}>
        {rollout.replicaSet.name}
      </span>
    );
  }
  const shown = o.commit?.source ?? o.commit;
  const refs = shown ? [...shown.pulls.map((p) => `PR #${p.number}`), ...(shown.issues ?? []).map((i) => `이슈 #${i.number}`)] : [];
  return (
    <span className="flex min-w-0 flex-col" data-testid="rollout-commit">
      <span className="truncate text-sm text-ink" title={shown?.title}>
        <span className="font-mono font-bold">{shortRevision(shown?.sha ?? o.revision)}</span>
        {shown ? ` ${shown.title}` : ""}
      </span>
      <span className="truncate text-xs text-ink-3" title={rollout.replicaSet.name}>
        {refs.length > 0 ? `${refs.join(" · ")} · ` : shown ? "직접 커밋 · " : ""}
        {rollout.replicaSet.name}
      </span>
    </span>
  );
}

function Row({ rollout, namespace, now }: { rollout: Rollout; namespace: string | null; now: number }) {
  const win = rolloutWindow(rollout, now);
  const unfinished = rollout.finishedAt === null;
  return (
    <li className="border-b border-line">
      <Link
        to={{ pathname: `/replay/${encodeURIComponent(rollout.workload.uid)}`, search: replaySearch({ namespace, from: win.from, to: win.to }) }}
        className={`group ${GRID} min-h-[52px] py-2 hover:bg-raised focus-visible:outline-offset-[-2px]`}
      >
        <span className="flex min-w-0 items-center gap-2.5">
          <KindBadge kind={rollout.workload.kind} />
          <span className="truncate text-base font-bold text-ink" title={rollout.workload.name}>
            {rollout.workload.name}
          </span>
        </span>
        <span className="truncate text-sm text-ink-2">{namespaceLabel(rollout.workload.namespace)}</span>
        <RolloutCommit rollout={rollout} />
        <TimeText iso={rollout.startedAt} />
        <span
          className={`tnum text-sm ${unfinished ? "text-ink-2" : "font-semibold text-ink"}`}
          title={unfinished ? "Deployment 가 다시 안정된 시각이 기록되지 않았습니다. 아직 진행 중이거나, 알 수 없는 경우입니다. 실패했다는 뜻은 아닙니다." : undefined}
        >
          {rolloutDuration(rollout)}
        </span>
        <span className="tnum text-right text-sm text-ink">{rollout.pods}</span>
        <span className="inline-flex h-8 items-center justify-end gap-1 text-sm font-bold whitespace-nowrap text-accent group-hover:underline">
          재연 보기
          <ChevronRightIcon width={14} height={14} />
        </span>
      </Link>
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
            {span.label} 동안 시작된 배포{query.data ? ` ${items.length}건` : ""}
          </span>
          <span className="ml-2">배포 = Deployment 가 새 ReplicaSet 을 만든 때. 행을 누르면 그때 일어난 일을 순서대로 다시 봅니다.</span>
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
      ) : items.length === 0 ? (
        <EmptyState
          title={`${until}${span.label} 동안 시작된 배포가 없습니다`}
          hint={
            <>
              여기서 배포는 <strong>Deployment 가 새 ReplicaSet 을 만든 때</strong>를 말합니다 (이미지나 설정이 바뀌어 Pod 를 새로 띄우는 경우). Pod 수만 늘리거나 줄인 것, StatefulSet·DaemonSet 의
              변화는 여기에 나오지 않습니다 — 그런 것은 리소스 상세의 "재연 보기" 로 볼 수 있습니다.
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
          <div className="min-w-[980px]">
            <div className={`${GRID} sticky top-0 z-10 h-10 border-b border-line-strong bg-raised text-xs font-semibold text-ink-2`}>
              <span>워크로드</span>
              <span>네임스페이스</span>
              <span>커밋 · 새 ReplicaSet</span>
              <span>시작 시각</span>
              <span>걸린 시간</span>
              <span className="text-right">Pod 수</span>
              <span />
            </div>
            <ul aria-label="배포 기록">
              {items.map((r) => (
                <Row key={`${r.replicaSet.uid}-${r.startedAt}`} rollout={r} namespace={url.namespace} now={now} />
              ))}
            </ul>
            {query.data?.truncated ? <p className="px-5 py-3 text-sm text-ink-3">배포가 많아 최근 것만 보여 줍니다. 구간을 줄이거나 네임스페이스를 고르세요.</p> : null}
            {query.isError ? <p className="px-5 py-3 text-sm text-st-error">갱신에 실패해 이전 결과를 보여 주고 있습니다.</p> : null}
          </div>
        </div>
      )}
    </div>
  );
}
