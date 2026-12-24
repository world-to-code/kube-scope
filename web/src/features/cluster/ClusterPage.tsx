import { useState, type ReactNode } from "react";
import { Link } from "react-router";
import { useQuery } from "@tanstack/react-query";
import { clusterInfoQuery, kindResourcesQuery, metaQuery, nodeHistoryQuery, nodeUsageQuery } from "../../api/queries";
import type { ClusterComponent, ClusterInfo, ResourceRef } from "../../api/types";
import { ErrorState, SkeletonRows } from "../../components/States";
import { StatusIcon } from "../../components/StatusIcon";
import { UsageChart } from "../../components/UsageChart";
import { errorMessage } from "../../lib/errors";
import { carrySearch, useUrlState } from "../../lib/params";
import { parseQuantity } from "../../lib/resourceTable";
import { STATUS_LABEL } from "../../lib/status";
import { useStoredFlag } from "../../lib/storage";
import { formatSpan } from "../../lib/time";
import { pointsOf, USAGE_RANGES } from "../../lib/usage";
import { UsageBar } from "./UsageBar";

const ROLES: Array<[ClusterComponent["role"], string]> = [
  ["control", "쿠버네티스"],
  ["network", "네트워크"],
  ["storage", "저장소"],
  ["addon", "그 밖의 구성 요소"],
];
function Section({ title, note, children }: { title: string; note?: ReactNode; children: ReactNode }) {
  return (
    <section aria-label={title} className="flex flex-col gap-2">
      <h2 className="display text-lg text-ink">{title}</h2>
      {note ? <p className="text-sm text-ink-3">{note}</p> : null}
      {children}
    </section>
  );
}

function ResourceLink({ target }: { target: ResourceRef }) {
  const [url] = useUrlState();
  return (
    <Link to={{ pathname: `/inspect/${encodeURIComponent(target.uid)}`, search: carrySearch(url) }} className="font-bold text-accent hover:underline">
      {target.name}
    </Link>
  );
}

/** 값이 하나면 그대로, 여럿이면 모두 보이고 섞여 있다고 알린다. */
function Versions({ values }: { values: readonly string[] }) {
  return (
    <span className="font-mono text-sm break-all text-ink">
      {values.join(", ") || "알 수 없음"}
      {values.length > 1 ? <span className="ml-2 font-sans font-semibold text-st-degraded">버전이 섞여 있음</span> : null}
    </span>
  );
}

function useClusterInfo() {
  const [url] = useUrlState();
  return useQuery(clusterInfoQuery(url.at));
}

function Loading({ query }: { query: ReturnType<typeof useClusterInfo> }) {
  return query.isError ? <ErrorState error={query.error} onRetry={() => void query.refetch()} /> : <SkeletonRows rows={10} />;
}

const distinct = (values: readonly string[]) => [...new Set(values.filter(Boolean))].sort();

/** 보기 방식: 지금 사용률(원형) 또는 사용 추이(선). 사람마다 기억한다. */
const TREND_VIEW = "kubescope.cluster.trend";

function Segmented<T extends string>({ label, value, options, onChange }: { label: string; value: T; options: ReadonlyArray<{ value: T; label: string }>; onChange: (v: T) => void }) {
  return (
    <div role="group" aria-label={label} className="inline-flex self-start rounded-md border border-line-strong p-0.5">
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          aria-pressed={value === o.value}
          onClick={() => onChange(o.value)}
          className={`h-8 rounded px-3 text-sm font-semibold ${value === o.value ? "bg-ink text-surface" : "text-ink-2 hover:bg-raised"}`}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

/** 클러스터 탭의 첫 화면: 노드마다 상태, 버전, 사용률. */
export function ClusterOverview() {
  const [url] = useUrlState();
  const query = useClusterInfo();
  const meta = useQuery(metaQuery(null));
  const nodesQuery = useQuery(kindResourcesQuery("Node", null, url.at));
  const usage = useQuery(nodeUsageQuery(url.at, true));
  const canTrend = meta.data?.nodeHistory === true;
  const [trendPref, setTrendPref] = useStoredFlag(TREND_VIEW, false);
  const trend = canTrend && trendPref;
  const longest = meta.data?.usageMaxMinutes ?? 2880;
  const ranges = USAGE_RANGES.filter((r) => r.minutes >= 60 && r.minutes <= longest);
  const [minutes, setMinutes] = useState(360);
  const history = useQuery(nodeHistoryQuery(minutes, trend));

  const data = query.data;
  if (!data) return <Loading query={query} />;
  const byName = new Map((nodesQuery.data?.items ?? []).map((n) => [n.name, n] as const));
  const used = new Map((usage.data?.items ?? []).map((u) => [u.node, u] as const));
  const points = new Map((history.data?.items ?? []).map((h) => [h.node, h.points] as const));

  return (
    <div className="flex h-full min-h-0 flex-col gap-6 overflow-y-auto bg-surface px-4 py-5 sm:px-6">
      <Section title="노드">
        {data.nodes.length === 0 ? (
          <p className="text-sm text-ink-2">볼 수 있는 노드가 없습니다.</p>
        ) : (
          <>
            <div className="flex flex-wrap items-center justify-between gap-3">
              <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
                <dt className="text-ink-3">kubelet</dt>
                <dd>
                  <Versions values={distinct(data.nodes.map((n) => n.kubelet))} />
                </dd>
                <dt className="text-ink-3">컨테이너 런타임</dt>
                <dd>
                  <Versions values={distinct(data.nodes.map((n) => n.runtime))} />
                </dd>
              </dl>
              <div className="flex flex-wrap items-center gap-2">
                {trend ? (
                  <div role="group" aria-label="노드 사용 추이 기간" className="flex flex-wrap gap-1">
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
                ) : null}
                {canTrend ? (
                  <Segmented
                    label="사용률 보기"
                    value={trend ? "line" : "pie"}
                    options={[
                      { value: "pie", label: "지금" },
                      { value: "line", label: "추이" },
                    ]}
                    onChange={(v) => setTrendPref(v === "line")}
                  />
                ) : null}
              </div>
            </div>
            <div className={`grid gap-4 ${trend ? "" : "md:grid-cols-2 2xl:grid-cols-3"}`}>
              {data.nodes.map((n) => {
                const res = byName.get(n.node.name);
                const u = used.get(n.node.name);
                const p = points.get(n.node.name);
                return (
                  <section key={n.node.uid} aria-label={`노드 ${n.node.name}`} className="flex flex-col gap-3 rounded-md border border-line px-4 py-3">
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                      {res ? <StatusIcon status={res.status} size={16} /> : null}
                      <ResourceLink target={n.node} />
                      {res ? <span className="text-sm text-ink-2">{res.reason || STATUS_LABEL[res.status]}</span> : null}
                    </div>
                    {/* 버전은 한 줄 (운영체제는 title) */}
                    <p className="flex flex-wrap gap-x-3 gap-y-0.5 text-xs text-ink-3" title={[n.os, n.arch].filter(Boolean).join(", ")}>
                      {[["kubelet", n.kubelet], ["런타임", n.runtime.replace("://", " ")], ["커널", n.kernel]].map(([label, value]) => (
                        <span key={label}>
                          {label} <span className="font-mono text-ink-2">{value || "-"}</span>
                        </span>
                      ))}
                    </p>
                    {trend ? (
                      !history.data ? (
                        <p className="text-sm text-ink-3">{history.isError ? errorMessage(history.error) : "불러오는 중입니다."}</p>
                      ) : !p ? (
                        <p className="text-sm text-ink-2">이 노드의 측정값이 없습니다.</p>
                      ) : (
                        <div aria-label={`${n.node.name} 사용 추이`} role="region" className={`grid gap-4 lg:grid-cols-2 transition-opacity ${history.isPlaceholderData ? "opacity-60" : ""}`}>
                          {(["cpu", "memory"] as const).map((m) => (
                            <UsageChart key={m} metric={m} points={pointsOf({ uid: n.node.uid, namespace: "", name: n.node.name, deleted: false, points: p }, m)} from={Date.parse(history.data.from)} to={Date.parse(history.data.to)} step={history.data.stepSeconds} request={null} live />
                          ))}
                        </div>
                      )
                    ) : (
                      <div className="flex flex-col gap-3">
                        {/* 예약(요청 합): 새 Pod 가 더 들어갈 수 있는지는 이것으로 정해진다 */}
                        {n.reserved ? (
                          <div role="group" aria-label={`${n.node.name} 예약`} className="flex flex-col gap-2">
                            <p className="text-xs font-semibold text-ink-3">예약 (요청 합)</p>
                            <UsageBar verb="예약" metric="cpu" used={n.reserved.cpu} capacity={n.reserved.cpuMax} partial={n.reserved.partial} />
                            <UsageBar verb="예약" metric="memory" used={n.reserved.memory} capacity={n.reserved.memoryMax} partial={n.reserved.partial} />
                            <UsageBar verb="예약" metric="pods" used={n.reserved.pods} capacity={n.reserved.podsMax} partial={n.reserved.partial} />
                          </div>
                        ) : null}
                        {url.at !== null ? (
                          <p className="text-sm text-ink-3">과거 시점에서는 지금 사용률을 보여 주지 않습니다.</p>
                        ) : (
                          <div role="group" aria-label={`${n.node.name} 지금 사용`} className="flex flex-col gap-2">
                            <p className="text-xs font-semibold text-ink-3">지금 사용</p>
                            <UsageBar metric="cpu" used={u ? u.cpuMilli / 1000 : undefined} capacity={parseQuantity(res?.summary?.cpu)} />
                            <UsageBar metric="memory" used={u?.memoryBytes} capacity={parseQuantity(res?.summary?.memory)} />
                          </div>
                        )}
                      </div>
                    )}
                  </section>
                );
              })}
            </div>
            <p className="text-xs text-ink-3">
              {trend && history.data
                ? `Prometheus(node-exporter)에서 읽었습니다. 점 하나는 ${formatSpan(history.data.stepSeconds)} 간격이고, CPU 는 그 동안의 평균(idle·iowait·steal 제외), 메모리는 전체에서 쓸 수 있는 양을 뺀 가장 큰 값입니다. 추이는 과거 시점을 골라도 지금까지를 보여 줍니다.`
                : "예약은 노드에 배정된 Pod 의 요청 합, 사용은 지금 사용량(metrics-server)을 노드의 할당 가능 양과 비교합니다. 새 Pod 가 들어갈 수 있는지는 예약으로 정해집니다. 85% 이상이면 '높음' 으로 표시합니다."}{" "}
              runc 같은 OCI 런타임의 버전은 쿠버네티스 API 에 없어 나오지 않습니다.
            </p>
          </>
        )}
      </Section>
    </div>
  );
}

function Components({ data }: { data: ClusterInfo }) {
  return (
    <Section title="구성 요소" note="실행 중인 Pod의 이미지 태그입니다. 알려진 구성 요소만 찾습니다.">
      {data.components.length === 0 ? <p className="text-sm text-ink-2">찾은 구성 요소가 없습니다.</p> : null}
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        {ROLES.map(([role, label]) => {
          const items = data.components.filter((c) => c.role === role);
          return items.length === 0 ? null : (
            <div key={role} className="rounded-md border border-line px-3 py-2">
              <h3 className="text-sm font-bold text-ink-2">{label}</h3>
              <dl>
                {items.map((c) => (
                  <div key={c.name} className="border-t border-line py-1.5 first:border-t-0">
                    <dt className="text-sm font-semibold text-ink">
                      {c.name} <span className="tnum font-normal text-ink-3">Pod {c.pods}개</span>
                    </dt>
                    <dd>
                      <Versions values={c.versions} />
                    </dd>
                  </div>
                ))}
              </dl>
            </div>
          );
        })}
      </div>
    </Section>
  );
}

/** 쿠버네티스를 이루는 구성 요소와 그 버전. Helm 차트와 CRD 는 애드온 화면에 있다. */
export function ClusterComponents() {
  const query = useClusterInfo();
  if (!query.data) return <Loading query={query} />;
  return (
    <div className="flex h-full min-h-0 flex-col gap-5 overflow-y-auto bg-surface px-4 py-5 sm:px-6">
      <Components data={query.data} />
    </div>
  );
}
