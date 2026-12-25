import { useMemo, useState } from "react";
import { useSearchParams } from "react-router";
import { useQuery } from "@tanstack/react-query";
import type { ReachTarget } from "../../api/client";
import { reachTestQuery } from "../../api/queries";
import type { ReachTestCell, ReachVerdict, ReachWorkload } from "../../api/types";
import { CopyTextButton } from "../../components/CopyTextButton";
import { ArrowRightIcon } from "../../components/icons";
import { KindBadge } from "../../components/KindBadge";
import { SkeletonRows, Toggle } from "../../components/States";
import { YamlEditor } from "../../components/YamlEditor";
import { errorMessage } from "../../lib/errors";
import { useUrlState } from "../../lib/params";
import { allowOnlyPolicy, endText, INSIDE_LABEL, isAddress, isOpen, NS_PREFIX, parseTarget, selectorOf, STEP_LABEL, stepText, targetText, VERDICT_LABEL, workloadKey, type Inside } from "../../lib/reach";
import { EndPicker } from "./EndPicker";
import { ReachImpact } from "./ReachImpact";
import { ReachPath } from "./ReachPath";

const FIELD = "h-9 rounded-md border border-line-strong bg-surface px-2.5 text-sm text-ink hover:border-ink-3";
const EXAMPLES = ["github.com:443", "1.1.1.1:443", "8.8.8.8:53/udp"];
const MAX = 9; // 서버는 10개까지 받는다. 하나는 PROBE 가 쓴다
/** 허용 목록에 없는 주소가 막히는지 보려고 같이 묻는 이름. 실제로 쓰이지 않는다 */
const PROBE: ReachTarget = { host: "not-listed.example", port: 443, protocol: "TCP" };
const TONE: Record<ReachVerdict, string> = {
  allow: "bg-st-healthy-soft text-st-healthy",
  limited: "bg-st-degraded-soft text-st-degraded",
  mixed: "bg-st-degraded-soft text-st-degraded",
  deny: "bg-st-error-soft text-st-error",
  unknown: "bg-raised text-ink-2",
};

const hint = (c: ReachTestCell) => (c.stop ? `${STEP_LABEL[c.stop.kind]}: ${stepText(c.stop)}${c.stop.policies.length > 0 ? ` (${c.stop.policies.map((p) => p.name).join(", ")})` : ""}` : "정책이 허용");

/** 한 출발지가 도착지 모두에 보낼 수 있는지 */
function summary(list: readonly ReachVerdict[]) {
  const n = list.filter(isOpen).length;
  if (n === list.length && list.some((v) => v !== "allow")) return <span className="text-st-degraded">포트에 따라 가능</span>;
  if (n === list.length) return <span className="text-st-healthy">모두 가능</span>;
  return n === 0 ? <span className="text-st-error">모두 불가</span> : <span className="text-st-degraded">{`${list.length}곳 중 ${n}곳만`}</span>;
}

function Result({ before, after, label, selected, onClick }: { before: ReachTestCell; after: ReachTestCell | undefined; label: string; selected: boolean; onClick: () => void }) {
  const last = after ?? before;
  const changed = after !== undefined && after.verdict !== before.verdict;
  return (
    <button type="button" aria-pressed={selected} aria-label={`${label}: ${changed ? `${VERDICT_LABEL[before.verdict]}에서 ` : ""}${VERDICT_LABEL[last.verdict]}`} title={hint(last)} onClick={onClick} className={`flex h-8 w-full min-w-[120px] items-center justify-center gap-1.5 rounded px-2 text-xs font-bold whitespace-nowrap ${TONE[last.verdict]} ${selected ? "ring-2 ring-accent" : "hover:ring-2 hover:ring-ink-3"}`}>
      {changed ? (
        <>
          <span className="font-normal text-ink-3">{VERDICT_LABEL[before.verdict]}</span>
          <span aria-hidden="true" className="font-normal text-ink-3">
            →
          </span>
        </>
      ) : null}
      {VERDICT_LABEL[last.verdict]}
    </button>
  );
}

/** 출발지와 도착지를 여러 개씩 골라 서로 보낼 수 있는지 한 표로 본다. 고른 주소만 허용하면 어떻게 되는지도 계산한다. */
export function ReachTestCard({ initial, workloads, cilium }: { /** 출발지를 아직 고르지 않았을 때 둘 것 */ initial: string; workloads: readonly ReachWorkload[]; cilium: boolean }) {
  const [url] = useUrlState();
  const [sp, setSp] = useSearchParams();
  const [cell, setCell] = useState<{ from: string; target: ReachTarget } | null>(null);
  const params = sp.getAll("t").join("\n");
  const targets = useMemo(() => params.split("\n").flatMap((t) => parseTarget(t) ?? []).slice(0, MAX), [params]);
  const initialKey = initial.startsWith(NS_PREFIX) ? initial : workloads.filter((w) => w.target.uid === initial).map(workloadKey)[0];
  const sources = sp.has("s") ? sp.getAll("s").filter(Boolean) : initialKey ? [initialKey] : [];
  const byKey = (key: string) => workloads.find((w) => workloadKey(w) === key);
  // 이제 없는 것은 묻지 않는다.
  const from = sources.flatMap((s) => (s.startsWith(NS_PREFIX) ? (workloads.some((w) => NS_PREFIX + w.target.namespace === s) ? [s] : []) : (byKey(s)?.target.uid ?? [])));
  const only = sp.get("only") === "1" && from.length > 0;
  const inside: Inside = (["cluster", "namespace", "none"] as const).find((v) => v === sp.get("inside")) ?? "cluster";
  const change = (edit: (next: URLSearchParams) => void) =>
    setSp(
      (prev) => {
        const next = new URLSearchParams(prev);
        edit(next);
        return next;
      },
      { replace: true },
    );
  const setList = (key: string, values: readonly string[]) =>
    change((next) => {
      next.delete(key);
      for (const v of new Set(values)) next.append(key, v);
      if (values.length === 0 && key === "s") next.append(key, ""); // 모두 뺀 것과 아직 고르지 않은 것은 다르다
    });
  const add = (raw: string): string => {
    const words = raw.split(/[\s,]+/).filter(Boolean);
    const parsed = words.map(parseTarget);
    const bad = words.filter((_, i) => parsed[i] === null);
    if (bad.length > 0) return `읽을 수 없는 주소: ${bad.join(", ")}`;
    const next = [...targets, ...parsed.flatMap((t) => t ?? [])].map(targetText);
    if (new Set(next).size > MAX) return `도착지는 ${MAX}개까지 넣을 수 있습니다.`;
    setList("t", next);
    return "";
  };
  const shown = only && targets.length > 0 ? [...targets, PROBE] : targets;
  const asked = shown.map((t) => ({ ...t, host: byKey(t.host)?.target.uid ?? t.host }));
  const left = new Set(sp.getAll("x")); // 시험만 하고 허용하지 않을 주소
  const now = useQuery(reachTestQuery({ from, targets: asked }, url.at));
  // 클러스터 안의 주소는 정책의 목록에 넣지 않는다. 안쪽을 어떻게 할지는 따로 고른다.
  const isOutside = (i: number) => ["name", "ip"].includes(now.data?.targets[i]?.kind ?? "");
  const outside = targets.filter((t, i) => isOutside(i) && !left.has(targetText(t)));
  const skipped = cilium ? [] : outside.filter((t) => !isAddress(t.host));
  // 출발지마다 정책 하나. 네임스페이스를 통째로 골랐으면 그 안의 워크로드는 따로 만들지 않는다.
  const yaml =
    only && now.data
      ? sources
          .flatMap((s): { namespace: string; selector: Record<string, string> | null }[] => {
            if (s.startsWith(NS_PREFIX)) return from.includes(s) ? [{ namespace: s.slice(NS_PREFIX.length), selector: null }] : [];
            const w = byKey(s);
            return w && !sources.includes(NS_PREFIX + w.target.namespace) ? [{ namespace: w.target.namespace, selector: selectorOf(w.labels) }] : [];
          })
          .map((o) => allowOnlyPolicy({ ...o, targets: outside, inside, cilium }))
          .join("---\n")
      : "";
  const next = useQuery({ ...reachTestQuery({ from, targets: asked, yaml }, url.at), enabled: yaml !== "" });
  const data = yaml !== "" && next.data ? next.data : now.data;
  const failed = now.isError ? now.error : yaml !== "" && next.isError ? next.error : null;
  const limitedAlready = data?.rows.some((r) => workloads.some((w) => w.target.uid === r.from.uid && w.egress === "covered")) ?? false;
  const cells = data && data.targets.length === shown.length ? data.rows.map((r) => targets.map((_, i) => (r.after ?? r.before)[i]?.verdict ?? "deny")) : [];
  const all = cells.flat();
  const open = all.filter(isOpen).length;
  const partly = open === all.length && all.some((v) => v !== "allow");
  const several = new Set(data?.rows.map((r) => r.from.namespace)).size > 1;
  return (
    <>
      <section aria-label="요청 시험" className="flex flex-col gap-4 rounded-xl border border-line bg-surface shadow-card p-4">
        <div className="grid items-start gap-x-3 gap-y-4 lg:grid-cols-[1fr_auto_1fr]">
          <EndPicker label="출발지" placeholder="네임스페이스나 워크로드" workloads={workloads} picked={sources} onChange={(keys) => setList("s", keys)} />
          <ArrowRightIcon width={18} height={18} className="mt-9 hidden text-ink-3 lg:block" />
          <EndPicker label="도착지" placeholder="github.com:443, 1.1.1.1, 네임스페이스, 워크로드" workloads={workloads} picked={targets.map(targetText)} onChange={(keys) => setList("t", keys.slice(0, MAX))} free={add} />
        </div>
        {targets.length === 0 ? (
          <div className="flex flex-wrap items-center gap-2 text-sm text-ink-2">
            <span>도착지 예시</span>
            {EXAMPLES.map((e) => (
              <button key={e} type="button" onClick={() => add(e)} className="h-8 rounded-full border border-line-strong px-3 font-mono text-xs text-ink hover:bg-raised">
                {e}
              </button>
            ))}
          </div>
        ) : from.length === 0 ? (
          <p className="text-sm text-ink-2">출발지를 고르면 결과가 나옵니다.</p>
        ) : (
          <div className="flex flex-wrap items-center gap-x-5 gap-y-2 border-t border-line pt-3">
            {all.length > 0 ? (
              <p aria-label="시험 결론" className={`text-lg font-bold ${open === all.length && !partly ? "text-st-healthy" : open === 0 ? "text-st-error" : "text-st-degraded"}`}>
                {partly ? "포트에 따라 보낼 수 있음" : open === all.length ? "모두 보낼 수 있음" : open === 0 ? "모두 보낼 수 없음" : `${all.length}가지 중 ${open}가지만 보낼 수 있음`}
              </p>
            ) : null}
            <div className="flex flex-wrap items-center gap-x-5 gap-y-2 lg:ml-auto">
              <Toggle checked={only} onChange={(v) => change((n) => (v ? n.set("only", "1") : n.delete("only")))}>
                이 주소만 허용해 보기
              </Toggle>
              {only ? (
                <label className="flex items-center gap-2 text-sm text-ink-2">
                  클러스터 안의 통신
                  <select value={inside} onChange={(e) => change((n) => n.set("inside", e.target.value))} className={`${FIELD} h-8`}>
                    {(["cluster", "namespace", "none"] as const).map((v) => (
                      <option key={v} value={v}>
                        {INSIDE_LABEL[v]}
                      </option>
                    ))}
                  </select>
                </label>
              ) : null}
            </div>
          </div>
        )}
        {skipped.length > 0 && only ? <p className="text-sm font-semibold text-st-degraded">도메인으로 허용하려면 Cilium 이 필요합니다. {skipped.map((t) => t.host).join(", ")}은 정책에 넣지 못했습니다.</p> : null}
        {failed ? (
          <p role="alert" className="text-sm font-semibold text-st-error">
            {errorMessage(failed)}
          </p>
        ) : null}
        {targets.length > 0 && from.length > 0 && now.isPending ? <SkeletonRows rows={4} height={36} /> : null}
        {data && data.targets.length === shown.length && data.rows.length === 1 && !only ? (
          // 출발지가 하나면 도착지마다 한 줄: 결과와 까닭(막은 정책 이름)
          <table aria-label="시험 결과" className="w-full text-left text-sm">
            <thead className="border-b border-line text-xs font-semibold text-ink-3">
              <tr>
                <th scope="col" className="py-2 pr-3">도착지</th>
                <th scope="col" className="w-[180px] py-2 pr-3">결과</th>
                <th scope="col" className="py-2">까닭</th>
              </tr>
            </thead>
            <tbody>
              {shown.map((t, i) => {
                const r = data.rows[0];
                const before = r?.before[i];
                if (!r || !before) return null;
                const host = asked[i]?.host ?? t.host;
                const label = t === PROBE ? "그 밖의 도메인" : targetText(t);
                return (
                  <tr key={targetText(t)} className="border-b border-line last:border-b-0">
                    <th scope="row" className={`py-2 pr-3 font-bold break-all text-ink ${t === PROBE ? "" : "font-mono text-xs"}`}>{t === PROBE ? label : endText(label)}</th>
                    <td className="py-2 pr-3">
                      <Result before={before} after={r.after?.[i]} label={`${r.from.name} → ${label}`} selected={cell?.from === r.from.uid && cell.target.host === host && cell.target.port === t.port} onClick={() => setCell({ from: r.from.uid, target: { ...t, host } })} />
                    </td>
                    <td className="py-2 text-ink-2">{hint(r.after?.[i] ?? before)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        ) : data && data.targets.length === shown.length ? (
          <div className="overflow-x-auto">
            <table aria-label="시험 결과" className="border-separate border-spacing-1 text-left">
              <thead>
                <tr>
                  <th scope="col" className="sticky left-0 bg-surface pr-3 align-bottom text-xs font-semibold text-ink-3">
                    출발지
                  </th>
                  {shown.map((t, i) => {
                    const ok = data.rows.filter((r) => isOpen((r.after ?? r.before)[i]?.verdict ?? "deny")).length;
                    return (
                      <th key={targetText(t)} scope="col" className="min-w-[120px] pb-1 align-bottom">
                        <span className="flex items-center gap-1">
                          <span className={`min-w-0 text-xs font-bold break-all text-ink ${t === PROBE ? "" : "font-mono"}`}>{t === PROBE ? "그 밖의 도메인" : endText(targetText(t))}</span>
                        </span>
                        {only && t !== PROBE && isOutside(i) ? (
                          <label className="flex items-center gap-1.5 py-0.5 text-xs font-semibold text-ink-2">
                            <input
                              type="checkbox"
                              checked={!left.has(targetText(t))}
                              onChange={(e) => {
                                const on = e.target.checked;
                                change((n) => {
                                  const rest = n.getAll("x").filter((x) => x !== targetText(t));
                                  n.delete("x");
                                  for (const x of on ? rest : [...rest, targetText(t)]) n.append("x", x);
                                });
                              }}
                              aria-label={`${targetText(t)} 허용`}
                              className="h-3.5 w-3.5 accent-accent"
                            />
                            허용 목록에 넣기
                          </label>
                        ) : null}
                        <span className="tnum text-xs font-normal text-ink-3">
                          {data.rows.length}개 중 {ok}개 통함
                        </span>
                      </th>
                    );
                  })}
                  {targets.length > 1 ? (
                    <th scope="col" className="pb-1 pl-3 align-bottom text-xs font-semibold text-ink-3">
                      종합
                    </th>
                  ) : null}
                </tr>
              </thead>
              <tbody>
                {data.rows.map((r, n) => (
                  <tr key={r.from.uid}>
                    <th scope="row" className="sticky left-0 bg-surface pr-3 font-normal">
                      <span className="flex h-8 items-center gap-2 text-sm">
                        <KindBadge kind={r.from.kind} />
                        <span className="font-bold whitespace-nowrap text-ink">{r.from.name}</span>
                        {several ? <span className="text-xs whitespace-nowrap text-ink-3">{r.from.namespace}</span> : null}
                      </span>
                    </th>
                    {shown.map((t, i) => {
                      const before = r.before[i];
                      const host = asked[i]?.host ?? t.host;
                      return (
                        <td key={targetText(t)}>
                          {before ? <Result before={before} after={r.after?.[i]} label={`${r.from.name} → ${t === PROBE ? "그 밖의 도메인" : targetText(t)}`} selected={cell?.from === r.from.uid && cell.target.host === host && cell.target.port === t.port} onClick={() => setCell({ from: r.from.uid, target: { ...t, host } })} /> : null}
                        </td>
                      );
                    })}
                    {targets.length > 1 ? <td className="pl-3 text-sm font-bold whitespace-nowrap">{summary(cells[n] ?? [])}</td> : null}
                  </tr>
                ))}
              </tbody>
            </table>
            {data.omitted > 0 ? <p className="mt-2 text-sm text-ink-3">워크로드가 많아 {data.omitted}개는 싣지 못했습니다.</p> : null}
          </div>
        ) : null}
      </section>
      {targets.length === 0 || from.length === 0 ? (
        <section aria-label="시험 안내" className="grid gap-3 sm:grid-cols-3">
          {[
            ["출발지", "보내는 쪽 네임스페이스나 워크로드를 고릅니다. 여럿 고르면 한 표로 비교합니다."],
            ["도착지", "도메인·IP·포트나 클러스터 안의 워크로드를 넣습니다. 최대 " + MAX + "개."],
            ["결과", "지금 걸린 정책으로 보낼 수 있는지와 막은 정책을 보여 줍니다. 실제로 요청을 보내지는 않습니다."],
          ].map(([title, text], i) => (
            <div key={title} className="flex gap-3 rounded-xl border border-line bg-surface p-4">
              <span className="tnum grid size-7 shrink-0 place-items-center rounded-full border border-line-strong text-sm font-bold text-ink-2">{i + 1}</span>
              <span>
                <span className="block text-sm font-bold text-ink">{title}</span>
                <span className="mt-0.5 block text-sm text-ink-2">{text}</span>
              </span>
            </div>
          ))}
        </section>
      ) : null}
      {cell ? (
        <div className="rounded-xl border border-line bg-surface shadow-card p-4">
          <ReachPath
            key={`${cell.from}|${targetText(cell.target)}`}
            request={{ from: cell.from, to: cell.target.host, port: cell.target.port > 0 ? String(cell.target.port) : "", protocol: cell.target.protocol }}
            onClose={() => setCell(null)}
          />
        </div>
      ) : null}
      {only && yaml !== "" && next.data?.impact ? (
        <section aria-label="이 주소만 허용했을 때" className="flex flex-col gap-4 rounded-xl border border-line bg-surface shadow-card p-4">
          <h3 className="text-base font-bold text-ink">이 주소만 허용했을 때 달라지는 통신</h3>
          {limitedAlready ? <p className="text-sm font-semibold text-st-degraded">이미 나가는 통신을 허용하는 정책이 있습니다. 그 정책이 연 곳은 그대로 통하므로, 이 주소만 남기려면 그 정책도 고쳐야 합니다.</p> : null}
          <ReachImpact impact={next.data.impact} />
          <div className="flex items-center gap-3">
            <h4 className="text-sm font-bold text-ink">이렇게 만드는 정책</h4>
            <CopyTextButton text={yaml} label="YAML 복사" />
            <span className="text-xs text-ink-3">아직 적용하지 않았습니다.</span>
          </div>
          <YamlEditor label="주소만 허용하는 정책 YAML" value={yaml} readOnly className="h-[320px]" />
        </section>
      ) : null}
    </>
  );
}
