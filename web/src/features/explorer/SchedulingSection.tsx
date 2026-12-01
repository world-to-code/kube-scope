import { useQuery } from "@tanstack/react-query";
import { schedulingQuery } from "../../api/queries";
import type { SchedulingResult } from "../../api/types";
import { errorMessage } from "../../lib/errors";
import { useUrlState } from "../../lib/params";

const RESULT: Record<SchedulingResult, { label: string; tone: string }> = {
  excluded: { label: "제외", tone: "text-st-error" },
  unknown: { label: "알 수 없음", tone: "text-ink-2" },
  passed: { label: "제외할 이유를 찾지 못함", tone: "text-st-healthy" },
};

/** 노드마다 이 Pod 를 받을 수 있는지. 화면에서 고른 시각의 상태로 다시 계산한 것이다. */
export function SchedulingSection({ uid }: { uid: string }) {
  const [url] = useUrlState();
  const query = useQuery(schedulingQuery(uid, url.at));
  if (query.isPending) return <p className="text-sm text-ink-3">불러오는 중입니다.</p>;
  if (!query.data) return <p className="text-sm text-ink-3">{errorMessage(query.error)}</p>;
  const { nodes, partial, notChecked } = query.data;
  return (
    <div className="flex flex-col gap-3 text-sm">
      <p className="text-ink-2">스케줄러의 기록이 아니라, {url.at ? "고른 시각" : "지금"}의 상태로 이 Pod 를 새로 배정한다고 보고 계산한 결과입니다. 어느 노드의 점수가 높은지는 계산하지 않습니다.</p>
      {nodes.length === 0 ? <p className="text-ink-3">볼 수 있는 노드가 없습니다.</p> : null}
      <ul className="flex flex-col gap-2">
        {nodes.map((n) => (
          <li key={n.node.uid} className="rounded-md bg-sunken px-3 py-2">
            <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
              <span className="min-w-0 break-all font-semibold text-ink">
                {n.node.name}
                {n.current ? <span className="ml-2 font-normal text-ink-3">현재 노드</span> : null}
              </span>
              <span className={`font-semibold ${RESULT[n.result].tone}`}>{RESULT[n.result].label}</span>
            </div>
            {n.checks.length > 0 ? (
              <ul className="mt-1 flex flex-col gap-0.5 text-ink-2">
                {n.checks.map((c, i) => (
                  <li key={i} className="break-words">
                    {c.result === "unknown" && n.result === "excluded" ? "알 수 없음: " : ""}
                    {c.detail}
                  </li>
                ))}
              </ul>
            ) : null}
          </li>
        ))}
      </ul>
      {partial ? <p className="text-ink-2">볼 수 없는 노드가 더 있을 수 있습니다.</p> : null}
      {notChecked.length > 0 ? (
        <div className="text-ink-2">
          <p className="font-semibold text-ink">이 Pod 에 있지만 계산하지 않은 조건</p>
          <ul className="mt-1 list-disc pl-5">
            {notChecked.map((v) => (
              <li key={v}>{v}</li>
            ))}
          </ul>
        </div>
      ) : null}
      <p className="text-xs text-ink-3">다른 Pod 에 걸린 조건(podAntiAffinity 등)과 선점도 계산하지 않습니다. 실제로 배정에 실패한 이유는 아래 이벤트의 FailedScheduling 에 나옵니다.</p>
    </div>
  );
}
