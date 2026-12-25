import { Link } from "react-router";
import { useQuery } from "@tanstack/react-query";
import { resourceUsageQuery } from "../../api/queries";
import type { CostReport, Kind } from "../../api/types";
import { CopyTextButton } from "../../components/CopyTextButton";
import { CloseIcon } from "../../components/icons";
import { KindBadge } from "../../components/KindBadge";
import { UsageChart } from "../../components/UsageChart";
import { indexUsage, pointsOf, type UsageMetric } from "../../lib/usage";
import { money } from "./format";
import { useUidOf } from "./uidOf";
import { RequestFix } from "../fixes/RequestFix";
import { ApplyRequests } from "./ApplyRequests";
import { basisOf, coresQuantity, memoryQuantity, workloadDelta } from "./recommend";

type Workload = CostReport["workloads"][number];

const SHORT: Record<string, string> = { Deployment: "deploy", StatefulSet: "statefulset", DaemonSet: "daemonset", ReplicaSet: "replicaset" };

/**
 * 줄일 곳 한 줄의 옆 상자: 추천의 기준 기간(며칠 최대 또는 24시간) 사용 그래프와 추천 선, 바뀌는 줄, 영향, 그리고 고치는 길.
 * 고치는 길은 넷이다. 챗봇에 수정안(PR) 요청, 바로 적용(확인 창, Git 이 관리하지 않는 것만), 화면의 YAML 편집, kubectl 명령 복사.
 * Argo CD 가 관리하는 워크로드는 Git 을 고쳐야 되돌아가지 않는다고 알린다.
 */
export function FixPanel({ w, r, onClose }: { w: Workload; r: CostReport; onClose: () => void }) {
  const c = r.price.currency;
  const uid = useUidOf(w.kind, w.namespace, w.name).data ?? null;
  const basis = basisOf(r);
  const span = basis.days === null ? "24시간" : `${basis.days}일`;
  const usage = useQuery({ ...resourceUsageQuery(uid ?? "", null, (basis.days ?? 1) * 1440), enabled: uid !== null });
  const index = indexUsage(usage.data);
  // 추천은 Pod 하나 기준이라 가장 많이 쓴 Pod 를 그린다
  const busiest = (m: UsageMetric) => [...(index?.pods.values() ?? [])].map((p) => pointsOf(p, m)).sort((a, b) => Math.max(0, ...b.map((x) => x.v)) - Math.max(0, ...a.map((x) => x.v)))[0] ?? [];
  const delta = w.under ? Math.max(0, workloadDelta(w, r.rates)) : -w.savings;
  const cpuFrom = coresQuantity(w.cpu);
  const cpuTo = coresQuantity(w.cpuWant);
  const memFrom = memoryQuantity(w.memory);
  const memTo = memoryQuantity(w.memoryWant);
  const command = `kubectl -n ${w.namespace} set resources ${SHORT[w.kind] ?? w.kind.toLowerCase()}/${w.name} --requests=cpu=${cpuTo},memory=${memTo}`;
  return (
    <div className="flex h-full flex-col">
      <div className="flex items-center gap-2 border-b border-line px-5 py-3">
        <KindBadge kind={w.kind as Kind} />
        <h2 className="min-w-0 flex-1 truncate text-base font-bold text-ink">{`${w.namespace}/${w.name}`}</h2>
        <button type="button" aria-label="닫기" onClick={onClose} className="inline-flex h-8 w-8 items-center justify-center rounded-md text-ink-2 hover:bg-raised">
          <CloseIcon width={14} height={14} />
        </button>
      </div>
      <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-5 py-4 [&>*]:shrink-0">
        {index ? (
          (["memory", "cpu"] as const).map((m) => (
            <figure key={m} className="flex flex-col gap-1">
              <UsageChart metric={m} points={busiest(m)} from={index.from} to={index.to} step={index.step} request={m === "cpu" ? w.cpuWant : w.memoryWant} requestLabel="추천" live />
              <figcaption className="text-xs text-ink-3">{m === "cpu" ? `CPU ${span} · 선은 추천 ${cpuTo} (요청 ${cpuFrom})` : `메모리 ${span} · 선은 추천 ${memTo} (요청 ${memFrom})`}</figcaption>
            </figure>
          ))
        ) : (
          <p className="text-sm text-ink-3">{uid === null && !usage.isFetching ? "사용 기록을 찾는 중입니다." : "사용 기록을 불러오는 중입니다."}</p>
        )}
        <section aria-label="바뀌는 줄" className="overflow-hidden rounded-lg border border-line font-mono text-xs">
          <p className="border-b border-line bg-raised px-3 py-2 text-ink-2">{`${w.kind} ${w.namespace}/${w.name} · 컨테이너마다`}</p>
          <p className="px-3 py-1 text-ink-2">resources:</p>
          <p className="bg-st-error-soft px-3 py-1 text-ink">{`-   requests: { cpu: ${cpuFrom}, memory: ${memFrom} }`}</p>
          <p className="bg-st-healthy-soft px-3 py-1 text-ink">{`+   requests: { cpu: ${cpuTo}, memory: ${memTo} }`}</p>
        </section>
        <ul aria-label="영향" className="flex flex-col gap-2 rounded-lg border border-line px-4 py-3 text-sm text-ink">
          <li>{`Pod ${w.pods}개가 차례로 다시 뜹니다`}</li>
          <li className={delta > 0 ? "font-semibold text-st-error" : "font-semibold text-st-healthy"}>{delta > 0 ? `월 ${money(delta, c)} 늘어남 (요청이 사용보다 작아 올립니다)` : `월 ${money(-delta, c)} 줄어듦`}</li>
          <li className="text-ink-2">Argo CD 나 Helm 으로 배포했다면 Git 의 값 파일을 고쳐야 다음 동기화에서 되돌아가지 않습니다.</li>
        </ul>
        <section aria-label="명령" className="flex flex-col gap-1.5">
          <div className="flex items-center gap-2">
            <h3 className="text-xs font-bold text-ink-3">kubectl 명령</h3>
            <CopyTextButton text={command} label="명령 복사" />
          </div>
          <code className="rounded-md bg-sunken px-3 py-2 font-mono text-xs break-all text-ink">{command}</code>
        </section>
      </div>
      <div className="flex flex-wrap items-center justify-end gap-2 whitespace-nowrap border-t border-line px-5 py-3">
        <button type="button" onClick={onClose} className="h-9 rounded-md px-3 text-sm font-semibold text-ink-2 hover:bg-raised">
          취소
        </button>
        {uid ? (
          <Link to={`/inspect/${encodeURIComponent(uid)}?tab=yaml`} className="inline-flex h-9 items-center rounded-md border border-line-strong px-3 text-sm font-bold text-ink hover:bg-raised">
            YAML 편집에서 고치기
          </Link>
        ) : null}
        {uid ? <ApplyRequests target={{ kind: w.kind, namespace: w.namespace, name: w.name, uid }} cpu={cpuTo} memory={memTo} pods={w.pods} /> : null}
        <RequestFix
          body={{
            kind: "cost",
            target: { kind: w.kind, namespace: w.namespace, name: w.name },
            pods: w.pods,
            cpu: w.cpu,
            cpuWant: w.cpuWant,
            memory: w.memory,
            memoryWant: w.memoryWant,
            cpuUsed: w.cpuUsed,
            memoryUsed: w.memoryUsed,
            ...(basis.days !== null ? { peakDays: basis.days } : {}),
          }}
        />
      </div>
    </div>
  );
}
