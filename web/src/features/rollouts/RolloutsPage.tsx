import { Link, useLocation, useSearchParams } from "react-router";
import { useQuery } from "@tanstack/react-query";
import { incidentsQuery, rolloutsQuery } from "../../api/queries";
import type { Incident, Rollout } from "../../api/types";
import { ChevronRightIcon } from "../../components/icons";
import { KindBadge } from "../../components/KindBadge";
import { MidName } from "../../components/MidName";
import { EmptyState, ErrorState, SkeletonRows } from "../../components/States";
import { StatusIcon } from "../../components/StatusIcon";
import { TimeText } from "../../components/TimeText";
import { useNow } from "../../lib/clock";
import { headline } from "../../lib/incidents";
import { namespaceLabel } from "../../lib/kinds";
import { useUrlState } from "../../lib/params";
import { DEFAULT_SPAN, SPANS, changesText, commitOf, deployer, entriesOf, entryMatches, resultOf, type Entry, type Result } from "../../lib/rollouts";
import { useSearchText } from "../../lib/useSearchText";

const NO_ITEMS: Rollout[] = [];
const NO_INCIDENTS: Incident[] = [];

/** 바뀐 것 한 줄: 커밋 제목, 그다음 이미지 변화. 둘 다 모르면 새 ReplicaSet 이름. */
function Changed({ entry }: { entry: Entry }) {
  const commit = commitOf(entry.rollout ? entry.rollout.origin : entry.sync);
  const changed = entry.sync?.changed ?? [];
  const what = entry.rollout
    ? changesText(entry.rollout.changes)
    : `리소스 ${changed.length}개 바뀜: ${changed.slice(0, 2).map((c) => `${c.kind} ${c.name}`).join(", ")}${changed.length > 2 ? ` 외 ${changed.length - 2}개` : ""}`;
  if (!commit && !what) return <span className="truncate text-sm text-ink-3">{`새 ReplicaSet ${entry.rollout?.replicaSet.name ?? ""}`}</span>;
  return (
    <span className="flex min-w-0 flex-wrap items-baseline gap-x-3 text-sm">
      {commit ? (
        <span className="max-w-full min-w-0 truncate text-ink" title={commit.title || undefined}>
          {commit.title || <span className="font-mono">{commit.sha}</span>}
          {commit.pull !== null ? <span className="text-ink-3">{` #${commit.pull}`}</span> : null}
        </span>
      ) : null}
      {what ? <span className="max-w-full min-w-0 truncate text-ink-2">{what}</span> : null}
    </span>
  );
}

/** 목록의 한 줄: 어디에, 무엇이 바뀌었고, 어떻게 끝났나. 나머지는 상세에 있다. */
function Row({ entry, result, search }: { entry: Entry; result: Result | null; search: string }) {
  const target = entry.rollout?.workload ?? entry.sync?.application;
  if (!target) return null;
  const spaces = entry.sync ? [...new Set(entry.sync.changed.map((c) => c.namespace))] : [target.namespace];
  const trouble = result?.incidents[0];
  const ended = result ? result.text : deployer(target).sync;
  const strong = result?.outcome === "done" || result?.outcome === "running";
  return (
    <li className="border-b border-line" data-outcome={result?.outcome ?? "sync"}>
      <Link to={{ pathname: `/rollouts/${encodeURIComponent(entry.id)}`, search }} className="grid grid-cols-[20px_minmax(0,1fr)_16px] items-start gap-x-3 px-4 py-3 hover:bg-raised focus-visible:outline-offset-[-2px] sm:grid-cols-[20px_minmax(0,1fr)_auto_16px] sm:gap-x-4 sm:px-5">
        <span className="flex h-6 items-center">
          <StatusIcon status={result?.status ?? "healthy"} size={18} decorative className={trouble || result?.outcome === "running" ? "" : "opacity-60"} />
        </span>
        <span className="flex min-w-0 flex-col gap-0.5">
          <span className="flex min-h-6 min-w-0 items-center gap-2">
            <MidName name={target.name} className="text-base font-bold text-ink" />
            <KindBadge kind={target.kind} className="h-5! w-auto! px-1.5!" />
            <span className="max-w-[35%] shrink-0 truncate text-xs text-ink-3">{spaces.map(namespaceLabel).join(", ")}</span>
          </span>
          <Changed entry={entry} />
          {trouble ? (
            <span className={`truncate text-sm font-semibold ${trouble.end === null ? "text-st-error" : "text-st-degraded"}`}>{`배포 뒤 장애${trouble.end === null ? "" : " (회복됨)"}: ${headline(trouble)}`}</span>
          ) : null}
          <span className="tnum text-xs text-ink-3 sm:hidden">
            {`${ended} · `}
            <TimeText iso={entry.at} relative={false} />
          </span>
        </span>
        <span className="tnum hidden flex-col items-end sm:flex">
          <span className={`text-sm leading-6 ${strong ? "font-semibold text-ink" : "text-ink-2"}`}>{ended}</span>
          <TimeText iso={entry.at} relative={false} className="[&>span]:text-xs [&>span]:font-normal [&>span]:text-ink-3" />
        </span>
        <ChevronRightIcon width={16} height={16} className="mt-1 text-ink-3" />
      </Link>
    </li>
  );
}

const GROUP = "inline-flex shrink-0 overflow-hidden rounded-md border border-line-strong";
const option = (on: boolean) => `h-8 border-l border-line-strong px-3 text-sm font-semibold first:border-l-0 ${on ? "bg-ink text-surface" : "bg-surface text-ink-2 hover:bg-raised"}`;
const BUTTON = "inline-flex h-9 items-center rounded-md border border-line-strong bg-surface px-3 text-sm font-bold hover:bg-raised";

export default function RolloutsPage() {
  const [url] = useUrlState();
  const [sp, setSp] = useSearchParams();
  const location = useLocation();
  const [text, setText] = useSearchText();
  const now = useNow();
  const span = SPANS.find((s) => s.key === sp.get("span")) ?? SPANS[1];
  const query = useQuery(rolloutsQuery({ namespace: url.namespace, spanMs: span.ms, at: url.at }));
  const incidents = useQuery(incidentsQuery({ namespace: url.namespace, spanMs: span.ms, at: url.at })).data?.items ?? NO_INCIDENTS;
  const items = query.data?.items ?? NO_ITEMS;
  const ref = url.at ? Date.parse(url.at) : now;
  const rows = entriesOf(items, query.data?.syncs ?? []).map((entry) => ({ entry, result: entry.rollout ? resultOf(entry.rollout, items, incidents, ref) : null }));
  const found = rows.filter((r) => entryMatches(r.entry, text));
  const troubled = found.filter((r) => r.result?.outcome === "trouble");
  const onlyTrouble = sp.get("only") === "trouble";
  const shown = onlyTrouble ? troubled : found;
  const scope = url.namespace ? `${namespaceLabel(url.namespace)} 네임스페이스, ` : "";
  const until = url.at ? "보고 있는 시점까지 " : "최근 ";

  const set = (key: string, value: string | null) =>
    setSp(
      (prev) => {
        const next = new URLSearchParams(prev);
        if (value === null) next.delete(key);
        else next.set(key, value);
        return next;
      },
      { replace: true },
    );
  const setSpan = (key: string) => set("span", key === DEFAULT_SPAN ? null : key);

  return (
    <div className="flex h-full min-h-0 flex-col bg-surface">
      <div className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-2 border-b border-line px-5 py-3">
        <p className="min-w-0 text-sm font-bold text-ink">
          {scope}
          {until}
          {span.label} 동안의 배포{query.data ? ` ${rows.length}건` : ""}
        </p>
        <input
          type="search"
          aria-label="배포 찾기"
          placeholder="리소스 이름으로 찾기"
          maxLength={120}
          value={text}
          onChange={(e) => setText(e.target.value)}
          className="ml-auto h-8 w-full rounded-md border border-line-strong bg-surface px-3 text-sm text-ink placeholder:text-ink-3 sm:w-56"
        />
        <div role="group" aria-label="결과" className={GROUP}>
          <button type="button" aria-pressed={!onlyTrouble} onClick={() => set("only", null)} className={option(!onlyTrouble)}>
            전체
          </button>
          <button type="button" aria-pressed={onlyTrouble} onClick={() => set("only", "trouble")} className={option(onlyTrouble)} title="배포가 시작된 뒤 한 시간 안에 같은 워크로드에서 장애가 시작된 배포">
            배포 뒤 장애 <span className="tnum">{troubled.length}</span>
          </button>
        </div>
        <div role="group" aria-label="구간" className={GROUP}>
          {SPANS.map((s) => (
            <button key={s.key} type="button" aria-pressed={s.key === span.key} onClick={() => setSpan(s.key)} className={option(s.key === span.key)}>
              {s.label}
            </button>
          ))}
        </div>
      </div>

      {query.isPending ? (
        <SkeletonRows rows={8} height={68} />
      ) : query.isError && !query.data ? (
        <ErrorState error={query.error} onRetry={() => void query.refetch()} />
      ) : rows.length === 0 ? (
        <EmptyState
          title={`${until}${span.label} 동안 시작된 배포가 없습니다`}
          hint={
            <>
              <strong>Deployment 나 Argo Rollouts 의 Rollout 이 새 ReplicaSet 을 만든 때</strong>와 <strong>Argo CD·Flux 가 리소스를 바꾼 때</strong>를 배포로 셉니다. Pod 수만 바꾼 것과 StatefulSet·DaemonSet 의 변화는 리소스 상세의 "재연 보기" 로 봅니다.
            </>
          }
          action={
            span.key !== "24h" ? (
              <button type="button" onClick={() => setSpan("24h")} className={BUTTON}>
                24시간으로 넓혀 보기
              </button>
            ) : undefined
          }
        />
      ) : shown.length === 0 ? (
        <EmptyState
          title={found.length === 0 ? `‘${text.trim()}’ 의 배포가 없습니다` : "장애로 이어진 배포가 없습니다"}
          hint={`${until}${span.label} 동안의 배포는 모두 ${rows.length}건입니다.`}
          action={
            <button type="button" onClick={() => (found.length === 0 ? setText("") : set("only", null))} className={BUTTON}>
              전체 배포 보기
            </button>
          }
        />
      ) : (
        <div className="min-h-0 flex-1 overflow-auto">
          <ul aria-label="배포 기록">
            {shown.map((r) => (
              <Row key={r.entry.id} entry={r.entry} result={r.result} search={location.search} />
            ))}
          </ul>
          {query.data?.truncated ? <p className="px-5 py-3 text-sm text-ink-3">배포가 많아 최근 것만 보여 줍니다. 구간을 줄이거나 네임스페이스를 고르세요.</p> : null}
          {query.isError ? <p className="px-5 py-3 text-sm text-st-error">갱신에 실패해 이전 결과를 보여 주고 있습니다.</p> : null}
        </div>
      )}
    </div>
  );
}
