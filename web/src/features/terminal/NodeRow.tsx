import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ApiError, api } from "../../api/client";
import { accessMeQuery, accessRequestsQuery } from "../../api/queries";
import type { AccessRequest } from "../../api/types";
import { useNow } from "../../lib/clock";
import { parseTime } from "../../lib/time";
import { BUTTON, FIELD, PRIMARY } from "../access/parts";

const SPANS = [15, 30, 60] as const;

/** 내 노드 셸 요청 가운데 이 노드의 가장 새것. 승인된 것은 끝나는 때(승인 시각 + 기간)도 */
function latest(items: readonly AccessRequest[], me: string, node: string): { r: AccessRequest; until: number | null } | null {
  const mine = items.filter((r) => r.user === me && r.permission === "node.shell" && r.scope.resource === "nodes" && r.scope.name === node).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  const r = mine[0];
  if (!r) return null;
  const at = parseTime(r.decidedAt ?? "");
  return { r, until: r.status === "approved" && at !== null ? at + r.minutes * 60_000 : null };
}

/**
 * 터미널의 노드 한 줄: 승인 상태와 동작. 승인됨(남은 시간)이면 "열기", 기다리는 중이면 표시만, 아니면 "요청".
 * 요청은 이 자리에서: 대상은 이 노드, 기간과 이유만 고른다. 마지막 판단은 서버가 한다 (승인 없이 열 수 있는 사람도 있다).
 */
export function NodeRow({ node, onOpen }: { node: string; onOpen: () => void }) {
  const me = useQuery(accessMeQuery()).data?.id ?? "";
  const requests = useQuery({ ...accessRequestsQuery(), refetchInterval: 30_000 });
  const now = useNow();
  const qc = useQueryClient();
  const [asking, setAsking] = useState(false);
  const [minutes, setMinutes] = useState<number>(30);
  const [reason, setReason] = useState("");
  const send = useMutation({
    mutationFn: () => api.accessRequestCreate({ permission: "node.shell", scope: { namespace: "", group: "", resource: "nodes", name: node }, minutes, reason: reason.trim() }),
    onSuccess: () => {
      setAsking(false);
      setReason("");
      void qc.invalidateQueries({ queryKey: accessRequestsQuery().queryKey });
    },
  });
  const last = me ? latest(requests.data?.items ?? [], me, node) : null;
  const left = last?.until != null ? last.until - now : null;
  const approved = left !== null && left > 0;
  const waiting = last?.r.status === "pending";
  return (
    <li className="flex flex-col gap-2 border-b border-line py-2 last:border-b-0">
      <div className="flex items-center gap-2">
        <span className="min-w-0 flex-1 truncate font-mono text-sm">{node}</span>
        {approved ? (
          <span className="tnum shrink-0 rounded-full bg-st-healthy-soft px-2 py-0.5 text-xs font-semibold text-st-healthy">{`승인됨 · ${Math.max(1, Math.round(left / 60_000))}분 남음`}</span>
        ) : waiting ? (
          <span className="shrink-0 rounded-full bg-st-pending-soft px-2 py-0.5 text-xs font-semibold text-st-pending">승인 기다림</span>
        ) : null}
        {approved || !waiting ? (
          <button type="button" onClick={onOpen} className={approved ? PRIMARY : BUTTON} title={approved ? undefined : "승인 없이 열 수 있는 권한이 있으면 열립니다"}>
            {approved ? "열기" : "셸"}
          </button>
        ) : null}
        {!approved && !waiting ? (
          <button type="button" aria-expanded={asking} onClick={() => setAsking(!asking)} className={BUTTON}>
            요청
          </button>
        ) : null}
      </div>
      {asking ? (
        <form
          aria-label={`${node} 셸 요청`}
          className="flex flex-col gap-2 rounded-md bg-raised p-2.5 text-sm"
          onSubmit={(e) => {
            e.preventDefault();
            if (reason.trim()) send.mutate();
          }}
        >
          <div role="radiogroup" aria-label="기간" className="flex gap-1.5">
            {SPANS.map((m) => (
              <button key={m} type="button" role="radio" aria-checked={minutes === m} onClick={() => setMinutes(m)} className={`h-8 rounded-md border px-2.5 text-xs font-semibold ${minutes === m ? "border-accent bg-accent-soft text-accent" : "border-line-strong bg-surface text-ink-2"}`}>
                {`${m}분`}
              </button>
            ))}
          </div>
          <input aria-label="이유" value={reason} onChange={(e) => setReason(e.target.value)} placeholder="이유 (승인하는 사람이 봅니다)" className={FIELD} />
          {send.isError ? <p role="alert" className="text-xs font-semibold text-st-error">{send.error instanceof ApiError ? send.error.message : "요청하지 못했습니다."}</p> : null}
          <div className="flex justify-end gap-2">
            <button type="button" onClick={() => setAsking(false)} className={BUTTON}>
              취소
            </button>
            <button type="submit" disabled={!reason.trim() || send.isPending} className={`${PRIMARY} disabled:opacity-60`}>
              요청 보내기
            </button>
          </div>
        </form>
      ) : null}
    </li>
  );
}
