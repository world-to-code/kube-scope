/** 권한 부여 화면에서 고른 것과, 그것을 권한 목록·정책으로 푸는 계산. */
import type { AccessGrant, AccessPermission, AccessScope, AccessStatement } from "../api/types";
import { alertScopeText, ANY, sameScope } from "./access";
import { ownedKinds, scopesFor, type QuickTarget } from "./quickGrant";

export type AreaId = "resource" | "node" | "terminal" | "channel" | "audit" | "siem" | "admin" | "setting";

export const AREAS: ReadonlyArray<{ id: AreaId; label: string; hint: string }> = [
  { id: "resource", label: "리소스", hint: "워크로드, Pod, 네트워크, ConfigMap, Secret" },
  { id: "node", label: "노드", hint: "배치 멈춤, 비우기, 노드 로그" },
  { id: "terminal", label: "kubectl 터미널", hint: "브라우저에서 kubectl 쓰기" },
  { id: "channel", label: "채널", hint: "알림 보기, 챗봇에게 묻기, 조치 승인" },
  { id: "audit", label: "감사 기록", hint: "누가 언제 한 일" },
  { id: "siem", label: "보안 관제", hint: "보안 경보, 이벤트, 탐지 규칙" },
  { id: "admin", label: "사용자·권한 관리", hint: "사용자, 그룹, 권한, 역할" },
  { id: "setting", label: "설정", hint: "비용 단가, 클러스터, GitHub" },
];

/** 이 권한을 다루는 분류. 예전 쿠버네티스 권한은 줄 수 없어 null. */
export function areaOf(p: AccessPermission): AreaId | null {
  if (p.cluster) return null;
  if (p.management) {
    const head = p.id.slice(0, p.id.indexOf("."));
    return head === "channel" || head === "audit" || head === "siem" || head === "setting" ? head : "admin";
  }
  if (p.resources.length === 1 && p.resources[0] === "/nodes") return "node";
  if (p.resources.length === 1 && p.resources[0] === "/namespaces") return "terminal";
  return "resource";
}

/** 분류 안의 묶음. 여기 없는 권한은 "그 밖" 에 모은다. */
const SECTIONS: Record<AreaId, ReadonlyArray<readonly [string, readonly string[]]>> = {
  resource: [
    ["보기", ["resource.view", "resource.events", "resource.history", "resource.yaml.view"]],
    ["Pod", ["pod.logs", "pod.metrics", "pod.exec"]],
    ["변경", ["workload.restart", "workload.scale", "resource.patch", "resource.create", "resource.delete"]],
    ["ConfigMap", ["configmap.keys.view", "configmap.values.view", "configmap.values.edit"]],
    ["Secret", ["secret.view", "secret.values.view"]],
  ],
  node: [["노드", ["node.logs", "node.cordon", "node.drain"]]],
  terminal: [["터미널", ["terminal.kubectl"]]],
  channel: [
    ["사용", ["channel.view", "channel.ask", "channel.act"]],
    ["관리", ["channel.edit", "channel.hook", "channel.manage"]],
  ],
  audit: [["기록", ["audit.view", "audit.questions.view"]]],
  siem: [
    ["경보", ["siem.alert.view", "siem.alert.manage"]],
    ["조사", ["siem.event.view", "siem.rule.manage"]],
  ],
  admin: [
    ["사용자", ["user.view", "user.create", "user.invite", "user.update", "user.disable", "user.delete"]],
    ["그룹", ["group.view", "group.create", "group.update", "group.delete", "group.member.add", "group.member.remove"]],
    ["권한과 역할", ["grant.view", "grant.create", "grant.revoke", "role.view", "role.manage"]],
    ["관리 영역", ["unit.view", "unit.create", "unit.update", "unit.delete"]],
  ],
  setting: [["설정", ["setting.cost", "setting.clusters", "setting.github"]]],
};

export function sectionsOf(area: AreaId, offered: readonly AccessPermission[]): Array<{ title: string; items: AccessPermission[] }> {
  const mine = offered.filter((p) => areaOf(p) === area);
  const known = new Set(SECTIONS[area].flatMap(([, ids]) => ids));
  const out = SECTIONS[area].map(([title, ids]) => ({ title, items: ids.flatMap((id) => mine.filter((p) => p.id === id)) }));
  out.push({ title: "그 밖", items: mine.filter((p) => !known.has(p.id)) });
  return out.filter((s) => s.items.length > 0);
}

/** 이름으로 고른 리소스 하나. */
export interface PickedResource {
  group: string;
  resource: string;
  kind: string;
  namespace: string;
  name: string;
}
export const pickKey = (p: PickedResource) => `${p.group}/${p.resource}/${p.namespace}/${p.name}`;

export interface GrantDraft {
  /** 분류마다 고른 권한. 권한은 분류 하나에만 들어 있다 */
  actions: string[];
  resource: {
    how: "pick" | "space";
    picks: PickedResource[];
    /** 고른 워크로드가 만든 ReplicaSet, Job, Pod 도 */
    owned: boolean;
    namespaces: string[];
    /** "그룹/리소스" 또는 "*" (모든 종류) */
    kinds: string[];
    /** 네임스페이스 단위일 때의 이름 규칙 (web-*). 비면 모든 이름 */
    name: string;
    /** ConfigMap·Secret 의 키. 비면 모든 키 */
    key: string;
  };
  node: { all: boolean; names: string[] };
  terminal: { namespaces: string[] };
  channel: { unit: string; channels: Array<{ id: string; name: string }>; namespaces: string[]; severities: string[]; sources: string[] };
  /** 감사 기록과 사용자·권한 관리의 관리 영역 */
  auditUnit: string;
  adminUnit: string;
  expires: string;
  /** 바꾸는 권한과 함께 줄 때, 바꾸지 않는 권한은 기간 없이 준다 */
  viewsForever: boolean;
  delegable: boolean;
  /** 목록에서 뺀 권한 (entryKey) */
  excluded: string[];
}

export const emptyDraft = (unit: string): GrantDraft => ({
  actions: [],
  resource: { how: "pick", picks: [], owned: true, namespaces: [], kinds: [], name: "", key: "" },
  node: { all: false, names: [] },
  terminal: { namespaces: [] },
  channel: { unit: "", channels: [], namespaces: [], severities: [], sources: [] },
  auditUnit: unit,
  adminUnit: unit,
  expires: "",
  viewsForever: false,
  delegable: false,
  excluded: [],
});

/** 줄 권한 하나. target 은 화면에 보이는 대상이다. */
export interface GrantEntry {
  area: AreaId;
  permission: string;
  scope: AccessScope;
  target: string;
  /** 워크로드에 딸린 것이면 그 워크로드의 target 과, 딸린 것의 종류 */
  owner?: { target: string; kind: string };
}
export const entryKey = (e: Pick<GrantEntry, "permission" | "scope">) => {
  const s = e.scope;
  return [e.permission, s.unit, s.channel, s.namespace, s.group, s.resource, s.name, s.owner, s.key, s.severity, s.source].map((v) => v ?? "").join("|");
};

const BLANK: AccessScope = { namespace: "", group: "", resource: "", name: "" };
const split = (v: string) => ({ group: v.slice(0, v.indexOf("/")), resource: v.slice(v.indexOf("/") + 1) });
const spaceText = (ns: string) => (ns === ANY ? "모든 네임스페이스" : ns);
const orAll = (list: readonly string[]) => (list.length > 0 ? list : [""]);

export interface DraftContext {
  catalog: readonly AccessPermission[];
  units: ReadonlyArray<{ id: string; name: string }>;
  /** 맨 위 관리 영역. 나에게 보이지 않으면 빈 값 */
  top: string;
  kindLabel: (v: string) => string;
}

/** 권한 하나가 고른 대상에서 만드는 범위들. 대상을 고르지 않았거나 쓸 수 없으면 빈 목록. */
function targetsOf(p: AccessPermission, d: GrantDraft, ctx: DraftContext): Array<Pick<GrantEntry, "scope" | "target" | "owner">> {
  const unitName = (id: string) => ctx.units.find((u) => u.id === id)?.name ?? "관리 영역";
  const inUnit = (id: string, suffix = "") => (id ? [{ scope: { ...BLANK, unit: id }, target: `${unitName(id)} 영역${suffix}` }] : []);
  switch (areaOf(p)) {
    case "resource": {
      const r = d.resource;
      const key = r.key.trim() || ANY;
      const keyText = p.keyed ? (key === ANY ? "" : `, 키 ${key}`) : "";
      if (r.how === "space") {
        const targets: QuickTarget[] = r.kinds.map((v) => (v === ANY ? { group: ANY, resource: ANY } : split(v)));
        const name = r.name.trim() || ANY;
        return r.namespaces.flatMap((ns) =>
          targets.flatMap((t) =>
            scopesFor(p, { ...t, name }, ns, key).map((scope) => ({
              scope,
              target: `${spaceText(ns)} › ${scope.resource === ANY ? "모든 종류" : ctx.kindLabel(`${scope.group}/${scope.resource}`)}${name === ANY ? "" : ` ${name}`}${keyText}`,
            })),
          ),
        );
      }
      if (p.id === "resource.create") return []; // 이름을 정해 둔 것에는 만들기를 주지 않는다
      return r.picks.flatMap((v) => {
        const targets: QuickTarget[] = [{ group: v.group, resource: v.resource, name: v.name }];
        const kind = `${v.group}/${v.resource}`;
        if (r.owned && OWNERS.has(kind) && !v.name.includes(ANY)) {
          for (const k of ownedKinds(kind)) targets.push({ ...split(k), owner: `${kind}/${v.name}` });
        }
        const target = `${v.namespace ? `${v.namespace} › ` : ""}${v.kind} ${v.name}`;
        return targets.flatMap((t) => {
          const kind = ctx.kindLabel(`${t.group}/${t.resource}`);
          return scopesFor(p, t, v.namespace, key).map((scope) => (t.owner ? { scope, target: `${target}의 ${kind}`, owner: { target, kind } } : { scope, target: `${target}${keyText}` }));
        });
      });
    }
    case "node":
      return (d.node.all ? [ANY] : d.node.names).map((name) => ({ scope: { ...BLANK, resource: "nodes", name }, target: name === ANY ? "모든 노드" : `노드 ${name}` }));
    case "terminal":
      return d.terminal.namespaces.map((name) => ({ scope: { ...BLANK, resource: "namespaces", name }, target: spaceText(name) }));
    case "channel": {
      const c = d.channel;
      if (c.unit) return inUnit(c.unit, "의 모든 채널");
      if (!p.channel) return [];
      return c.channels.flatMap(({ id, name }) => {
        if (!p.alerts) return [{ scope: { ...BLANK, channel: id }, target: `# ${name}` }];
        return orAll(c.namespaces).flatMap((namespace) =>
          orAll(c.severities).flatMap((severity) =>
            orAll(c.sources).map((source) => ({
              scope: { ...BLANK, channel: id, namespace, ...(severity ? { severity } : {}), ...(source ? { source } : {}) },
              target: `# ${name} › ${alertScopeText({ namespace, severity, source })}`,
            })),
          ),
        );
      });
    }
    case "audit":
      return p.top ? inUnit(ctx.top) : inUnit(d.auditUnit);
    case "admin":
      return inUnit(d.adminUnit);
    case "siem":
    case "setting":
      return inUnit(ctx.top);
    default:
      return [];
  }
}

/** 딸린 것을 따라갈 수 있는 워크로드. */
export const OWNERS: ReadonlySet<string> = new Set(["apps/deployments", "apps/statefulsets", "apps/daemonsets", "batch/cronjobs", "batch/jobs"]);

/** 이 권한을 지금 고른 대상에 쓸 수 있는가. 대상을 아직 고르지 않았으면 null. */
export function usable(p: AccessPermission, d: GrantDraft, ctx: DraftContext): boolean | null {
  if (!hasTarget(areaOf(p), d, ctx)) return null;
  return targetsOf(p, d, ctx).length > 0;
}

export function hasTarget(area: AreaId | null, d: GrantDraft, ctx: DraftContext): boolean {
  switch (area) {
    case "resource":
      return d.resource.how === "pick" ? d.resource.picks.length > 0 : d.resource.namespaces.length > 0 && d.resource.kinds.length > 0;
    case "node":
      return d.node.all || d.node.names.length > 0;
    case "terminal":
      return d.terminal.namespaces.length > 0;
    case "channel":
      return d.channel.unit !== "" || d.channel.channels.length > 0;
    case "audit":
      return d.auditUnit !== "";
    case "admin":
      return d.adminUnit !== "";
    case "siem":
    case "setting":
      return ctx.top !== "";
    default:
      return false;
  }
}

/** 고른 대상에 이 권한을 이미 받았는가. grants 는 그 대상에 딱 맞게 받은 것, total 은 대상의 수. */
export function heldOn(p: AccessPermission, d: GrantDraft, ctx: DraftContext, existing: readonly AccessGrant[]): { grants: AccessGrant[]; total: number } {
  const targets = targetsOf(p, d, ctx);
  const mine = existing.filter((g) => g.permission === p.id);
  return { grants: targets.flatMap((t) => mine.find((g) => sameScope(g.scope, t.scope)) ?? []), total: targets.length };
}

/** 고른 권한들에 이미 들어 있는 권한 → 그것을 포함하는 권한의 이름. */
export function includedIn(actions: readonly string[], catalog: readonly AccessPermission[]): Map<string, string> {
  const out = new Map<string, string>();
  const walk = (id: string, by: string) => {
    for (const v of catalog.find((p) => p.id === id)?.implies ?? []) {
      if (out.has(v)) continue;
      out.set(v, by);
      walk(v, by);
    }
  };
  for (const id of actions) walk(id, catalog.find((p) => p.id === id)?.label ?? id);
  return out;
}

export interface DraftResult {
  entries: GrantEntry[];
  /** 이미 받은 권한이라 뺀 수 */
  held: number;
  /** 고른 권한 가운데 기간이 꼭 있어야 하는 것이 있다 */
  change: boolean;
}

/** 고른 것을 권한 목록으로 푼다. 이미 받은 것과 목록에서 뺀 것은 넣지 않는다. */
export function draftEntries(d: GrantDraft, ctx: DraftContext, existing: readonly AccessGrant[] = []): DraftResult {
  const entries = new Map<string, GrantEntry>();
  const excluded = new Set(d.excluded);
  let held = 0;
  for (const id of d.actions) {
    const p = ctx.catalog.find((v) => v.id === id);
    const area = p && areaOf(p);
    if (!p || !area) continue;
    for (const t of targetsOf(p, d, ctx)) {
      const e: GrantEntry = { area, permission: id, ...t };
      const key = entryKey(e);
      if (excluded.has(key) || entries.has(key)) continue;
      if (existing.some((g) => g.permission === id && sameScope(g.scope, t.scope))) held++;
      else entries.set(key, e);
    }
  }
  const list = [...entries.values()];
  return { entries: list, held, change: list.some((e) => ctx.catalog.find((p) => p.id === e.permission)?.change) };
}

/** 권한 목록을 정책으로. 같은 권한들을 같은 기간으로 받는 범위끼리 한 묶음이 된다. */
export function draftStatements(entries: readonly GrantEntry[], d: GrantDraft, catalog: readonly AccessPermission[]): AccessStatement[] {
  const changes = (id: string) => catalog.find((p) => p.id === id)?.change ?? false;
  const forever = d.viewsForever && entries.some((e) => changes(e.permission));
  const byScope = new Map<string, { scope: AccessScope; expires: string; actions: string[] }>();
  for (const e of entries) {
    const expires = changes(e.permission) || !forever ? d.expires : "";
    const key = `${expires}|${entryKey({ permission: "", scope: e.scope })}`;
    const row = byScope.get(key) ?? { scope: e.scope, expires, actions: [] };
    row.actions.push(e.permission);
    byScope.set(key, row);
  }
  const groups = new Map<string, AccessStatement>();
  for (const { scope, expires, actions } of byScope.values()) {
    const list = [...new Set(actions)].sort();
    const key = `${expires}|${list.join(",")}`;
    const g = groups.get(key) ?? { actions: list, resources: [], delegable: d.delegable, ...(expires ? { expires } : {}) };
    g.resources.push(scope);
    groups.set(key, g);
  }
  return [...groups.values()];
}
