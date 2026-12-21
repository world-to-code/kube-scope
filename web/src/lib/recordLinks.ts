// 화면 사이를 잇는 주소. 이름만 아는 곳(알림의 라벨, 수정안의 대상)에서도 같은 주소를 쓴다.
import type { Incident, ResourceRef } from "../api/types";

/** 종류는 모르는 것(CRD)일 수 있어 글자로 둔다 */
type Target = { kind: string } & Pick<ResourceRef, "namespace" | "name">;

const search = (params: Record<string, string>) => {
  const sp = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v) sp.set(k, v);
  return `?${sp.toString()}`;
};

/** 이름으로 리소스 상세를 연다 (/find 가 지금 있는 리소스를 찾아 자세히 보기로 보낸다). */
export const findLink = (t: Target) => ({ pathname: "/find", search: search({ kind: t.kind, namespace: t.namespace, name: t.name }) });

/** 이 리소스가 든 장애만. 지난 일을 찾아가는 길이므로 7일로 넓혀 연다. */
export const incidentsLink = (t: Pick<Target, "namespace" | "name">) => ({ pathname: "/incidents", search: search({ namespace: t.namespace, q: t.name, span: "7d" }) });

/** 이 대상의 수정안 전부 (끝난 것도) */
export const fixesLink = (t: Pick<Target, "namespace" | "name">) => ({ pathname: "/fixes", search: search({ namespace: t.namespace, view: "all", q: t.name }) });

/** 채널의 그 글로. 글을 모르면 채널로만. */
export const channelLink = (channel: string, message?: number) => ({
  pathname: `/channels/${encodeURIComponent(channel)}`,
  search: message ? `?message=${message}` : "",
});

/** 장애의 이름 찾기. 이미 교체된 Pod 의 이름(워크로드-해시-해시)으로도 그 워크로드의 장애를 찾는다. */
export function incidentMatches(it: Pick<Incident, "root" | "members">, text: string): boolean {
  const q = text.trim().toLowerCase();
  if (!q) return true;
  const root = it.root.name.toLowerCase();
  if (root.includes(q) || `${it.root.namespace}/${root}`.includes(q)) return true;
  if (it.members.some((m) => m.resource.name.toLowerCase().includes(q))) return true;
  return q.startsWith(`${root}-`) && /^(-[a-z0-9]{5,10}){1,2}$|^-\d+$/.test(q.slice(root.length));
}

const TOP = new Set(["Deployment", "StatefulSet", "DaemonSet", "CronJob"]);

/** 장애와 수정안은 워크로드 단위다: Pod·ReplicaSet 이면 맨 위 소유자(직속부터 온다), 없으면 자기 자신. */
export function workloadOf(r: Target, owners: readonly Target[]): Target {
  const top = owners.find((o) => TOP.has(o.kind)) ?? owners.find((o) => o.kind === "Job");
  return top ? { kind: top.kind, namespace: top.namespace, name: top.name } : { kind: r.kind, namespace: r.namespace, name: r.name };
}

const LABEL_KIND = [["deployment", "Deployment"], ["statefulset", "StatefulSet"], ["daemonset", "DaemonSet"], ["job_name", "Job"], ["pod", "Pod"], ["service", "Service"]] as const;

/** 알림의 라벨이 가리키는 리소스. 네임스페이스나 이름이 없으면 null. */
export function alertTarget(labels: Record<string, string> | null): Target | null {
  const namespace = labels?.namespace;
  if (!namespace) return null;
  for (const [label, kind] of LABEL_KIND) {
    const name = labels[label];
    if (name) return { kind, namespace, name };
  }
  return null;
}
