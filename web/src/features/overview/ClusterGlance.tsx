import type { ReactNode } from "react";
import { Link } from "react-router";
import { useQuery } from "@tanstack/react-query";
import { clusterInfoQuery, costHeadQuery, kindCountsQuery, kindResourcesQuery, metaQuery, namespacesQuery, nodeHistoryQuery, nodeUsageQuery, quarantineQuery, siemSummaryQuery } from "../../api/queries";
import type { ClusterComponent, Kind, NodeHistory, NodeUsage, Resource } from "../../api/types";
import { CardSkeleton } from "../../components/LazyCard";
import { SkeletonBlock } from "../../components/States";
import { KindGlyph } from "../../components/KindGlyph";
import { StatusIcon } from "../../components/StatusIcon";
import { STATUS_TEXT } from "../../components/statusClasses";
import { useCluster } from "../../lib/cluster";
import { useNow } from "../../lib/clock";
import { carrySearch, useUrlState } from "../../lib/params";
import { bytesText, coresText, parseQuantity } from "../../lib/resourceTable";
import { STATUS_LABEL } from "../../lib/status";
import { CARD } from "./card";

const HEAD = "flex items-center justify-between gap-3 px-5 pt-4 pb-3";
const TITLE = "text-base font-bold text-ink";
const MORE = "text-sm font-semibold text-link hover:underline";
const WARN_AT = 0.85;

/** 맨 위 줄의 한 칸. 남는 폭을 칸끼리 똑같이 나누고, 자리가 모자라면 글 폭을 지키며 다음 줄로 넘어간다. 값이 없으면(null) 아직 받는 중 */
function Cell({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex min-w-0 flex-col gap-0.5 sm:min-w-max sm:flex-1 sm:px-4">
      <dt className="truncate text-xs text-ink-3">{label}</dt>
      <dd className="truncate text-base font-bold text-ink">{children ?? <SkeletonBlock className="mt-1 h-5 w-20" />}</dd>
    </div>
  );
}

/** 맨 위 한 줄: 이 클러스터가 무엇이고 얼마나 큰가 (버전, 노드, 네임스페이스, Pod, 런타임, 네트워크, 월 비용 추정) */
export function ClusterStrip() {
  const [url] = useUrlState();
  const cluster = useCluster();
  const clusterId = useQuery(metaQuery(url.at)).data?.clusterId;
  const infoQuery = useQuery(clusterInfoQuery(url.at));
  const nodesQuery = useQuery(kindResourcesQuery("Node", null, url.at));
  const nsQuery = useQuery(namespacesQuery(url.at));
  const podsQuery = useQuery(kindCountsQuery([{ kinds: ["Pod"], namespace: null }], url.at));
  const costHead = useQuery({ ...costHeadQuery(null), enabled: url.at === null });
  const info = infoQuery.data;
  const nodes = nodesQuery.data?.items;
  const ns = nsQuery.data?.items;
  const pods = podsQuery.data?.find(([k]) => k === "Pod")?.[1];
  const cost = costHead.data;
  if (infoQuery.isError && nodesQuery.isError && !info && !nodes) return null;
  const control = info?.components.find((c) => c.role === "control" && /apiserver/.test(c.name)) ?? info?.components.find((c) => c.role === "control");
  const version = control?.versions[0] ?? info?.nodes[0]?.kubelet ?? "";
  const network = info?.components.find((c) => c.role === "network");
  const runtime = info?.nodes[0]?.runtime ?? "";
  const notReady = nodes?.filter((n) => n.status !== "healthy").length ?? 0;
  return (
    <section aria-label="클러스터" className={`${CARD} flex flex-wrap items-center gap-y-3 px-5 py-3.5`}>
      <div className="mr-4 flex min-w-0 items-center gap-2.5 max-sm:w-full">
        <KindGlyph kind="Node" size={20} className="text-accent" />
        <span className="text-base font-bold text-ink">{cluster || clusterId || "클러스터"}</span>
      </div>
      <dl className="grid min-w-0 flex-1 grid-cols-2 gap-x-4 gap-y-3 sm:flex sm:flex-wrap sm:items-center sm:gap-x-0 sm:gap-y-2 sm:divide-x sm:divide-line">
        {version || infoQuery.isPending ? <Cell label="Kubernetes">{version || null}</Cell> : null}
        {nodes ? (
          <Cell label="노드">
            {nodes.length}{" "}
            <span className={`text-sm ${notReady > 0 ? "text-st-degraded" : "text-st-healthy"}`}>{notReady > 0 ? `${notReady}개 준비 안 됨` : "모두 준비"}</span>
          </Cell>
        ) : nodesQuery.isPending ? (
          <Cell label="노드">{null}</Cell>
        ) : null}
        {ns || nsQuery.isPending ? <Cell label="네임스페이스">{ns?.length}</Cell> : null}
        {pods || podsQuery.isPending ? <Cell label="Pod">{pods?.total}</Cell> : null}
        {runtime || infoQuery.isPending ? <Cell label="런타임">{runtime ? runtime.replace("://", " ") : null}</Cell> : null}
        {network ? <Cell label="네트워크">{`${network.name}${network.versions[0] ? ` ${network.versions[0].replace(/^v/, "")}` : ""}`}</Cell> : infoQuery.isPending ? <Cell label="네트워크">{null}</Cell> : null}
        {cost?.summary.monthly ? (
          <Cell label="월 비용 추정">
            <Link to={{ pathname: "/cost", search: carrySearch(url) }} className="hover:underline">
              {`${cost.price.currency === "KRW" ? "₩" : cost.price.currency === "USD" ? "$" : ""}${Math.round(cost.summary.monthly).toLocaleString()}`}
            </Link>
          </Cell>
        ) : costHead.isLoading ? (
          <Cell label="월 비용 추정">{null}</Cell>
        ) : null}
      </dl>
    </section>
  );
}

/** 노드 추이를 시각마다 더한 사용률 (0~1). which 1 = CPU(마이크로코어), 2 = 메모리(바이트) */
function trendOf(h: NodeHistory | undefined, which: 1 | 2, total: number): number[] {
  if (!h || total <= 0) return [];
  const sum = new Map<number, number>();
  for (const n of h.items) for (const p of n.points) sum.set(p[0], (sum.get(p[0]) ?? 0) + p[which]);
  const scale = which === 1 ? 1e6 : 1;
  return [...sum.entries()].sort((a, b) => a[0] - b[0]).map(([, v]) => v / scale / total);
}

/** 24시간 사용률 선. 위아래는 0~100% */
function Spark({ values, stroke, label }: { values: readonly number[]; stroke: string; label: string }) {
  if (values.length < 2) return null;
  const w = 200;
  const h = 32;
  const pts = values.map((v, i) => `${((i / (values.length - 1)) * w).toFixed(1)},${(h - Math.min(1, Math.max(0, v)) * h).toFixed(1)}`).join(" ");
  return (
    <span className="flex items-center gap-2">
      <span className="shrink-0 text-xs text-ink-3">24시간</span>
      <svg role="img" aria-label={label} viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="none" className={`h-8 min-w-0 flex-1 ${stroke}`}>
        <polyline points={`0,${h} ${pts} ${w},${h}`} fill="currentColor" fillOpacity={0.12} stroke="none" />
        <polyline points={pts} fill="none" stroke="currentColor" strokeWidth={1.5} vectorEffect="non-scaling-stroke" />
      </svg>
    </span>
  );
}

function Meter({ label, used, total, fmt, tone, trend }: { label: string; used: number; total: number; fmt: (n: number) => string; tone: string; trend?: ReactNode }) {
  const ratio = total > 0 ? used / total : 0;
  return (
    <div className="flex min-w-0 flex-col gap-2">
      <p className="flex items-baseline justify-between gap-2">
        <span className="text-sm font-bold text-ink">{label}</span>
        <span className="tnum text-sm text-ink-2">
          <b className={`text-lg ${ratio >= WARN_AT ? "text-st-degraded" : "text-ink"}`}>{Math.round(ratio * 100)}%</b> 사용
        </span>
      </p>
      <span className="h-2 overflow-hidden rounded-full bg-raised" aria-hidden>
        <span className={`block h-full rounded-full ${ratio >= WARN_AT ? "bg-st-degraded" : tone}`} style={{ width: `${Math.min(100, ratio * 100)}%` }} />
      </span>
      <p className="tnum text-xs text-ink-3">{`사용 ${fmt(used)} · 할당 가능 ${fmt(total)}`}</p>
      {trend}
    </div>
  );
}

function sumUsage(nodes: readonly Resource[], usage: ReadonlyMap<string, NodeUsage>) {
  let cpu = 0;
  let cpuCap = 0;
  let mem = 0;
  let memCap = 0;
  for (const n of nodes) {
    const u = usage.get(n.name);
    const c = parseQuantity(n.summary?.cpu);
    const m = parseQuantity(n.summary?.memory);
    if (!u || c === null || m === null) continue;
    cpu += u.cpuMilli / 1000;
    cpuCap += c;
    mem += u.memoryBytes;
    memCap += m;
  }
  return { cpu, cpuCap, mem, memCap };
}

function useNodes() {
  const [url] = useUrlState();
  const list = useQuery(kindResourcesQuery("Node", null, url.at));
  const used = useQuery({ ...nodeUsageQuery(url.at, true), retry: false });
  const nodes = list.data?.items;
  const usage = used.data;
  const byName = new Map((usage?.items ?? []).map((u) => [u.node, u]));
  return { nodes, byName, has: (usage?.items.length ?? 0) > 0, listing: list.isPending, loading: list.isPending || used.isLoading };
}

/** 자원: 클러스터 전체의 CPU·메모리 사용 (노드 할당 가능 대비). 지금 사용량을 읽을 수 있을 때만 */
export function ResourceUse() {
  const [url] = useUrlState();
  const { nodes, byName, has, loading } = useNodes();
  const canTrend = useQuery(metaQuery(url.at)).data?.nodeHistory === true && url.at === null;
  const history = useQuery({ ...nodeHistoryQuery(24 * 60, canTrend), retry: false }).data;
  if (loading) return <CardSkeleton title="자원" />;
  if (!nodes || !has) return null;
  const s = sumUsage(nodes, byName);
  if (s.cpuCap === 0 && s.memCap === 0) return null;
  return (
    <section aria-label="자원" className={CARD}>
      <div className={HEAD}>
        <h2 className={TITLE}>자원</h2>
        <Link to={{ pathname: "/resources/cluster", search: carrySearch(url, { kinds: ["Node"] }) }} className={MORE}>
          노드별 보기
        </Link>
      </div>
      <div className="grid gap-6 px-5 pb-5 sm:grid-cols-2">
        <Meter label="CPU" used={s.cpu} total={s.cpuCap} fmt={(n) => `${coresText(n)}코어`} tone="bg-accent" trend={<Spark values={trendOf(history, 1, s.cpuCap)} stroke="text-accent" label="CPU 사용률 24시간" />} />
        <Meter label="메모리" used={s.mem} total={s.memCap} fmt={bytesText} tone="bg-st-healthy" trend={<Spark values={trendOf(history, 2, s.memCap)} stroke="text-st-healthy" label="메모리 사용률 24시간" />} />
      </div>
    </section>
  );
}

function Bar({ ratio }: { ratio: number | null }) {
  if (ratio === null) return <span className="text-xs text-ink-3">—</span>;
  return (
    <span className="flex items-center gap-2">
      <span className="h-1.5 w-20 overflow-hidden rounded-full bg-raised" aria-hidden>
        <span className={`block h-full rounded-full ${ratio >= WARN_AT ? "bg-st-error" : "bg-accent"}`} style={{ width: `${Math.min(100, ratio * 100)}%` }} />
      </span>
      <span className={`tnum text-xs ${ratio >= WARN_AT ? "font-bold text-st-error" : "text-ink-2"}`}>{`${Math.round(ratio * 100)}%`}</span>
    </span>
  );
}

/** 노드 표: 상태, CPU·메모리 사용률, kubelet */
export function NodeTable() {
  const [url] = useUrlState();
  const { nodes, byName, listing } = useNodes();
  const info = useQuery(clusterInfoQuery(url.at)).data;
  if (listing) return <CardSkeleton title="노드" />;
  if (!nodes || nodes.length === 0) return null;
  const kubelet = new Map((info?.nodes ?? []).map((n) => [n.node.name, n.kubelet]));
  const shown = [...nodes].sort((a, b) => a.name.localeCompare(b.name)).slice(0, 8);
  return (
    <section aria-label="노드" className={CARD}>
      <div className={HEAD}>
        <h2 className={TITLE}>
          노드 <span className="text-sm font-normal text-ink-3">{nodes.length}</span>
        </h2>
        <Link to={{ pathname: "/resources/cluster", search: carrySearch(url, { kinds: ["Node"] }) }} className={MORE}>
          노드 화면
        </Link>
      </div>
      <div className="overflow-x-auto px-5 pb-4">
        <table className="phone-stack w-full min-w-[520px] max-sm:[&_tbody_tr]:px-0! text-sm">
          <thead className="text-left text-xs text-ink-3">
            <tr className="border-b border-line">
              <th className="py-2 font-semibold">이름</th>
              <th className="py-2 font-semibold">상태</th>
              <th className="py-2 font-semibold">CPU</th>
              <th className="py-2 font-semibold">메모리</th>
              <th className="py-2 font-semibold">kubelet</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-line">
            {shown.map((n) => {
              const u = byName.get(n.name);
              const c = parseQuantity(n.summary?.cpu);
              const m = parseQuantity(n.summary?.memory);
              return (
                <tr key={n.uid}>
                  <td className="stack-main py-2.5">
                    <Link to={{ pathname: `/inspect/${encodeURIComponent(n.uid)}`, search: carrySearch(url) }} className="inline-flex items-center gap-2 font-bold text-ink hover:text-accent hover:underline">
                      <KindGlyph kind="Node" size={14} className="text-ink-3" />
                      {n.name}
                    </Link>
                  </td>
                  <td className={`py-2.5 text-xs font-semibold ${STATUS_TEXT[n.status]}`}>
                    <span className="inline-flex items-center gap-1.5">
                      <StatusIcon status={n.status} size={13} />
                      {n.status === "healthy" ? "준비" : n.reason || STATUS_LABEL[n.status]}
                    </span>
                  </td>
                  <td data-label="CPU" className="py-2.5">
                    <Bar ratio={u && c ? u.cpuMilli / 1000 / c : null} />
                  </td>
                  <td data-label="메모리" className="py-2.5">
                    <Bar ratio={u && m ? u.memoryBytes / m : null} />
                  </td>
                  <td className="tnum py-2.5 text-xs text-ink-2">{kubelet.get(n.name) ?? ""}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
        {nodes.length > shown.length ? <p className="pt-2 text-xs text-ink-3">{`외 ${nodes.length - shown.length}개는 노드 화면에서`}</p> : null}
      </div>
    </section>
  );
}

const WORKLOADS: Kind[] = ["Deployment", "StatefulSet", "DaemonSet", "CronJob", "Job", "Pod"];
const OTHERS: Kind[] = ["Service", "HTTPRoute", "ConfigMap", "PersistentVolumeClaim"];
const SHORT: Partial<Record<Kind, string>> = { PersistentVolumeClaim: "PVC" };

/** 워크로드: 종류마다 수와 문제 수. 아래 줄은 다른 흔한 종류의 수 */
export function Workloads() {
  const [url] = useUrlState();
  const counts = useQuery(kindCountsQuery([{ kinds: [...WORKLOADS, ...OTHERS], namespace: url.namespace }], url.at));
  if (counts.isPending) return <CardSkeleton title="워크로드" />;
  if (!counts.data) return null;
  const of = new Map(counts.data);
  const main = WORKLOADS.filter((k) => (of.get(k)?.total ?? 0) > 0);
  const rest = OTHERS.filter((k) => (of.get(k)?.total ?? 0) > 0);
  if (main.length === 0) return null;
  return (
    <section aria-label="워크로드" className={CARD}>
      <div className={HEAD}>
        <h2 className={TITLE}>워크로드</h2>
        <Link to={{ pathname: "/resources/workloads", search: carrySearch(url) }} className={MORE}>
          전체 종류
        </Link>
      </div>
      <ul className="grid gap-x-8 gap-y-4 px-5 pb-4 sm:grid-cols-2">
        {main.map((k) => {
          const c = of.get(k);
          return (
            <li key={k} className="flex min-w-0 flex-col gap-0.5">
              <Link to={{ pathname: "/resources/workloads", search: carrySearch(url, { kinds: [k] }) }} className="flex items-center gap-2 hover:underline">
                <KindGlyph kind={k} size={15} className="text-ink-2" />
                <span className="text-sm font-bold text-ink">{k}</span>
                <span className="tnum ml-auto text-lg font-bold text-ink">{c?.total ?? 0}</span>
              </Link>
              <span className={`text-xs ${c && c.problems > 0 ? "font-semibold text-st-degraded" : "text-ink-3"}`}>{c && c.problems > 0 ? `문제 ${c.problems}` : "모두 정상"}</span>
            </li>
          );
        })}
      </ul>
      {rest.length > 0 ? (
        <p className="flex flex-wrap gap-x-5 gap-y-1 border-t border-line px-5 py-3 text-sm text-ink-2">
          {rest.map((k) => (
            <span key={k} className="inline-flex items-center gap-1.5">
              <KindGlyph kind={k} size={13} className="text-ink-3" />
              {SHORT[k] ?? k} <b className="tnum text-ink">{of.get(k)?.total ?? 0}</b>
            </span>
          ))}
        </p>
      ) : null}
    </section>
  );
}

const ROLE_DOT: Record<ClusterComponent["role"], string> = { control: "bg-accent", network: "bg-st-healthy", storage: "bg-st-degraded", addon: "bg-ink-3" };

/** 구성 요소: 컨트롤 플레인·네트워크·저장소·애드온과 버전 */
export function Components() {
  const [url] = useUrlState();
  const query = useQuery(clusterInfoQuery(url.at));
  const info = query.data;
  if (query.isPending) return <CardSkeleton title="구성 요소" rows={5} height={28} />;
  // 이름 없는 칸(이미지에서 이름을 못 읽은 것)은 빼고, 긴 빌드 꼬리표는 앞부분만
  const items = (info?.components ?? []).filter((c) => c.name.trim() !== "");
  if (items.length === 0) return null;
  const shown = items.slice(0, 10);
  return (
    <section aria-label="구성 요소" className={CARD}>
      <div className={HEAD}>
        <h2 className={TITLE}>구성 요소</h2>
        <Link to={{ pathname: "/cluster", search: carrySearch(url) }} className={MORE}>
          클러스터 정보
        </Link>
      </div>
      <ul className="flex flex-col gap-2 px-5 pb-4">
        {shown.map((c) => (
          <li key={`${c.role}-${c.name}`} className="flex items-center gap-2.5 text-sm">
            <span aria-hidden className={`h-2 w-2 shrink-0 rounded-full ${ROLE_DOT[c.role]}`} />
            <span className="min-w-0 truncate font-bold text-ink">{c.name}</span>
            <span title={c.versions.join(", ")} className="tnum ml-auto max-w-[45%] shrink-0 truncate font-mono text-xs text-ink-2">
              {c.versions.map((v) => (v.length > 16 ? v.replace(/-.*/, "") : v)).join(", ")}
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}

function Fig({ label, value, detail, tone, to }: { label: string; value: number; detail: string; tone: string; to: string }) {
  return (
    <Link to={to} className="flex min-w-0 flex-col gap-0.5 rounded-lg bg-raised px-3.5 py-2.5 hover:bg-sunken">
      <span className="truncate text-xs text-ink-3">{label}</span>
      <span className={`tnum text-xl font-bold ${value > 0 ? tone : "text-ink"}`}>{value}</span>
      <span className="truncate text-xs text-ink-3">{detail}</span>
    </Link>
  );
}

/** 보안: 열린 경보, 격리된 파드, 24시간 거부, 확인만 한 경보. 보안 관제를 읽을 수 있을 때만 (관리자) */
export function SecurityGlance() {
  const [url] = useUrlState();
  const sum = useQuery({ ...siemSummaryQuery(), enabled: url.at === null }).data;
  const held = (useQuery({ ...quarantineQuery(url.namespace, url.at), enabled: Boolean(sum) }).data?.items ?? []).filter((q) => q.state === "held").length;
  if (!sum) return null;
  const search = carrySearch(url);
  return (
    <section aria-label="보안" className={CARD}>
      <div className={HEAD}>
        <h2 className={TITLE}>보안</h2>
        <Link to={{ pathname: "/siem", search }} className={MORE}>
          보안 관제
        </Link>
      </div>
      <div className="grid grid-cols-2 gap-2.5 px-5 pb-5">
        <Fig label="열린 경보" value={sum.open} detail={sum.high > 0 ? `높음 이상 ${sum.high}` : "높음 없음"} tone="text-st-error" to={`/siem${search}`} />
        <Fig label="격리된 파드" value={held} detail={held > 0 ? "풀기 전까지 통신 막힘" : "없음"} tone="text-st-error" to={`/security${search}`} />
        <Fig label="24시간 거부" value={sum.denied} detail={`보안 이벤트 ${sum.events}건 중`} tone="text-st-degraded" to={`/siem${search}`} />
        <Fig label="확인만 한 경보" value={sum.acked} detail="닫지 않음" tone="text-st-degraded" to={`/siem${search}`} />
      </div>
    </section>
  );
}

const CERT_SOON_MS = 30 * 24 * 60 * 60 * 1000;

/** 저장소와 인증서: PVC(묶임·쓰지 않음)와 인증서(30일 안에 만료, 문제). 둘 다 없으면 그리지 않는다 */
export function StorageCerts() {
  const [url] = useUrlState();
  const pvcs = useQuery(kindResourcesQuery("PersistentVolumeClaim", url.namespace, url.at)).data?.items ?? [];
  const certs = useQuery(kindResourcesQuery("Certificate", url.namespace, url.at)).data?.items ?? [];
  const now = useNow();
  if (pvcs.length === 0 && certs.length === 0) return null;
  const at = url.at === null ? now : Date.parse(url.at);
  const bound = pvcs.filter((p) => p.summary?.phase === "Bound").length;
  const unused = pvcs.filter((p) => p.summary?.pods === 0).length;
  const soon = certs
    .map((c) => ({ c, end: Date.parse(c.summary?.extra?.notAfter ?? "") }))
    .filter((x) => Number.isFinite(x.end) && x.end - at < CERT_SOON_MS)
    .sort((a, b) => a.end - b.end);
  const broken = certs.filter((c) => c.status === "error" || c.status === "degraded");
  const days = (end: number) => Math.max(0, Math.floor((end - at) / 86_400_000));
  return (
    <section aria-label="저장소와 인증서" className={CARD}>
      <div className={HEAD}>
        <h2 className={TITLE}>저장소와 인증서</h2>
      </div>
      <ul className="flex flex-col gap-2.5 px-5 pb-4 text-sm">
        {pvcs.length > 0 ? (
          <li className="flex flex-wrap items-center gap-2">
            <KindGlyph kind="PersistentVolumeClaim" size={14} className="text-ink-3" />
            <Link to={{ pathname: "/resources/storage", search: carrySearch(url, { kinds: ["PersistentVolumeClaim"] }) }} className="font-bold text-ink hover:underline">
              {`PVC ${pvcs.length}`}
            </Link>
            <span className="text-ink-3">{`묶임 ${bound}${unused > 0 ? ` · 쓰지 않음 ${unused}` : ""}`}</span>
          </li>
        ) : null}
        {certs.length > 0 ? (
          <li className="flex flex-col gap-1">
            <span className="flex flex-wrap items-center gap-2">
              <KindGlyph kind="Certificate" size={14} className="text-ink-3" />
              <Link to={{ pathname: "/resources/operators", search: carrySearch(url, { kinds: ["Certificate"] }) }} className="font-bold text-ink hover:underline">
                {`인증서 ${certs.length}`}
              </Link>
              {soon.length > 0 ? <span className="font-semibold text-st-degraded">{`30일 안에 만료 ${soon.length}`}</span> : <span className="text-ink-3">30일 안에 만료 없음</span>}
              {broken.length > 0 ? <span className="font-semibold text-st-error">{`문제 ${broken.length}`}</span> : null}
            </span>
            {soon.slice(0, 3).map(({ c, end }) => (
              <Link key={c.uid} to={{ pathname: `/inspect/${encodeURIComponent(c.uid)}`, search: carrySearch(url) }} className="truncate pl-6 text-xs text-ink-2 hover:underline">
                {`${c.namespace}/${c.name} · ${days(end)}일 남음${c.reason ? ` · ${c.reason}` : ""}`}
              </Link>
            ))}
          </li>
        ) : null}
      </ul>
    </section>
  );
}
