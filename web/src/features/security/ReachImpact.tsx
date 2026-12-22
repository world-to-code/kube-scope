import { useMemo, useState } from "react";
import { Link } from "react-router";
import { useMutation } from "@tanstack/react-query";
import { api } from "../../api/client";
import type { ReachChange, ReachImpact as Impact } from "../../api/types";
import { ChevronRightIcon } from "../../components/icons";
import { errorMessage } from "../../lib/errors";
import { carrySearch, useUrlState } from "../../lib/params";
import { IMPACT_LABEL, impactKey, impactRows, STROKE, stateText, type ImpactKey, type ImpactRow } from "../../lib/reach";

const ORDER: ImpactKey[] = ["blocked", "opened", "narrowed", "other"];
const TONE: Record<ImpactKey, string> = { blocked: "text-st-error", opened: "text-st-healthy", narrowed: "text-st-degraded", other: "text-ink-2" };
const FEW = 8;
const uids = (list: ImpactRow["from"]) => list.map((e) => e?.uid ?? "").join();

type Ends = ImpactRow["from"];

const OUTSIDE = "클러스터 밖";

/** 네임스페이스마다 몇 개인지, 많은 곳부터. 클러스터 밖은 맨 앞 */
function bySpace(list: Ends): { ns: string; names: string[] }[] {
  const spaces = new Map<string, string[]>();
  for (const e of list) {
    const key = e ? e.namespace : OUTSIDE;
    spaces.set(key, [...(spaces.get(key) ?? []), ...(e ? [e.name] : [])]);
  }
  return [...spaces]
    .map(([ns, names]) => ({ ns, names: names.sort() }))
    .sort((a, b) => (a.ns === OUTSIDE ? -1 : b.ns === OUTSIDE ? 1 : b.names.length - a.names.length || a.ns.localeCompare(b.ns)));
}

const CHIPS = 3;

/** 하나면 이름과 네임스페이스, 여럿이면 네임스페이스마다 개수 (많은 곳 셋까지) */
function EndsLabel({ list }: { list: Ends }) {
  const inside = list.filter((e) => e !== null);
  const [first] = inside;
  if (list.length === 1)
    return first ? (
      <span className="min-w-0 break-words">
        <span className="font-semibold text-ink">{first.name}</span> <span className="text-xs text-ink-3">{first.namespace}</span>
      </span>
    ) : (
      <span className="font-semibold text-ink">{OUTSIDE}</span>
    );
  const spaces = bySpace(list);
  const shown = spaces.slice(0, CHIPS);
  return (
    <span className="flex min-w-0 flex-wrap items-center gap-1">
      {shown.map((g) => (
        <span key={g.ns} className="inline-flex h-6 items-center gap-1 rounded-full border border-line bg-raised px-2 text-xs">
          <span className="font-semibold text-ink">{g.ns}</span>
          {g.ns === OUTSIDE ? null : <span className="text-ink-3 tabular-nums">{g.names.length}</span>}
        </span>
      ))}
      {spaces.length > CHIPS ? <span className="text-xs text-ink-3">외 {spaces.length - CHIPS}곳</span> : null}
    </span>
  );
}

/** 펼친 줄: 네임스페이스마다 한 줄 (이름은 한 줄로 줄이고 누르면 모두) */
function Names({ title, list }: { title: string; list: Ends }) {
  const [open, setOpen] = useState(false);
  const spaces = bySpace(list);
  const count = list.length;
  return (
    <div className="min-w-0">
      <p className="flex items-baseline gap-2 text-xs font-bold text-ink-3">
        {title}
        <span className="font-normal">{spaces.length > 1 ? `${spaces.length}곳, 워크로드 ${count - (spaces[0]?.ns === OUTSIDE ? 1 : 0)}개` : null}</span>
      </p>
      <dl className="mt-1.5 grid grid-cols-[minmax(0,9rem)_2.5rem_minmax(0,1fr)] gap-x-3 gap-y-1">
        {spaces.map((g) => (
          <div key={g.ns} className="contents">
            <dt className="truncate font-semibold text-ink" title={g.ns}>
              {g.ns}
            </dt>
            <dd className="text-right text-ink-3 tabular-nums">{g.ns === OUTSIDE ? "" : g.names.length}</dd>
            <dd className={`text-ink-2 ${open ? "break-words" : "truncate"}`} title={g.names.join(", ")}>
              {g.names.join(", ")}
            </dd>
          </div>
        ))}
      </dl>
      {spaces.some((g) => g.names.length > 2) ? (
        <button type="button" onClick={() => setOpen(!open)} className="mt-1.5 text-xs font-semibold text-accent hover:underline">
          {open ? "이름 줄이기" : "이름 모두 보기"}
        </button>
      ) : null}
    </div>
  );
}

const ROW = "grid flex-1 items-center gap-x-4 gap-y-0.5 text-sm sm:grid-cols-[minmax(0,1.3fr)_minmax(0,1fr)]";

function Row({ row }: { row: ImpactRow }) {
  const [url] = useUrlState();
  const [from, to] = [row.from[0], row.to[0]];
  const many = row.from.length > 1 || row.to.length > 1;
  const outside = (from === null && row.from.length === 1) || (to === null && row.to.length === 1);
  const body = (
    <span className={ROW}>
      <span className="flex min-w-0 items-center gap-2">
        <EndsLabel list={row.from} />
        <span aria-label="에서" className="shrink-0 text-ink-3">
          →
        </span>
        <EndsLabel list={row.to} />
      </span>
      <span className="flex min-w-0 flex-wrap items-center gap-x-2 text-xs">
        <span className="text-ink-3">{stateText(row.before, outside)}</span>
        <span aria-hidden="true" className="text-ink-3">
          →
        </span>
        <span className={`font-bold ${STROKE[row.after.verdict]}`}>{stateText(row.after, outside)}</span>
      </span>
    </span>
  );
  if (many)
    return (
      <li className="border-t border-line first:border-t-0">
        <details className="group/row">
          <summary className="flex cursor-pointer list-none items-center gap-2 px-3 py-2 hover:bg-raised [&::-webkit-details-marker]:hidden">
            <ChevronRightIcon width={12} height={12} className="shrink-0 text-ink-3 group-open/row:rotate-90" />
            {body}
          </summary>
          <div className="grid gap-4 border-t border-line px-3 py-3 pl-8 text-sm sm:grid-cols-2">
            <Names title="보내는 쪽" list={row.from} />
            <Names title="받는 쪽" list={row.to} />
          </div>
        </details>
      </li>
    );
  const params = from && to ? new URLSearchParams(carrySearch(url, { namespace: null })) : null;
  if (params && from && to) for (const [k, v] of [["view", "reach"], ["w", from.uid], ["from", from.uid], ["to", to.uid]] as const) params.set(k, v);
  return (
    <li className="flex items-center gap-2 border-t border-line px-3 py-2 pl-8 first:border-t-0">
      {body}
      {params ? (
        <Link to={{ pathname: "/security", search: `?${params.toString()}` }} className="shrink-0 text-xs text-accent hover:underline">
          지금 상태
        </Link>
      ) : null}
    </li>
  );
}

function Group({ kind, list }: { kind: ImpactKey; list: readonly ReachChange[] }) {
  const [all, setAll] = useState(false);
  const rows = useMemo(() => impactRows(list), [list]);
  return (
    <section aria-label={IMPACT_LABEL[kind]} className="flex flex-col gap-1.5">
      <h4 className={`text-sm font-bold ${TONE[kind]}`}>{IMPACT_LABEL[kind]}</h4>
      <ul className="overflow-hidden rounded-md border border-line bg-surface">
        {(all ? rows : rows.slice(0, FEW)).map((r) => (
          <Row key={`${uids(r.from)}|${uids(r.to)}|${r.before.ports.join()}|${r.after.ports.join()}`} row={r} />
        ))}
      </ul>
      {rows.length > FEW ? (
        <button type="button" onClick={() => setAll(!all)} className="self-start text-sm font-semibold text-accent hover:underline">
          {all ? "줄이기" : `${rows.length - FEW}줄 더 보기`}
        </button>
      ) : null}
    </section>
  );
}

/** 정책이 바뀌어 달라지는 통신. 새로 막히는 것부터 보인다. */
export function ReachImpact({ impact }: { impact: Impact }) {
  const groups = useMemo(() => {
    const out = new Map<ImpactKey, ReachChange[]>();
    for (const c of impact.changes) out.set(impactKey(c), [...(out.get(impactKey(c)) ?? []), c]);
    return ORDER.flatMap((k) => (out.has(k) ? [[k, out.get(k) ?? []] as const] : []));
  }, [impact]);
  if (impact.workloads === 0) return <p className="text-sm font-semibold text-st-degraded">이 정책에 맞는 파드가 없습니다. 선택자의 라벨과 네임스페이스를 확인하세요.</p>;
  if (groups.length === 0) return <p className="text-sm text-ink-2">워크로드 {impact.workloads}개에 적용되지만 달라지는 통신은 없습니다.</p>;
  return (
    <div className="flex flex-col gap-4">
      {groups.map(([k, list]) => (
        <Group key={k} kind={k} list={list} />
      ))}
      {impact.omitted > 0 ? <p className="text-sm font-semibold text-st-degraded">달라지는 통신이 많아 {impact.omitted}건은 싣지 못했습니다.</p> : null}
    </div>
  );
}

/** 적용하지 않은 정책 YAML 이 바꿀 통신을 본다. 글을 고치면 앞의 결과는 지운다. */
export function PolicyPreview({ text }: { text: string }) {
  const run = useMutation({ mutationFn: api.reachPreview });
  const fresh = run.variables === text;
  return (
    <section aria-label="통신 영향" className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-3">
        <button type="button" disabled={run.isPending} onClick={() => run.mutate(text)} className="inline-flex h-9 items-center rounded-md border border-line-strong bg-surface px-3 text-sm font-bold text-ink hover:bg-raised disabled:opacity-60">
          {run.isPending ? "계산하는 중" : "통신 영향 보기"}
        </button>
        <span className="text-xs text-ink-3">계산만 하고 적용하지 않습니다.</span>
      </div>
      {fresh && run.isError ? (
        <p role="alert" className="text-sm font-semibold break-words text-st-error">
          {errorMessage(run.error)}
        </p>
      ) : null}
      {fresh && run.data ? (
        <div aria-live="polite" className="flex flex-col gap-3">
          {run.data.policies.some((p) => p.replaces) ? (
            <p className="text-sm text-ink-2">
              {run.data.policies
                .filter((p) => p.replaces)
                .map((p) => p.name)
                .join(", ")}
              : 이미 있는 정책을 바꾸는 것으로 계산했습니다.
            </p>
          ) : null}
          <ReachImpact impact={run.data.impact} />
        </div>
      ) : null}
    </section>
  );
}
