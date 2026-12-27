import type {
  Channel,
  AccessDirectory,
  AccessGrant,
  AccessMe,
  AccessPermission,
  AccessScope,
  AccessUnit,
} from "../api/types";

export const ANY = "*";

export type Kind = "user" | "group";
export const KIND_TEXT: Record<Kind, string> = {
  user: "사용자",
  group: "그룹",
};

/** 칸 몇 개를 뺀 사본. */
export function without<T extends object, K extends keyof T>(
  v: T,
  ...keys: K[]
): Omit<T, K> {
  return Object.fromEntries(
    Object.entries(v).filter(([k]) => !(keys as PropertyKey[]).includes(k)),
  ) as Omit<T, K>;
}

/** have 가 want 를 포함하는가 (이어지는 포함까지). */
export function impliesPermission(
  catalog: readonly AccessPermission[],
  have: string,
  want: string,
): boolean {
  return (
    have === want ||
    (catalog.find((p) => p.id === have)?.implies ?? []).some((next) =>
      impliesPermission(catalog, next, want),
    )
  );
}

/** 나눠 줄 수 있는 권한만. 범위까지 맞는지는 서버가 판정한다. */
export function givable(me: AccessMe): AccessPermission[] {
  return me.catalog.filter(
    (p) =>
      p.ready &&
      !p.requestOnly &&
      (me.root ||
        me.grants.some(
          (g) =>
            g.delegable && impliesPermission(me.catalog, g.permission, p.id),
        )),
  );
}

/** 이 권한을 이 종류("그룹/리소스", 또는 모든 종류 "*")에 쓸 수 있는가. */
export function fitsResource(p: AccessPermission, resource: string): boolean {
  return p.resources.length === 0 || p.resources.includes(resource);
}

/** 알림 출처의 이름. 채널의 글과 같은 말을 쓴다. */
export const ALERT_SOURCES: Record<string, string> = {
  alertmanager: "Alertmanager",
  chatops: "챗봇",
  siem: "보안 관제",
};

/** 채널에서 볼 수 있는 알림의 범위. 좁히지 않았으면 "모든 알림". */
export function alertScopeText(a: { namespace?: string; severity?: string; source?: string }): string {
  const parts = [a.namespace, a.severity, a.source ? (ALERT_SOURCES[a.source] ?? a.source) : ""].filter(Boolean);
  return parts.length === 0 ? "모든 알림" : `${parts.join(", ")} 알림`;
}

/** 범위를 사람이 읽는 말로. channelName 은 채널 하나에 준 권한일 때 그 이름이다. */
export function scopeText(
  scope: AccessScope,
  units: readonly AccessUnit[],
  channelName?: string,
): string {
  if (scope.channel)
    return `${channelName || "채널"} › ${alertScopeText(scope)}`;
  if (scope.unit)
    return `${units.find((u) => u.id === scope.unit)?.name ?? "관리 영역"} 영역과 그 아래`;
  const where =
    scope.namespace === ANY
      ? "모든 네임스페이스"
      : scope.namespace === ""
        ? "클러스터 범위"
        : scope.namespace;
  const group =
    scope.group === ANY
      ? " (모든 API 그룹)"
      : scope.group
        ? `.${scope.group}`
        : "";
  const what =
    scope.resource === ANY
      ? scope.group === ANY
        ? "모든 종류"
        : `${scope.group || "기본"} API 그룹의 모든 종류`
      : `${scope.resource}${group}`;
  const [, kind = "", owner = ""] = (scope.owner ?? "").split("/");
  const parts = [
    where,
    what,
    scope.owner
      ? `${kind}/${owner}에서 만든 것`
      : scope.name === ANY
        ? "모든 이름"
        : scope.name,
  ];
  if (scope.key) parts.push(scope.key === ANY ? "모든 키" : `키 ${scope.key}`);
  return parts.join(" › ");
}

/** 권한의 범위. 쿠버네티스 권한은 네임스페이스 하나 전체라서 짧게 쓴다. */
export function grantScopeText(
  permission: string,
  scope: AccessScope,
  catalog: readonly AccessPermission[],
  units: readonly AccessUnit[],
  channelName?: string,
): string {
  if (!catalog.find((p) => p.id === permission)?.cluster)
    return scopeText(scope, units, channelName);
  if (scope.namespace === ANY)
    return "모든 네임스페이스 (시스템 제외, 새로 생기는 것 포함)";
  return scope.namespace.includes(ANY)
    ? `${scope.namespace} 에 맞는 네임스페이스 (시스템 제외, 새로 생기는 것 포함)`
    : `${scope.namespace} 네임스페이스 전체`;
}

export interface UnitRow {
  unit: AccessUnit;
  depth: number;
}

/** 관리 영역을 위에서 아래로, 깊이와 함께. 위가 보이지 않는 영역은 맨 위에 둔다. */
export function unitRows(units: readonly AccessUnit[]): UnitRow[] {
  const ids = new Set(units.map((u) => u.id));
  const out: UnitRow[] = [];
  const walk = (parent: string, depth: number) => {
    for (const unit of units) {
      if ((ids.has(unit.parent) ? unit.parent : "") !== parent) continue;
      out.push({ unit, depth });
      walk(unit.id, depth + 1);
    }
  };
  walk("", 0);
  return out;
}

/** 이 권한을 거두면 함께 사라지는, 나에게 보이는 권한의 수. 나에게 보이지 않는 것은 세지 못한다. */
export function dependents(grants: readonly AccessGrant[], id: string): number {
  const children = grants.filter((g) => g.parent === id && g.id);
  return children.reduce((n, g) => n + 1 + dependents(grants, g.id ?? ""), 0);
}

/** 이 사용자나 그룹의 권한. */
export function grantsOf(
  d: AccessDirectory,
  kind: "user" | "group",
  id: string,
): AccessGrant[] {
  return d.grants.filter((g) => g[kind] === id);
}

const ACTIONS: Record<string, string> = {
  "configmap.value.view": "ConfigMap 값 보기",
  "configmap.value.edit": "ConfigMap 값 수정",
  "node.cordon": "노드 배치 멈춤",
  "node.uncordon": "노드 다시 배치",
  "node.drain": "노드 비우기",
  "node.logs.view": "노드 로그 보기",
  "node.shell": "긴급 노드 셸",
  "node.shell.command": "긴급 노드 셸 명령",
  "pod.evict": "Pod 쫓아내기 (노드 비우기)",
  "pod.logs.view": "로그 보기",
  "pod.exec.command": "터미널 명령",
  "pod.exec.flagged": "터미널 이상 판단",
  "login.failed": "로그인 실패",
  "siem.alert.ack": "보안 경보 확인",
  "siem.alert.closed": "보안 경보 닫음",
  "siem.alert.open": "보안 경보 다시 엶",
  "siem.rule.update": "보안 관제 규칙 바꿈",
  "siem.rule.create": "보안 관제 규칙 만듦",
  "siem.rule.delete": "보안 관제 규칙 지움",
  "cost.price.update": "비용 단가 바꿈",
  "terminal.session": "kubectl 터미널",
  "terminal.command": "kubectl 터미널 명령",
  "terminal.api": "kubectl 터미널 요청",
  "resource.yaml.view": "YAML 보기",
  "root.bootstrap": "첫 최고 관리자 만들기",
  "group.member.move": "그룹 옮기기",
  login: "로그인",
  logout: "로그아웃",
  "user.invite": "초대 링크 만들기",
  "user.password.setup": "초대로 비밀번호 만들기",
  "user.password.change": "비밀번호 바꾸기",
  "root.link": "최고 관리자 링크 만들기",
  "user.link": "로그인 계정 연결",
  "user.unlink": "로그인 계정 연결 끊기",
  "user.enable": "사용자 다시 사용",
  "user.disable": "사용자 사용 중지",
  "grant.request.create": "권한 요청",
  "grant.request.approve": "권한 요청 승인",
  "grant.request.reject": "권한 요청 거절",
  "grant.request.cancel": "권한 요청 거둠",
  "channel.ask": "챗봇에게 질문",
  "chatbot.answer": "챗봇의 답",
  "channel.act": "챗봇 글의 버튼 누름",
  "fix.act": "수정안 버튼 누름",
  "fix.invite": "수정안 논의에 초대",
  "fix.uninvite": "수정안 논의 초대 거둠",
  "channel.create": "채널 만듦",
  "channel.update": "채널 고침",
  "channel.delete": "채널 지움",
  "channel.hook.create": "채널 연결 토큰 만듦",
  "channel.hook.revoke": "채널 연결 토큰 거둠",
  "token.create": "API 토큰 만듦",
  "token.revoke": "API 토큰 거둠",
  "mcp.tool": "MCP 도구 호출",
  "chat.link": "대화 도구 계정 연결",
  "chat.unlink": "대화 도구 계정 연결 끊기",
  "chat.delegate": "대화 도구 질문에 권한 위임",
  "user.logout": "로그아웃",
  "role.create": "역할 만듦",
  "role.update": "역할 고침",
  "role.delete": "역할 지움",
  "role.assign": "역할 할당",
  "role.unassign": "역할 할당 거둠",
};

export function actionText(
  action: string,
  catalog: readonly AccessPermission[],
): string {
  return (
    ACTIONS[action] ?? catalog.find((p) => p.id === action)?.label ?? action
  );
}

/** 이 시간 안에 요청이 있었으면 '접속 중' 으로 본다. 화면은 몇 초마다 다시 받으므로 열어 둔 사람은 계속 갱신된다. */
export const ONLINE_MS = 5 * 60_000;

export type Presence = "online" | "idle" | "offline";

/** 사용자의 접속 상태. 세션이 있으나 한동안 요청이 없으면 idle (로그인은 유지됨). */
export function presence(
  u: { sessions?: number; seenAt?: string },
  now: number,
): Presence {
  if (!u.sessions || !u.seenAt) return "offline";
  return now - Date.parse(u.seenAt) < ONLINE_MS ? "online" : "idle";
}

/** 두 대상이 똑같은가. 이미 받은 권한을 찾는 데 쓴다 (더 넓은 대상이 덮는 것까지는 보지 않는다). */
export function sameScope(a: AccessScope, b: AccessScope): boolean {
  return (
    (a.unit ?? "") === (b.unit ?? "") &&
    (a.channel ?? "") === (b.channel ?? "") &&
    (a.severity ?? "") === (b.severity ?? "") &&
    (a.source ?? "") === (b.source ?? "") &&
    a.namespace === b.namespace &&
    a.group === b.group &&
    a.resource === b.resource &&
    a.name === b.name &&
    (a.owner ?? "") === (b.owner ?? "") &&
    (a.key ?? "") === (b.key ?? "")
  );
}

/** 묶음의 대상이 하나일 때, 그 대상에 이미 있는 권한 (동작 → 권한). 대상이 여럿이면 비운다. */
export function heldAt(
  existing: readonly AccessGrant[],
  scopes: readonly AccessScope[],
): Map<string, AccessGrant> {
  const out = new Map<string, AccessGrant>();
  const only = scopes.length === 1 ? scopes[0] : undefined;
  if (!only) return out;
  for (const g of existing)
    if (g.id && sameScope(g.scope, only)) out.set(g.permission, g);
  return out;
}

/** 범위 하나에서 할 수 있는 일. where 는 네임스페이스 이름, "모든 네임스페이스", "클러스터 범위", "<영역> 영역" */
export interface Ability {
  where: string;
  view: boolean;
  change: boolean;
}

/**
 * 사람이나 그룹이 받은 권한(직접, 역할, 사람이면 속한 그룹의 것까지)을 네임스페이스마다 "보기 · 바꾸기" 로 줄인다.
 * 관리 권한(사람·권한을 다루는 것)은 넣지 않는다. 내가 볼 수 있는 권한만 셈하므로 실제보다 적을 수 있다.
 */
export function abilitiesOf(d: AccessDirectory, kind: "user" | "group", id: string, catalog: readonly AccessPermission[]): { items: Ability[]; roles: number; direct: number; groups: number } {
  const groups = kind === "user" ? d.members.filter((m) => m.user === id).map((m) => m.group) : [];
  const all = [...grantsOf(d, kind, id), ...groups.flatMap((g) => grantsOf(d, "group", g))];
  const perm = new Map(catalog.map((p) => [p.id, p]));
  const by = new Map<string, Ability>();
  for (const g of all) {
    const p = perm.get(g.permission);
    if (!p || p.management) continue;
    const where = g.scope.unit ? `${d.units.find((u) => u.id === g.scope.unit)?.name ?? "관리"} 영역` : g.scope.namespace === ANY ? "모든 네임스페이스" : g.scope.namespace === "" ? "클러스터 범위" : g.scope.namespace;
    const a = by.get(where) ?? { where, view: false, change: false };
    if (p.change) a.change = true;
    else a.view = true;
    by.set(where, a);
  }
  // 넓은 범위 먼저, 나머지는 이름 순
  const rank = (w: string) => (w === "모든 네임스페이스" ? 0 : w.endsWith(" 영역") ? 1 : w === "클러스터 범위" ? 2 : 3);
  const items = [...by.values()].sort((a, b) => rank(a.where) - rank(b.where) || a.where.localeCompare(b.where));
  const roles = new Set(all.filter((g) => g.assignment).map((g) => g.assignment)).size;
  return { items, roles, direct: grantsOf(d, kind, id).filter((g) => !g.assignment).length, groups: groups.length };
}

/** 메뉴와 화면을 여는 기능 권한이 있는가. 예전 서버는 features 를 주지 않으므로 최고 관리자인지로 본다. */
export function hasFeature(me: AccessMe | undefined, permission: string): boolean {
  return me !== undefined && (me.root || (me.features ?? []).includes(permission));
}

/** 채널 설정에서 할 수 있는 일. 예전 서버는 canManage 만 준다. */
export function channelRights(c: Pick<Channel, "canManage" | "canEdit" | "canHook">) {
  const edit = c.canEdit ?? c.canManage;
  const hook = c.canHook ?? c.canManage;
  return { edit, hook, remove: c.canManage, any: edit || hook || c.canManage };
}
