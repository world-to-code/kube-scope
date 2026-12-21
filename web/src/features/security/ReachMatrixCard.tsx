import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { reachMatrixQuery } from "../../api/queries";
import type { ReachCell, ReachOutside } from "../../api/types";
import { CheckIcon } from "../../components/icons";
import { KindBadge } from "../../components/KindBadge";
import { ErrorState, SkeletonRows } from "../../components/States";
import { useUrlState } from "../../lib/params";
import { CELL_LABEL, cellHint, cellKey, outsideText, portText, type CellKey } from "../../lib/reach";

const TONE: Record<CellKey, string> = {
  none: "",
  open: "text-st-healthy",
  some: "bg-st-degraded-soft text-st-degraded",
  deny: "bg-st-error-soft text-st-error",
  unknown: "bg-raised text-ink-3",
};
const OUTSIDE: Record<ReachOutside["verdict"], CellKey> = { allow: "open", limited: "some", mixed: "some", deny: "deny", unknown: "unknown" };
const CELL = "flex h-8 w-full min-w-[46px] items-center justify-center rounded text-xs font-bold";

function Cell({ cell, label, onClick }: { cell: ReachCell; label: string; onClick: () => void }) {
  const key = cellKey(cell);
  if (key === "none") return <span className={`${CELL} text-ink-3`}>·</span>;
  return (
    <button type="button" onClick={onClick} aria-label={`${label}: ${CELL_LABEL[key]}`} title={`${label}\n${cellHint(cell)}`} className={`${CELL} ${TONE[key]} hover:ring-2 hover:ring-ink-3`}>
      {key === "open" ? <CheckIcon width={13} height={13} className="opacity-60" /> : CELL_LABEL[key]}
    </button>
  );
}

/** 줄마다 어느 네임스페이스와 통하는지. namespace 가 없으면 줄이 네임스페이스, 있으면 그 안의 워크로드다. */
export function ReachMatrixCard({ title, namespace, onPick }: { title: string; namespace: string | null; onPick: (uid: string, peer?: string, inbound?: boolean) => void }) {
  const [url] = useUrlState();
  const [inbound, setInbound] = useState(false);
  const query = useQuery(reachMatrixQuery(namespace, url.at));
  const data = query.data;
  if (query.isPending) return <SkeletonRows rows={6} height={40} />;
  if (!data) return <ErrorState error={query.error} onRetry={() => void query.refetch()} />;
  return (
    <section aria-label={title} className="flex flex-col gap-3 p-4">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <div role="group" aria-label="방향" className="inline-flex overflow-hidden rounded-md border border-line-strong">
          {[false, true].map((v) => (
            <button key={String(v)} type="button" aria-pressed={inbound === v} onClick={() => setInbound(v)} className={`h-8 border-l border-line-strong px-3 text-sm font-semibold first:border-l-0 ${inbound === v ? "bg-ink text-surface" : "text-ink-2 hover:bg-raised"}`}>
              {v ? "받는 통신" : "보내는 통신"}
            </button>
          ))}
        </div>
        <span className="flex items-center gap-1 text-xs text-ink-3"><CheckIcon width={12} height={12} className="text-st-healthy" /> 는 모두 통한다는 뜻입니다. 상대 쪽 정책까지 계산했습니다.</span>
      </div>
      <div className="overflow-x-auto">
        <table className="border-separate border-spacing-1 text-left">
          <thead>
            <tr>
              <th scope="col" className="sticky left-0 z-10 bg-surface pr-3 align-bottom text-xs font-semibold whitespace-nowrap text-ink-3">
                {inbound ? "받는 쪽" : "보내는 쪽"}
              </th>
              <th scope="col" className="pb-1 text-center align-bottom text-xs font-semibold text-ink-2">
                클러스터
                <br />밖
              </th>
              {data.namespaces.map((n) => (
                <th key={n} scope="col" className="h-[112px] align-bottom text-xs font-semibold text-ink-2">
                  <span title={n} className={`mx-auto block max-h-[108px] rotate-180 truncate [writing-mode:vertical-rl] ${n === namespace ? "font-bold text-ink" : ""}`}>
                    {n}
                  </span>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {data.rows.map((r) => {
              const outside = inbound ? r.outsideIn : r.outsideOut;
              const key = OUTSIDE[outside.verdict];
              const pair = (other: string) => (inbound ? `${other} → ${r.target.name}` : `${r.target.name} → ${other}`);
              const allowed = outside.items.map((i) => `${i.address === "*" ? "모든 주소" : i.address} ${portText(i.ports)}`).join("\n");
              return (
                <tr key={r.target.uid}>
                  <th scope="row" className="sticky left-0 z-10 bg-surface pr-3 font-normal">
                    <button type="button" onClick={() => onPick(r.target.uid)} className="flex h-8 max-w-[240px] items-center gap-2 text-sm font-bold text-ink hover:text-accent hover:underline">
                      {namespace ? <KindBadge kind={r.target.kind} /> : null}
                      <span className="truncate">{r.target.name}</span>
                      {namespace ? null : <span className="tnum text-xs font-normal text-ink-3">{r.workloads}</span>}
                    </button>
                  </th>
                  <td>
                    <button type="button" onClick={() => onPick(r.target.uid, "*", inbound)} aria-label={`${pair("클러스터 밖")}: ${outsideText(outside)}`} title={`${pair("클러스터 밖")}\n${allowed || outsideText(outside)}`} className={`${CELL} ${TONE[key]} hover:ring-2 hover:ring-ink-3`}>
                      {key === "open" ? <CheckIcon width={13} height={13} className="opacity-60" /> : outside.verdict === "limited" ? `${outside.items.length}곳` : CELL_LABEL[key]}
                    </button>
                  </td>
                  {(inbound ? r.in : r.out).map((c, i) => {
                    const other = data.namespaces[i] ?? "";
                    return (
                      <td key={other}>
                        <Cell cell={c} label={pair(other)} onClick={() => onPick(r.target.uid, other, inbound)} />
                      </td>
                    );
                  })}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </section>
  );
}
