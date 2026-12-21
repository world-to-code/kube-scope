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

/** 하나면 이름, 여럿이면 어느 네임스페이스의 몇 개인지. */
function endsText(list: Ends): { main: string; sub: string } {
  const inside = list.filter((e) => e !== null);
  const out = inside.length < list.length ? "클러스터 밖" : "";
  const [first] = inside;
  if (!first) return { main: out, sub: "" };
  if (inside.length === 1) return { main: [out, first.name].filter(Boolean).join(", "), sub: first.namespace };
  const spaces = [...new Set(inside.map((e) => e.namespace))];
  return { main: [out, `워크로드 ${inside.length}개`].filter(Boolean).join(", "), sub: spaces.length <= 2 ? spaces.join(", ") : `네임스페이스 ${spaces.length}개` };
}

function EndsLabel({ list }: { list: Ends }) {
  const { main, sub } = endsText(list);
  return (
    <span className="min-w-0 break-words">
      <span className="font-semibold text-ink">{main}</span> <span className="text-xs text-ink-3">{sub}</span>
    </span>
  );
}

function Names({ title, list }: { title: string; list: Ends }) {
  const spaces = new Map<string, string[]>();
  for (const e of list) {
    const key = e ? e.namespace : "클러스터 밖";
    spaces.set(key, [...(spaces.get(key) ?? []), ...(e ? [e.name] : [])]);
  }
  return (
    <div className="min-w-0">
      <p className="text-xs font-bold text-ink-3">{title}</p>
      <ul className="mt-1 flex flex-col gap-1">
        {[...spaces].map(([ns, names]) => (
          <li key={ns} className="break-words">
            <span className="font-semibold text-ink">{ns}</span> <span className="text-ink-2">{names.join(", ")}</span>
          </li>
        ))}
      </ul>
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
