import { useMemo } from "react";
import { Link } from "react-router";
import { useQuery } from "@tanstack/react-query";
import { problemContextQuery, storyQuery } from "../../api/queries";
import { KindBadge } from "../../components/KindBadge";
import {
  CHAIN_AFTER_MS,
  CHAIN_BEFORE_MS,
  buildChain,
  type ChainItem,
  type ChainKind,
} from "../../lib/chain";
import { namespaceParam } from "../../lib/kinds";
import { carrySearch, useUrlState } from "../../lib/params";
import type { ProblemGroup } from "../../lib/problems";
import { canReplay } from "../../lib/replay";
import { formatFull, parseTime, toIso } from "../../lib/time";
import { errorMessage } from "../../lib/errors";

const DOT: Record<ChainKind, string> = {
  deploy: "bg-accent",
  edit: "bg-accent",
  rollout: "bg-accent",
  config: "bg-accent",
  shared: "bg-st-error",
  start: "bg-st-error",
  warning: "bg-st-degraded",
  spread: "bg-st-degraded",
};

function offset(at: number, since: number): string {
  const m = Math.round((at - since) / 60_000);
  if (m === 0) return "같은 때";
  return m < 0 ? `${-m}분 전` : `${m}분 뒤`;
}

function Item({
  it,
  since,
  start,
}: {
  it: ChainItem;
  since: number;
  start?: boolean;
}) {
  const [url] = useUrlState();
  const search = carrySearch(url, {
    namespace:
      url.namespace === null ? null : namespaceParam(it.object.namespace),
    uid: it.object.uid,
    tab: "graph",
  });
  return (
    <li className="relative grid grid-cols-[72px_minmax(0,1fr)] gap-x-3 py-1.5">
      <span
        className="tnum pt-0.5 text-right text-xs text-ink-3"
        title={formatFull(it.at)}
      >
        {formatFull(it.at).slice(11, 19)}
        <span className="block">{start ? "" : offset(it.at, since)}</span>
      </span>
      <span className="relative min-w-0 border-l border-line pl-4">
        <span
          className={`absolute top-1.5 -left-[5px] size-2.5 rounded-full ${DOT[it.kind]}`}
          aria-hidden
        />
        <span
          className={`block text-sm ${start ? "font-bold text-st-error" : "font-semibold text-ink"}`}
        >
          {it.title}
        </span>
        <span className="mt-0.5 flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-xs text-ink-3">
          <span>{it.via}</span>
          <Link
            to={{ pathname: "/explore", search }}
            className="inline-flex min-w-0 items-center gap-1 font-semibold text-ink-2 hover:text-accent hover:underline"
          >
            <KindBadge kind={it.object.kind} />
            <span className="truncate">{it.object.name}</span>
          </Link>
        </span>
        {it.detail ? (
          <span
            className="mt-0.5 line-clamp-2 block text-xs text-ink-2"
            title={it.detail}
          >
            {it.detail}
          </span>
        ) : null}
      </span>
    </li>
  );
}

/**
 * 문제 하나의 앞뒤: 기록된 관계(이 워크로드, 쓰는 ConfigMap, Pod 가 있는 노드, 쓰는 볼륨)로 이어진 일을 시간 순서로 놓는다.
 * 문제가 시작되기 1시간 전부터 30분 뒤까지. 원인이라고 하지 않는다.
 */
export function ProblemChain({
  group,
  refTime,
}: {
  group: ProblemGroup;
  refTime: number;
}) {
  const [url] = useUrlState();
  const since = group.since ?? 0;
  const atMs = parseTime(url.at);
  const end = since + CHAIN_AFTER_MS;
  // 끝이 아직 오지 않았으면 "지금까지" 로 읽는다 (질의 키가 10초마다 바뀌지 않게).
  const to = end < (atMs ?? refTime) ? toIso(end) : url.at;
  const replayable = canReplay(group.root.kind);
  const story = useQuery({
    ...storyQuery({
      uid: group.root.uid,
      from: toIso(since - CHAIN_BEFORE_MS),
      to,
    }),
    enabled: replayable && group.since !== null,
  });
  const context = useQuery(problemContextQuery(url.namespace, url.at));
  const chain = useMemo(
    () =>
      buildChain({
        workload: group.root,
        since,
        reason: group.reasons[0]?.reason ?? "",
        story: story.data,
        context: context.data,
      }),
    [group.root, group.reasons, since, story.data, context.data],
  );
  const loading = (replayable && story.isPending) || context.isPending;
  return (
    <section
      aria-label={`${group.root.name} 의 앞뒤`}
      className="border-t border-line bg-raised/40 px-7 py-4"
    >
      <p className="text-sm text-ink-2">
        문제가 시작되기 1시간 전부터 30분 뒤까지, 이 워크로드와{" "}
        <b className="font-semibold text-ink">기록된 관계</b>로 이어진 일을 시간
        순서로 놓았습니다. 앞에 일어났다고 원인이라는 뜻은 아닙니다.
      </p>
      {story.isError ? (
        <p className="mt-2 text-xs text-ink-3">{`이 워크로드의 배포·설정 기록은 넣지 못했습니다: ${errorMessage(story.error)}`}</p>
      ) : null}
      {!replayable ? (
        <p className="mt-2 text-xs text-ink-3">
          이 종류는 재연 기록이 없어 공용 리소스와 설정 변경만 잇습니다.
        </p>
      ) : null}
      {chain.recordedFrom !== null ? (
        <p className="mt-2 text-xs text-ink-3">{`기록이 ${formatFull(chain.recordedFrom).slice(11, 16)}부터라 그 앞은 모릅니다.`}</p>
      ) : null}
      {chain.truncated ? (
        <p className="mt-2 text-xs text-ink-3">
          일이 너무 많아 일부만 읽었습니다.
        </p>
      ) : null}
      {loading ? (
        <p className="mt-3 text-sm text-ink-3" aria-busy="true">
          읽는 중…
        </p>
      ) : (
        <div className="mt-3 flex flex-col gap-1">
          <h4 className="text-xs font-bold text-ink-3">
            {chain.before.length > 0 ? "앞서 일어난 일" : "앞서 이어진 일 없음"}
          </h4>
          <ol className="flex flex-col">
            {chain.before.map((it) => (
              <Item key={it.key} it={it} since={since} />
            ))}
            <Item it={chain.start} since={since} start />
          </ol>
          {chain.after.length > 0 ? (
            <>
              <h4 className="mt-2 text-xs font-bold text-ink-3">그 뒤</h4>
              <ol className="flex flex-col">
                {chain.after.map((it) => (
                  <Item key={it.key} it={it} since={since} />
                ))}
              </ol>
            </>
          ) : null}
        </div>
      )}
    </section>
  );
}
