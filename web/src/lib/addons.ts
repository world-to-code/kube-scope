import type { CatalogKind, CatalogObject, ClusterChart, ClusterInfo, ClusterInstall } from "../api/types";
import { isProblem } from "./status";

/** 프로그램이 클러스터에 더한 종류(CRD) 하나 */
export interface AddonKind {
  /** CRD 이름: <복수형>.<API 그룹> */
  name: string;
  /** 종류 목록에 아직 없으면 undefined */
  kind: CatalogKind | undefined;
}

/** 클러스터에 설치한 프로그램 하나: Argo CD 앱이나 Helm 릴리스. 설치한 것을 모르는 CRD 는 API 그룹으로 묶는다. */
export interface Addon {
  id: string;
  name: string;
  via: "argo" | "helm" | "unknown";
  /** Helm 릴리스 이름. Argo CD 앱이면 앱 이름 */
  release: string;
  namespace: string;
  /** 대표 차트. 차트를 쓰지 않으면 null */
  chart: ClusterChart | null;
  /** 함께 설치된 하위 차트 */
  subcharts: ClusterChart[];
  app: ClusterInstall["app"];
  workloads: ClusterInstall["workloads"];
  kinds: AddonKind[];
  /** 더한 종류로 만들어진 리소스 수 */
  objects: number;
  /** 표시가 없어 이름으로 이은 종류가 있다 */
  guessed: boolean;
}

/** 여러 API 그룹을 쓰는 제품을 하나로: acme.cert-manager.io → cert-manager.io. 여럿이 함께 쓰는 도메인은 그대로 둔다. */
export function groupFamily(group: string): string {
  if (/(^|\.)(k8s\.io|x-k8s\.io|coreos\.com|github\.io)$/.test(group)) return group;
  const parts = group.split(".");
  // elastic.co, min.io 처럼 두 마디. 셋째 마디부터는 제품 안의 갈래로 본다.
  return parts.slice(-2).join(".");
}

function parseInstall(id: string): Pick<Addon, "via" | "release" | "namespace"> {
  if (id.startsWith("argo:")) return { via: "argo", release: id.slice(5), namespace: "" };
  const [namespace = "", release = ""] = id.replace(/^helm:/, "").split("/");
  return { via: "helm", release, namespace };
}

/** 하위 차트가 아닌 대표 차트: 앱에 적은 차트, 릴리스와 이름이 같은 차트, 하나뿐인 차트 순서. */
function mainChart(charts: readonly ClusterChart[], release: string): ClusterChart | null {
  return charts.find((c) => c.app?.chart === c.chart) ?? charts.find((c) => c.chart === release) ?? (charts.length === 1 ? (charts[0] ?? null) : null);
}

export const hasTrouble = (a: Addon): boolean => a.workloads.some((w) => isProblem(w.status)) || a.app?.health === "Degraded" || a.app?.health === "Missing";

/** 설치된 프로그램과 그것이 더한 종류를 잇는다. 차트도 종류도 없는 앱(직접 만든 서비스)은 뺀다. */
export function buildAddons(info: ClusterInfo, crds: readonly CatalogObject[], kinds: readonly CatalogKind[]): Addon[] {
  const kindOf = new Map(kinds.map((k) => [`${k.resource}.${k.group}`, k]));
  const byId = new Map<string, Addon>();
  const ensure = (id: string): Addon => {
    const found = byId.get(id);
    if (found) return found;
    const parsed = parseInstall(id);
    const next: Addon = { id, name: parsed.release, ...parsed, chart: null, subcharts: [], app: null, workloads: [], kinds: [], objects: 0, guessed: false };
    byId.set(id, next);
    return next;
  };
  for (const i of info.installs) Object.assign(ensure(i.id), { app: i.app, workloads: i.workloads });
  const charts = new Map<string, ClusterChart[]>();
  for (const c of info.charts) {
    const id = c.install || `helm:${c.namespace}/${c.release || c.chart}`;
    charts.set(id, [...(charts.get(id) ?? []), c]);
  }
  for (const [id, list] of charts) {
    const a = ensure(id);
    a.chart = mainChart(list, a.release);
    a.subcharts = list.filter((c) => c !== a.chart);
    a.name = a.chart?.chart ?? a.release;
    a.namespace = a.chart?.namespace || list[0]?.namespace || a.namespace;
  }
  for (const a of byId.values()) a.namespace ||= a.workloads[0]?.namespace ?? "";
  const installed = [...byId.values()];
  for (const crd of crds) {
    const group = crd.name.slice(crd.name.indexOf(".") + 1);
    const family = groupFamily(group);
    let owner = crd.installer ? ensure(crd.installer) : undefined;
    if (!owner) {
      // 표시가 없으면, API 그룹의 이름이 차트나 릴리스와 똑같을 때만 잇는다 (cert-manager.io ↔ cert-manager).
      const stem = family.split(".")[0];
      const same = installed.filter((a) => a.chart !== null && (a.chart.chart === stem || a.release === stem));
      if (same.length === 1) {
        owner = same[0];
        if (owner) owner.guessed = true;
      }
    }
    if (!owner) {
      owner = ensure(`group:${family}`);
      Object.assign(owner, { via: "unknown", name: family, release: "", namespace: "" });
    }
    const kind = kindOf.get(crd.name);
    owner.kinds.push({ name: crd.name, kind });
    owner.objects += kind?.count ?? 0;
  }
  const out = [...byId.values()].filter((a) => a.chart !== null || a.subcharts.length > 0 || a.kinds.length > 0);
  for (const a of out) a.kinds.sort((x, y) => (y.kind?.count ?? -1) - (x.kind?.count ?? -1) || x.name.localeCompare(y.name));
  const rank = (a: Addon) => (hasTrouble(a) ? 0 : a.via !== "unknown" ? 1 : 2);
  return out.sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
}

/** 이름, 차트, 네임스페이스, 더한 종류로 찾는다. */
export function filterAddons(addons: readonly Addon[], q: string): Addon[] {
  const needle = q.trim().toLowerCase();
  if (!needle) return [...addons];
  return addons.filter((a) =>
    [a.name, a.release, a.namespace, ...a.subcharts.map((c) => c.chart), ...a.kinds.flatMap((k) => [k.name, k.kind?.kind ?? ""])].some((v) => v.toLowerCase().includes(needle)),
  );
}

/** 앱에 적은 차트 버전이 실행 중인 것과 다르면 그 버전. 범위(1.*)처럼 비교할 수 없으면 null. 앞의 v 는 무시한다. */
export function wantedVersion(c: ClusterChart): string | null {
  const own = c.app?.chart === c.chart ? c.app : null;
  if (!own || c.version === "" || !/^v?\d+\.\d+\.\d+/.test(own.version)) return null;
  return own.version.replace(/^v/, "").replace(/\+/g, "_") === c.version.replace(/^v/, "") ? null : own.version;
}
