import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { metaQuery, resourceUsageQuery } from "../../api/queries";
import type { PodUsage, ResourceDetail, ResourceRef } from "../../api/types";
import { Sparkline } from "../../components/Sparkline";
import { UsageChart } from "../../components/UsageChart";
import { errorMessage } from "../../lib/errors";
import { useUrlState } from "../../lib/params";
import { podRequest } from "../../lib/resourceTable";
import { formatClock, formatSpan } from "../../lib/time";
import { formatUsage, indexUsage, latest, METRIC_LABEL, pointsOf, USAGE_RANGES, type UsageIndex, type UsageMetric } from "../../lib/usage";

const METRICS: readonly UsageMetric[] = ["cpu", "memory"];
function PodRow({ pod, index, onSelect }: { pod: PodUsage; index: UsageIndex; onSelect: (r: ResourceRef) => void }) {
  return (
    <li className="border-b border-line last:border-b-0">
      <button
        type="button"
        onClick={() => onSelect({ uid: pod.uid, kind: "Pod", namespace: pod.namespace, name: pod.name })}
        className="flex w-full flex-col gap-1 rounded-md px-1 py-2 text-left hover:bg-raised"
      >
        <span className="text-sm font-semibold break-all text-ink">
          {pod.name}
          {pod.deleted ? <span className="ml-2 font-normal text-st-terminating">삭제됨</span> : null}
        </span>
        <span className="grid grid-cols-2 gap-x-3">
          {METRICS.map((m) => {
            const points = pointsOf(pod, m);
            const now = latest(points, index.to);
            return (
              <span key={m} className="flex min-w-0 flex-wrap items-center gap-x-2">
                <Sparkline points={points} from={index.from} to={index.to} step={index.step} />
                <span className="flex flex-col">
                  <span className="text-xs text-ink-3">{METRIC_LABEL[m]}</span>
                  <span className="tnum text-sm font-bold text-ink">{now ? formatUsage(now.v, m) : "—"}</span>
                </span>
              </span>
            );
          })}
        </span>
      </button>
    </li>
  );
}

/** Pod 하나의 시간 그래프, 또는 워크로드가 만든 Pod 들의 추이. */
export function UsageSection({ resource, onSelect }: { resource: ResourceDetail; onSelect: (r: ResourceRef) => void }) {
  const [url] = useUrlState();
  const [minutes, setMinutes] = useState<number>(60);
  const meta = useQuery(metaQuery(null));
  const longest = meta.data?.usageMaxMinutes ?? 2880;
  const ranges = USAGE_RANGES.filter((r) => r.minutes <= longest);
  const prometheus = longest > 2880;
  const query = useQuery(resourceUsageQuery(resource.uid, url.at, minutes));
  const index = useMemo(() => indexUsage(query.data), [query.data]);
  const pod = resource.kind === "Pod" ? index?.pods.get(resource.uid) : undefined;
  const series = useMemo(() => ({ cpu: pointsOf(pod, "cpu"), memory: pointsOf(pod, "memory") }), [pod]);

  return (
    <div className="flex flex-col gap-4">
      <div role="group" aria-label="사용량 기간" className="flex flex-wrap gap-1.5">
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
      {query.isPending ? (
        <p className="text-sm text-ink-3">불러오는 중입니다.</p>
      ) : !index ? (
        <p className="text-sm text-ink-3">{errorMessage(query.error)}</p>
      ) : index.pods.size === 0 ? (
        <p className="text-sm text-ink-2">{`이 기간에 볼 수 있는 측정값이 없습니다. ${prometheus ? "48시간보다 앞은 Prometheus 에서 읽고," : "측정값은 48시간 동안 남고,"} 새 Pod 는 1분쯤 뒤에 나옵니다. 사용량 보기 권한이 없어도 나오지 않습니다.`}</p>
      ) : (
        <div className={`flex flex-col gap-4 transition-opacity ${query.isPlaceholderData ? "opacity-60" : ""}`}>
          {pod ? (
            <>
              {METRICS.map((m) => (
                <UsageChart key={m} metric={m} points={series[m]} from={index.from} to={index.to} step={index.step} request={podRequest(resource.detail, m)} live={url.at === null} />
              ))}
              <details className="text-sm">
                <summary className="cursor-pointer font-semibold text-ink-2">표로 보기</summary>
                <div className="mt-2 max-h-64 overflow-y-auto rounded-md border border-line">
                  <table className="tnum w-full text-right text-xs">
                    <thead className="sticky top-0 bg-raised text-ink-2">
                      <tr>
                        <th scope="col" className="px-2 py-1.5 text-left">시각</th>
                        <th scope="col" className="px-2 py-1.5">CPU (코어)</th>
                        <th scope="col" className="px-2 py-1.5">메모리</th>
                      </tr>
                    </thead>
                    <tbody>
                      {[...pod.points].reverse().map(([t, cpu, memory]) => (
                        <tr key={t} className="border-t border-line">
                          <td className="px-2 py-1 text-left text-ink-2">{formatClock(t * 1000, index.to)}</td>
                          <td className="px-2 py-1">{formatUsage(cpu / 1e6, "cpu")}</td>
                          <td className="px-2 py-1">{formatUsage(memory, "memory")}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </details>
            </>
          ) : (
            <ul>
              {[...index.pods.values()].map((p) => (
                <PodRow key={p.uid} pod={p} index={index} onSelect={onSelect} />
              ))}
            </ul>
          )}
          {query.data?.truncated ? <p className="text-sm font-semibold text-st-degraded">볼 수 있는 Pod 가 더 있습니다. 앞의 {index.pods.size}개만 보여 줍니다.</p> : null}
          <p className="text-xs text-ink-3">
            {query.data?.source === "prometheus"
              ? `Prometheus 에서 읽었습니다. 점 하나는 ${formatSpan(index.step)} 간격이고, CPU 는 그 동안의 평균, 메모리는 가장 큰 값입니다.`
              : index.step > 30
                ? `점 하나는 ${formatSpan(index.step)} 동안의 가장 큰 값입니다.`
                : "30초마다 측정합니다."}{" "}
            측정이 없는 때는 비워 둡니다.
            {pod ? " 요청은 Pod 전체의 합입니다." : " 작은 그래프의 높이는 Pod 마다 달라, 서로 비교할 때는 숫자를 보세요."}
          </p>
        </div>
      )}
    </div>
  );
}
