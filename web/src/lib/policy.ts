import type { AccessPermission, AccessScope, AccessStatement } from "../api/types";
import { ANY, fitsResource } from "./access";

/** 만든 것을 따라갈 수 있는 워크로드. 서버가 자세히 수집하는 종류여야 한다. */
export const WORKLOADS = [
  { value: "apps/deployments", label: "Deployment" },
  { value: "apps/statefulsets", label: "StatefulSet" },
  { value: "apps/daemonsets", label: "DaemonSet" },
  { value: "batch/cronjobs", label: "CronJob" },
  { value: "batch/jobs", label: "Job" },
  { value: "apps/replicasets", label: "ReplicaSet" },
  { value: "postgresql.cnpg.io/clusters", label: "Cluster (CloudNativePG)" },
  { value: "argoproj.io/workflows", label: "Workflow (Argo)" },
] as const;

/** 역할 항목의 네임스페이스 자리. 할당할 때 고른 네임스페이스로 바뀐다 (서버 access.AssignNamespace 와 같다). */
export const ASSIGN_NS = "{namespace}";

/** 아직 고르지 않은 네임스페이스. 빈 값은 "클러스터 범위" 라서 쓸 수 없다. 서버는 공백을 받지 않으므로 새어 나가도 거부된다. */
export const UNSET = " ";

export type PolicyFormat = "yaml" | "json";
export type Parsed = { statements: AccessStatement[] } | { error: string };

/** 문서에 쓰는 모양. 쓰지 않는 칸은 뺀다. */
export function toDocument(statements: readonly AccessStatement[]) {
  return statements.map((s) => ({
    actions: s.actions,
    resources: s.resources.map((r) =>
      r.unit
        ? { unit: r.unit }
        : r.channel
        ? { channel: r.channel, ...(r.namespace ? { namespace: r.namespace } : {}), ...(r.severity ? { severity: r.severity } : {}), ...(r.source ? { source: r.source } : {}) }
        : {
            ...(r.namespace === UNSET ? {} : { namespace: r.namespace }),
            ...(r.group ? { group: r.group } : {}),
            resource: r.resource,
            ...(r.owner ? { owner: r.owner } : { name: r.name }),
            ...(r.key ? { key: r.key } : {}),
          },
    ),
    ...(s.delegable ? { delegable: true } : {}),
    ...(s.expires ? { expires: s.expires } : {}),
  }));
}

export async function formatPolicy(statements: readonly AccessStatement[], format: PolicyFormat): Promise<string> {
  const doc = { statements: toDocument(statements) };
  if (format === "json") return `${JSON.stringify(doc, null, 2)}\n`;
  const { stringify } = await import("yaml");
  return stringify(doc, { aliasDuplicateObjects: false });
}

/** 글을 정책으로 읽는다. 모르는 칸이나 빠진 칸은 짐작하지 않고 어디가 틀렸는지 알린다. */
export async function parsePolicy(text: string, format: PolicyFormat): Promise<Parsed> {
  let raw: unknown;
  try {
    raw = format === "json" ? JSON.parse(text) : (await import("yaml")).parse(text);
  } catch (e) {
    const hint = format === "yaml" && /:\s*\*/.test(text) ? ' YAML 에서 *로 시작하는 값은 "*" 처럼 따옴표로 묶어야 합니다.' : "";
    return { error: `${format.toUpperCase()} 문법이 올바르지 않습니다.${hint} (${e instanceof Error ? (e.message.split("\n")[0] ?? "") : "알 수 없는 오류"})` };
  }
  try {
    return { statements: readDocument(raw) };
  } catch (e) {
    return { error: e instanceof Error ? e.message : "읽을 수 없습니다." };
  }
}

type Fields = Record<string, unknown>;

function object(v: unknown, where: string, allowed: readonly string[]): Fields {
  if (typeof v !== "object" || v === null || Array.isArray(v)) throw new Error(`${where}: 이름과 값의 묶음이어야 합니다.`);
  const unknown = Object.keys(v).find((k) => !allowed.includes(k));
  if (unknown !== undefined) throw new Error(`${where}: 모르는 항목 ${unknown} (쓸 수 있는 항목: ${allowed.join(", ")})`);
  return v as Fields;
}

function list(v: unknown, where: string): unknown[] {
  if (!Array.isArray(v) || v.length === 0) throw new Error(`${where}: 하나 이상의 목록이어야 합니다.`);
  return v;
}

function text(o: Fields, key: string, where: string, required: boolean): string {
  const v = o[key];
  if (v === undefined && !required) return "";
  if (typeof v !== "string") throw new Error(`${where}.${key}: ${v === undefined ? "빠졌습니다." : "문자열이어야 합니다."}`);
  return v;
}

function readDocument(raw: unknown): AccessStatement[] {
  return list(object(raw, "문서", ["statements"]).statements, "statements").map((v, i) => {
    const at = `statements[${i}]`;
    const s = object(v, at, ["actions", "resources", "delegable", "expires"]);
    const actions = list(s.actions, `${at}.actions`).map((a) => {
      if (typeof a !== "string") throw new Error(`${at}.actions: 문자열만 쓸 수 있습니다.`);
      return a;
    });
    if (s.delegable !== undefined && typeof s.delegable !== "boolean") throw new Error(`${at}.delegable: true 나 false 여야 합니다.`);
    const expires = text(s, "expires", at, false);
    if (expires && Number.isNaN(Date.parse(expires))) throw new Error(`${at}.expires: 2026-12-31T09:00:00Z 같은 시각이어야 합니다.`);
    return {
      actions,
      resources: list(s.resources, `${at}.resources`).map((r, j) => readResource(r, `${at}.resources[${j}]`)),
      delegable: s.delegable === true,
      ...(expires ? { expires: new Date(expires).toISOString() } : {}),
    };
  });
}

function readResource(v: unknown, at: string): AccessScope {
  const r = object(v, at, ["unit", "namespace", "group", "resource", "name", "owner", "key", "channel", "severity", "source"]);
  if (r.unit !== undefined) {
    if (Object.keys(r).length > 1) throw new Error(`${at}: unit 은 다른 항목과 함께 쓸 수 없습니다.`);
    return { unit: text(r, "unit", at, true), namespace: "", group: "", resource: "", name: "" };
  }
  if (r.channel !== undefined) {
    const other = Object.keys(r).find((k) => !["channel", "namespace", "severity", "source"].includes(k));
    if (other) throw new Error(`${at}: channel 은 namespace, severity, source 와만 함께 씁니다 (${other}).`);
    const severity = text(r, "severity", at, false);
    const source = text(r, "source", at, false);
    return { channel: text(r, "channel", at, true), namespace: text(r, "namespace", at, false), group: "", resource: "", name: "", ...(severity ? { severity } : {}), ...(source ? { source } : {}) };
  }
  if (r.severity !== undefined || r.source !== undefined) throw new Error(`${at}: severity 와 source 는 channel 과 함께 씁니다.`);
  if ((r.name === undefined) === (r.owner === undefined)) throw new Error(`${at}: name 과 owner 가운데 하나만 써야 합니다.`);
  const owner = text(r, "owner", at, false);
  const key = text(r, "key", at, false);
  return {
    namespace: text(r, "namespace", at, true),
    group: text(r, "group", at, false),
    resource: text(r, "resource", at, true),
    name: text(r, "name", at, false),
    ...(owner ? { owner } : {}),
    ...(key ? { key } : {}),
  };
}

/** 쿠버네티스 권한을 줄 수 없는 네임스페이스. 서버와 정책의 목록과 같다 (서버의 시험이 확인한다). */
export const PROTECTED = ["kube-system", "kube-public", "kube-node-lease", "kubescope", "kubescope-users", "kubescope-breakglass", "kubescope-terminal"];

/** 바꾸는 권한을 한 번에 줄 수 있는 가장 긴 시간. 서버(access.MaxChange)와 같다. */
export const MAX_CHANGE_MS = 30 * 24 * 3600_000;

/** 쿠버네티스 권한의 범위. 네임스페이스만 고른다. */
export const clusterScope = (namespace: string): AccessScope => ({ namespace, group: ANY, resource: ANY, name: ANY });

/** 화면에서 새로 더하는 빈 대상과 묶음 */
export const target = (): AccessScope => ({ namespace: UNSET, group: "", resource: "", name: "" });
export const inUnit = (): AccessScope => ({ ...target(), namespace: "", unit: "" });
export const emptyCluster = (): AccessStatement => ({ actions: [], resources: [clusterScope(UNSET)], delegable: false, cluster: true });

export function isCluster(s: AccessStatement, catalog: readonly AccessPermission[]): boolean {
  return s.cluster === true || s.actions.some((a) => catalog.find((p) => p.id === a)?.cluster);
}

/** 화면에서 더 채워야 할 것. 없으면 null. 줄 수 있는지는 서버가 판정한다. */
export function missing(s: AccessStatement, catalog: readonly AccessPermission[]): string | null {
  if (s.actions.length === 0) return "허용할 동작을 고르세요.";
  if (s.resources.length === 0) return "대상을 추가하세요.";
  const perms = s.actions.map((a) => catalog.find((p) => p.id === a));
  if (perms.some((p) => p?.change)) {
    const until = s.expires ? Date.parse(s.expires) : NaN;
    if (Number.isNaN(until)) return "바꾸는 권한은 기간을 정해야 합니다.";
    if (until <= Date.now()) return "기간이 이미 지났습니다.";
    if (until > Date.now() + MAX_CHANGE_MS) return "바꾸는 권한은 한 번에 30일까지만 줄 수 있습니다.";
  }
  if (isCluster(s, catalog)) {
    if (perms.some((p) => !p?.cluster)) return "쿠버네티스 권한은 다른 권한과 다른 묶음에 넣으세요.";
    for (const r of s.resources) {
      const { namespace } = r;
      if (!namespace || namespace === UNSET) return "네임스페이스를 고르세요.";
      if (PROTECTED.includes(namespace)) return `${namespace}에는 쿠버네티스 권한을 줄 수 없습니다.`;
      if (r.group !== ANY || r.resource !== ANY || r.name !== ANY || r.owner || r.key || r.unit !== undefined) {
        return '쿠버네티스 권한의 대상은 네임스페이스 전체입니다. group, resource, name 을 "*" 로 적으세요.';
      }
    }
    return null;
  }
  for (const r of s.resources) {
    if (r.unit !== undefined) {
      if (!r.unit) return "관리 영역을 고르세요.";
      continue;
    }
    if (r.channel) continue;
    if (!r.resource) return "리소스 종류를 고르세요.";
    if (r.namespace === UNSET) return "네임스페이스를 고르세요.";
    if (!r.name && !r.owner) return "이름이나 워크로드를 고르세요.";
    if (r.owner?.endsWith("/")) return "워크로드를 고르세요.";
    if (r.owner && !r.namespace) return "워크로드가 있는 네임스페이스를 고르세요.";
    const wrong = perms.find((p) => p && !fitsResource(p, `${r.group}/${r.resource}`));
    if (wrong) return `${wrong.label}은(는) 이 종류에 쓸 수 없습니다.`;
    if (perms.some((p) => p?.keyed) && !r.key) return "ConfigMap 키를 적으세요. 모든 키는 * 입니다.";
  }
  return null;
}

/** 컨트롤러가 만든 Pod 하나의 이름으로 보이는가. 다시 만들어지면 이름이 바뀐다. */
export function looksGenerated(scope: AccessScope): boolean {
  return scope.group === "" && scope.resource === "pods" && !scope.name.includes(ANY) && /-[bcdfghjklmnpqrstvwxz2456789]{5}$/.test(scope.name);
}

export interface PolicyExample {
  title: string;
  hint: string;
  statements: AccessStatement[];
}

const scope = (patch: Partial<AccessScope>): AccessScope => ({ namespace: "my-namespace", group: "", resource: "pods", name: ANY, ...patch });
const one = (actions: string[], ...resources: AccessScope[]): AccessStatement => ({ actions, resources, delegable: false });

/** 8시간 뒤. 화면의 만료 칸에 맞춰 분까지만 쓴다. */
const soon = () => new Date(Math.floor((Date.now() + 8 * 3600_000) / 60_000) * 60_000).toISOString();

/** 예시. my-namespace 와 my-app 은 바꿔 써야 한다. */
export function policyExamples(unit: string): PolicyExample[] {
  return [
    {
      title: "앱 하나와 그 Pod",
      hint: "재시작하거나 새 버전을 배포해도 이어집니다.",
      statements: [
        one(
          ["resource.history", "resource.events"],
          scope({ group: "apps", resource: "deployments", name: "my-app" }),
          scope({ name: "", owner: "apps/deployments/my-app" }),
        ),
      ],
    },
    {
      title: "네임스페이스 하나 전체",
      hint: "나중에 생기는 리소스도 들어갑니다. ConfigMap 키 이름은 빠집니다.",
      statements: [one(["resource.history", "resource.events"], scope({ group: ANY, resource: ANY }))],
    },
    {
      title: "이름이 같은 말로 시작하는 것",
      hint: "my-app- 로 시작하는 다른 앱의 리소스도 들어갑니다.",
      statements: [one(["resource.view"], scope({ resource: "services", name: "my-app-*" }))],
    },
    {
      title: "ConfigMap 의 키 하나",
      hint: "그 키의 이름만 보이고 다른 키는 숨깁니다.",
      statements: [one(["configmap.keys.view"], scope({ resource: "configmaps", name: "my-config", key: "app.yaml" }))],
    },
    {
      title: "로그와 YAML 을 실제로 읽기",
      hint: "읽는 데 필요한 쿠버네티스 권한(RBAC)은 관리기가 저절로 연결합니다.",
      statements: [one(["pod.logs", "resource.yaml.view"], scope({}))],
    },
    {
      title: "재시작과 크기 조정 (8시간)",
      hint: "쿠버네티스 권한(RBAC)도 같은 시각에 함께 거둡니다.",
      statements: [{ ...one(["workload.restart", "workload.scale"], scope({ group: "apps", resource: "deployments" })), expires: soon() }],
    },
    {
      title: "사용자와 그룹 관리자",
      hint: "고른 영역과 그 아래에서 사람을 만들고 그룹에 넣습니다.",
      statements: [one(["user.create", "group.create", "group.member.add", "group.member.remove"], { unit, namespace: "", group: "", resource: "", name: "" })],
    },
  ];
}
