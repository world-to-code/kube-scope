import { useMemo, useState, type ReactNode } from "react";
import { Link } from "react-router";
import { useQuery } from "@tanstack/react-query";
import { catalogKindsQuery, clusterInfoQuery, crdsQuery, kindResourcesQuery, metaQuery, nodeHistoryQuery, nodeUsageQuery } from "../../api/queries";
import type { CatalogKind, ClusterChart, ClusterComponent, ClusterInfo, ResourceRef } from "../../api/types";
import { EmptyState, ErrorState, SkeletonRows } from "../../components/States";
import { StatusIcon } from "../../components/StatusIcon";
import { UsageChart } from "../../components/UsageChart";
import { kindKey } from "../../lib/browse";
import { errorMessage } from "../../lib/errors";
import { namespaceLabel } from "../../lib/kinds";
import { carrySearch, useUrlState } from "../../lib/params";
import { formatAge, parseQuantity } from "../../lib/resourceTable";
import { STATUS_LABEL } from "../../lib/status";
import { useStoredFlag } from "../../lib/storage";
import { formatSpan, parseTime } from "../../lib/time";
import { pointsOf, USAGE_RANGES } from "../../lib/usage";
import { useRefTime } from "../../lib/useRefTime";
import { UsageDonut } from "./UsageDonut";

const ROLES: Array<[ClusterComponent["role"], string]> = [
  ["control", "쿠버네티스"],
  ["network", "네트워크"],
  ["storage", "저장소"],
  ["addon", "그 밖의 구성 요소"],
];
const TH = "h-9 border-b border-line-strong px-3 text-left text-xs font-semibold text-ink-2 whitespace-nowrap";
const TD = "border-b border-line px-3 py-2 align-top text-sm";

function Section({ title, note, children }: { title: string; note?: ReactNode; children: ReactNode }) {
  return (
    <section aria-label={title} className="flex flex-col gap-2">
      <h2 className="display text-lg text-ink">{title}</h2>
      {note ? <p className="text-sm text-ink-3">{note}</p> : null}
      {children}
    </section>
  );
}

function Table({ head, children }: { head: readonly string[]; children: ReactNode }) {
  return (
    <div className="overflow-x-auto rounded-md border border-line">
      <table className="w-full min-w-[860px] border-collapse">
        <thead className="bg-raised">
          <tr>
            {head.map((h) => (
              <th key={h} scope="col" className={TH}>
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>{children}</tbody>
      </table>
    </div>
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

function ChartRow({ chart: c, now }: { chart: ClusterChart; now: number }) {
  const oldest = parseTime(c.oldest);
  const synced = parseTime(c.app?.syncedAt ?? null);
  const own = c.app?.chart === c.chart ? c.app : null;
  // 앱에 적은 버전과 실행 중인 것이 다르면 업그레이드가 아직 끝나지 않은 것일 수 있다. 앞의 v 는 무시한다.
  const differs = own !== null && c.version !== "" && /^v?\d+\.\d+\.\d+/.test(own.version) && own.version.replace(/^v/, "").replace(/\+/g, "_") !== c.version.replace(/^v/, "");
  return (
    <tr>
      <td className={`${TD} font-semibold text-ink`}>
        {c.chart}
        {c.app && !own ? <span className="block text-xs font-normal text-ink-3">{c.app.chart} 앱이 배포</span> : null}
      </td>
      <td className={`${TD} font-mono`}>
        {c.version || own?.version || "알 수 없음"}
        {c.version === "" && own ? <span className="block font-sans text-xs text-ink-3">Argo CD 설정 기준</span> : null}
        {differs ? <span className="block font-sans text-xs font-semibold text-st-degraded">설정은 {own.version}</span> : null}
      </td>
      <td className={`${TD} font-mono`}>{c.appVersion || "-"}</td>
      <td className={TD}>{c.namespace ? namespaceLabel(c.namespace) : "-"}</td>
      <td className={TD}>
        {c.app ? (
          <>
            <ResourceLink target={c.app} />
            <span className="block text-xs text-ink-3">{[c.app.sync, c.app.health].filter(Boolean).join(", ")}</span>
          </>
        ) : (
          "연결된 앱 없음"
        )}
      </td>
      <td className={`${TD} tnum whitespace-nowrap`}>{oldest === null ? "-" : `${formatAge(now - oldest)} 전`}</td>
      <td className={`${TD} tnum whitespace-nowrap`}>{synced === null ? "-" : `${formatAge(now - synced)} 전`}</td>
    </tr>
  );
}

function Crds() {
  const [url] = useUrlState();
  const [q, setQ] = useState("");
  const crds = useQuery(crdsQuery());
  const kinds = useQuery(catalogKindsQuery());
  const groups = useMemo(() => {
    const byName = new Map<string, CatalogKind>((kinds.data?.items ?? []).map((k) => [`${k.resource}.${k.group}`, k]));
    const out = new Map<string, Array<{ name: string; kind: CatalogKind | undefined }>>();
    for (const c of crds.data ?? []) {
      const kind = byName.get(c.name);
      if (!`${c.name} ${kind?.kind ?? ""}`.toLowerCase().includes(q.trim().toLowerCase())) continue;
      const group = c.name.slice(c.name.indexOf(".") + 1);
      out.set(group, [...(out.get(group) ?? []), { name: c.name, kind }]);
    }
    return [...out].sort(([a], [b]) => a.localeCompare(b));
  }, [crds.data, kinds.data, q]);

  return (
    <Section title="CRD" note={`설치한 사용자 정의 리소스의 종류입니다. ${crds.data ? `모두 ${crds.data.length}개. ` : ""}과거 시점을 봐도 최근에 수집한 목록을 보여 줍니다.`}>
      <input type="search" aria-label="CRD 찾기" placeholder="종류나 API 그룹으로 찾기" value={q} onChange={(e) => setQ(e.target.value)} className="h-9 w-full rounded-md border border-line-strong bg-surface px-3 text-sm text-ink placeholder:text-ink-3 sm:w-80" />
      {crds.isError && !crds.data ? <ErrorState error={crds.error} onRetry={() => void crds.refetch()} /> : null}
      {crds.isPending ? <SkeletonRows rows={4} /> : null}
      {crds.data && groups.length === 0 ? <p className="text-sm text-ink-2">{q ? "맞는 CRD가 없습니다." : "볼 수 있는 CRD가 없습니다."}</p> : null}
      <div className="flex flex-col gap-1.5">
        {groups.map(([group, items]) => (
          // 찾는 중에는 결과가 바로 보이게 펼친다.
          <details key={`${group}-${q !== ""}`} open={q !== ""} className="rounded-md border border-line">
            <summary className="cursor-pointer px-3 py-2 text-sm font-semibold break-all text-ink hover:bg-raised">
              {group} <span className="tnum font-normal text-ink-3">{items.length}개</span>
            </summary>
            <ul className="border-t border-line px-3 py-1">
              {items.map(({ name, kind }) => (
                <li key={name} className="flex flex-wrap items-baseline gap-x-3 py-1 text-sm">
                  {kind ? (
                    <Link to={{ pathname: "/browse", search: `?${new URLSearchParams([...new URLSearchParams(carrySearch(url)), ["type", kindKey(kind)]]).toString()}` }} className="font-bold text-accent hover:underline">
                      {kind.kind}
                    </Link>
                  ) : (
                    <span className="font-semibold break-all text-ink">{name.slice(0, name.indexOf("."))}</span>
                  )}
                  {kind ? <span className="font-mono text-ink-2">{kind.version}</span> : null}
                  {kind && kind.count !== null ? (
                    <span className="tnum text-ink-3">
                      객체 {kind.count}개{kind.truncated ? " 이상" : ""}
                    </span>
                  ) : null}
                </li>
              ))}
            </ul>
          </details>
        ))}
      </div>
    </Section>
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
      <Section title="노드" note="OCI 런타임(runc 등)의 버전은 쿠버네티스 API에 없어 보여 줄 수 없습니다. 노드에서 직접 확인해야 합니다.">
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
                <dt className="text-ink-3">컨테이너 런타임 (CRI)</dt>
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
                    <p className="text-xs text-ink-3">
                      <span className="font-mono">{n.kubelet || "-"}</span> · <span className="font-mono">{n.runtime || "-"}</span> · {[n.os, n.kernel, n.arch].filter(Boolean).join(" · ") || "-"}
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
                    ) : url.at !== null ? (
                      <p className="text-sm text-ink-3">과거 시점에서는 지금 사용률을 보여 주지 않습니다.</p>
                    ) : (
                      <div className="flex justify-around gap-4">
                        <UsageDonut metric="cpu" used={u ? u.cpuMilli / 1000 : undefined} capacity={parseQuantity(res?.summary?.cpu)} />
                        <UsageDonut metric="memory" used={u?.memoryBytes} capacity={parseQuantity(res?.summary?.memory)} />
                      </div>
                    )}
                  </section>
                );
              })}
            </div>
            <p className="text-xs text-ink-3">
              {trend && history.data
                ? `Prometheus(node-exporter)에서 읽었습니다. 점 하나는 ${formatSpan(history.data.stepSeconds)} 간격이고, CPU 는 그 동안의 평균(idle·iowait·steal 제외), 메모리는 전체에서 쓸 수 있는 양을 뺀 가장 큰 값입니다. 추이는 과거 시점을 골라도 지금까지를 보여 줍니다.`
                : "지금 사용량(metrics-server)을 노드의 할당 가능 양과 비교합니다. 85% 이상이면 '높음' 으로 표시합니다."}
            </p>
          </>
        )}
      </Section>
    </div>
  );
}

type InstalledPart = "components" | "charts" | "crds";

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

function Charts({ data }: { data: ClusterInfo }) {
  const now = useRefTime();
  return (
    <Section
      title="Helm 차트"
      note="워크로드의 라벨과 Argo CD 설정으로 찾습니다. Helm의 설치 기록은 Secret에 있어 읽지 않습니다. 그래서 일부 차트와 업그레이드 기록은 나오지 않을 수 있습니다."
    >
      {data.charts.length === 0 ? (
        <EmptyState title="찾은 차트가 없습니다" />
      ) : (
        <Table head={["차트", "차트 버전", "앱 버전", "네임스페이스", "Argo CD 앱", "가장 오래된 워크로드", "마지막 동기화"]}>
          {data.charts.map((c) => (
            <ChartRow key={[c.chart, c.version, c.namespace, c.release, c.app?.uid].join("|")} chart={c} now={now} />
          ))}
        </Table>
      )}
    </Section>
  );
}

/** 클러스터에 무엇이 설치돼 있는지: 구성 요소, Helm 차트, CRD. 한 번에 하나씩 고른다. */
export function ClusterInstalled() {
  const query = useClusterInfo();
  const crds = useQuery(crdsQuery());
  const [part, setPart] = useState<InstalledPart>("components");
  const data = query.data;
  if (!data) return <Loading query={query} />;
  const count = (n: number | undefined) => (n === undefined ? "" : ` ${n}`);
  return (
    <div className="flex h-full min-h-0 flex-col gap-5 overflow-y-auto bg-surface px-4 py-5 sm:px-6">
      <Segmented
        label="설치된 것"
        value={part}
        options={[
          { value: "components", label: `구성 요소${count(data.components.length)}` },
          { value: "charts", label: `Helm 차트${count(data.charts.length)}` },
          { value: "crds", label: `CRD${count(crds.data?.length)}` },
        ]}
        onChange={setPart}
      />
      {part === "components" ? <Components data={data} /> : part === "charts" ? <Charts data={data} /> : <Crds />}
    </div>
  );
}
