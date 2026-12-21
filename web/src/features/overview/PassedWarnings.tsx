import { useMemo, useState } from "react";
import { Link } from "react-router";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { changesQuery, eventsQuery, problemsQuery } from "../../api/queries";
import { ChevronRightIcon, CloseIcon } from "../../components/icons";
import { ErrorState, SkeletonRows } from "../../components/States";
import { dismiss, loadDismissed, saveDismissed } from "../../lib/dismissed";
import { eventName, reasonLine } from "../../lib/feedText";
import { namespaceLabel, namespaceParam } from "../../lib/kinds";
import { carrySearch, useUrlState, type UrlState } from "../../lib/params";
import { groupProblems } from "../../lib/problems";
import { STATUS_LABEL } from "../../lib/status";
import { formatFull, formatRelative } from "../../lib/time";
import { groupTrouble, mergeTrouble, type Trouble, type TroubleGroup } from "../../lib/trouble";
import { useRefTime } from "../../lib/useRefTime";
import { CARD } from "./card";

const SHOWN = 6;

function troubleSearch(url: UrlState, t: Trouble): string {
  return carrySearch(url, {
    namespace: namespaceParam(t.resource.namespace),
    uid: t.resource.uid,
    tab: t.type === "event" ? "events" : "changes",
  });
}

const reasonOf = (t: Trouble) => (t.type === "event" ? (eventName(t.event) ?? t.event.reason) : t.change.reason ? reasonLine(t.change.reason) : STATUS_LABEL[t.change.status]);

function Row({ group, onHide }: { group: TroubleGroup; onHide: (keys: readonly string[]) => void }) {
  const [url] = useUrlState();
  const refTime = useRefTime();
  const { root, latest, items } = group;
  const reasons = [...new Set(items.map(reasonOf))].join(", ");
  const message = latest.type === "event" ? latest.event.message : "";
  return (
    <li className="relative flex items-center gap-2 border-t border-line pr-2 pl-5 hover:bg-raised">
      <Link to={{ pathname: "/explore", search: troubleSearch(url, latest) }} title={message || undefined} className="flex min-w-0 flex-1 items-baseline gap-3 py-2">
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="truncate text-sm font-semibold text-ink">
            {root.name} <span className="font-normal text-ink-3">{namespaceLabel(root.namespace)}</span>
          </span>
          <span className="truncate text-xs text-ink-2">{reasons}</span>
        </span>
        <time dateTime={latest.iso} title={formatFull(latest.ts)} className="tnum shrink-0 text-xs text-ink-3">
          {formatRelative(latest.ts, refTime)}
        </time>
      </Link>
      <button
        type="button"
        onClick={() => onHide(items.map((it) => it.key))}
        aria-label={`${root.name} 숨기기`}
        title="이 화면에서 숨깁니다. 이벤트 기록은 남습니다."
        className="inline-flex size-7 shrink-0 items-center justify-center rounded-md text-ink-3 hover:bg-line hover:text-ink"
      >
        <CloseIcon width={14} height={14} />
      </button>
    </li>
  );
}

/** 경고가 났지만 보는 시점에는 정상인 것. 아직 문제인 것은 문제 목록에 있으므로 여기 다시 적지 않는다. */
export function PassedWarnings() {
  const [url] = useUrlState();
  const events = useInfiniteQuery(eventsQuery({ namespace: url.namespace, at: url.at, severity: "WARN" }));
  const changes = useInfiniteQuery(changesQuery({ namespace: url.namespace, at: url.at, onlyStatus: true }));
  const problems = useQuery(problemsQuery(url.namespace, url.at));
  const firstEvents = events.data?.pages[0]?.items;
  const firstChanges = changes.data?.pages[0]?.items;
  // 확인하고 숨긴 항목 (이 브라우저에만 남는다. 기록은 지우지 않는다)
  const [hidden, setHidden] = useState(loadDismissed);
  const { passed, hiddenCount } = useMemo(() => {
    const bad = new Set((problems.data?.items ?? []).map((r) => r.uid));
    for (const g of groupProblems(problems.data?.items ?? [], new Map(problems.data?.ancestors), {})) bad.add(g.root.uid);
    // 워크로드 하나는 한 줄로: 여러 번 났으면 가장 최근 것에 모은다
    const byRoot = new Map<string, TroubleGroup>();
    for (const g of groupTrouble(mergeTrouble(firstEvents ?? [], firstChanges ?? [], Infinity), Infinity)) {
      if (bad.has(g.root.uid) || g.items.some((it) => bad.has(it.resource.uid))) continue;
      const first = byRoot.get(g.root.uid);
      byRoot.set(g.root.uid, first ? { ...first, items: [...first.items, ...g.items] } : g);
    }
    const groups = [...byRoot.values()];
    const passed = groups.filter((g) => g.items.some((it) => !(it.key in hidden)));
    return { passed, hiddenCount: groups.length - passed.length };
  }, [firstEvents, firstChanges, problems.data, hidden]);
  const save = (next: ReturnType<typeof loadDismissed>) => {
    saveDismissed(next);
    setHidden(next);
  };
  const pending = events.isPending || changes.isPending || problems.isPending;
  const error = events.error ?? changes.error ?? problems.error;
  if (!pending && !error && passed.length === 0 && hiddenCount === 0) return null;
  return (
    <section aria-labelledby="passed-title" className={`${CARD} flex flex-col`}>
      <div className="flex items-baseline gap-3 px-5 pt-4 pb-2">
        <h2 id="passed-title" className="text-base font-bold text-ink">
          지나간 경고
        </h2>
        <span className="text-sm text-ink-3">지금은 정상</span>
        <Link to={{ pathname: "/explore", search: carrySearch(url, { tab: "events" }) }} className="ml-auto inline-flex items-center gap-1 text-sm font-semibold text-accent hover:underline">
          이벤트 <ChevronRightIcon width={13} height={13} />
        </Link>
      </div>
      {pending ? (
        <SkeletonRows rows={4} height={48} />
      ) : error ? (
        <ErrorState
          compact
          error={error}
          onRetry={() => {
            void events.refetch();
            void changes.refetch();
            void problems.refetch();
          }}
        />
      ) : (
        <ul aria-label="지나간 경고">
          {passed.slice(0, SHOWN).map((g) => (
            <Row key={g.key} group={g} onHide={(keys) => save(dismiss(hidden, keys))} />
          ))}
        </ul>
      )}
      {hiddenCount > 0 ? (
        <button type="button" onClick={() => save({})} className="self-start px-5 py-2 text-xs font-semibold text-ink-3 hover:text-accent hover:underline">
          숨긴 {hiddenCount}건 다시 보기
        </button>
      ) : null}
    </section>
  );
}
