import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { nodeHistoryQuery } from "../../api/queries";
import type { PodUsage } from "../../api/types";
import { UsageChart } from "../../components/UsageChart";
import { errorMessage } from "../../lib/errors";
import { formatSpan } from "../../lib/time";
import { pointsOf, USAGE_RANGES } from "../../lib/usage";

/** 노드마다 CPU·메모리 추이. Prometheus(node-exporter)에서 읽는다. 볼 수 있는 노드만 나온다. */
export function NodeTrends({ longest }: { longest: number }) {
  const ranges = USAGE_RANGES.filter((r) => r.minutes >= 60 && r.minutes <= longest);
  const [minutes, setMinutes] = useState(360);
  const query = useQuery(nodeHistoryQuery(minutes, true));
  const data = query.data;
  const nodes = useMemo(
    () => (data?.items ?? []).map((n): PodUsage => ({ uid: n.node, namespace: "", name: n.node, deleted: false, points: n.points })),
    [data],
  );
  return (
    <div className="flex flex-col gap-4">
      <div role="group" aria-label="노드 사용 추이 기간" className="flex flex-wrap gap-1.5">
        {ranges.map((r) => (
          <button
            key={r.minutes}
            type="button"
            aria-pressed={minutes === r.minutes}
            onClick={() => setMinutes(r.minutes)}
            className={`tnum h-8 rounded-md border px-2.5 text-xs font-semibold ${minutes === r.minutes ? "border-accent bg-accent-soft text-accent" : "border-line text-ink-2 hover:bg-raised"}`}
          >
            {r.label}
          </button>
        ))}
      </div>
      {!data ? (
        <p className="text-sm text-ink-3">{query.isError ? errorMessage(query.error) : "불러오는 중입니다."}</p>
      ) : nodes.length === 0 ? (
        <p className="text-sm text-ink-2">볼 수 있는 노드의 측정값이 없습니다.</p>
      ) : (
        <div className={`flex flex-col gap-5 transition-opacity ${query.isPlaceholderData ? "opacity-60" : ""}`}>
          {nodes.map((n) => (
            <section key={n.uid} aria-label={`${n.name} 사용 추이`} className="flex flex-col gap-2">
              <h3 className="text-sm font-bold text-ink">{n.name}</h3>
              <div className="grid gap-4 lg:grid-cols-2">
                {(["cpu", "memory"] as const).map((m) => (
                  <UsageChart key={m} metric={m} points={pointsOf(n, m)} from={Date.parse(data.from)} to={Date.parse(data.to)} step={data.stepSeconds} request={null} live />
                ))}
              </div>
            </section>
          ))}
          <p className="text-xs text-ink-3">
            {`Prometheus(node-exporter)에서 읽었습니다. 점 하나는 ${formatSpan(data.stepSeconds)} 간격이고, CPU 는 그 동안의 평균(idle·iowait·steal 제외), 메모리는 전체에서 쓸 수 있는 양을 뺀 가장 큰 값입니다. 노드의 호스트 이름으로 찾습니다.`}
          </p>
        </div>
      )}
    </div>
  );
}
