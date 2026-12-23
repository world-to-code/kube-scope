import type { AccessDirectory, AccessScope, AuditEntry } from "../api/types";

export interface Named {
  id: string;
  kind: "user" | "group" | "unit" | "grant" | "unknown";
  /** 모르면 빈 문자열 */
  name: string;
}

/** 그때의 이름. 기록에 없으면(예전 기록) 지금의 이름을 쓴다. */
export function resolveName(e: AuditEntry, d: AccessDirectory, id: string): Named {
  const then = e.names?.[id];
  if (then) return { id, kind: then.kind, name: then.name };
  for (const [kind, list] of [["user", d.users], ["group", d.groups], ["unit", d.units]] as const) {
    const now = list.find((v) => v.id === id);
    if (now) return { id, kind, name: now.name };
  }
  // 방금 만든 것의 이름은 내용에 있다.
  if (e.target === id && e.action.endsWith(".create") && typeof e.detail.name === "string") {
    const kind = e.action.split(".")[0];
    return { id, kind: kind === "user" || kind === "group" || kind === "unit" ? kind : "unknown", name: e.detail.name };
  }
  return { id, kind: e.action === "grant.revoke" ? "grant" : "unknown", name: "" };
}

export interface AuditGrant {
  permission: string;
  scope: AccessScope;
  delegable: boolean;
  expires?: string;
}

function asGrant(v: unknown): AuditGrant[] {
  if (typeof v !== "object" || v === null) return [];
  const g = v as Record<string, unknown>;
  if (typeof g.permission !== "string" || typeof g.scope !== "object" || g.scope === null) return [];
  const scope = { namespace: "", group: "", resource: "", name: "", ...(g.scope as Partial<AccessScope>) };
  return [{ permission: g.permission, scope, delegable: g.delegable === true, ...(typeof g.expires === "string" ? { expires: g.expires } : {}) }];
}

/** 주거나 거둔 권한. 예전 기록은 권한 하나가 내용에 바로 들어 있다. */
export function auditGrants(e: AuditEntry): AuditGrant[] {
  return Array.isArray(e.detail.grants) ? e.detail.grants.flatMap(asGrant) : asGrant(e.detail);
}

/** 권한을 받거나 잃은 사용자나 그룹의 ID. 권한 기록이 아니면 빈 문자열. */
export function auditRecipient(e: AuditEntry): string {
  if (!e.action.startsWith("grant.")) return "";
  return [e.detail.recipient, e.detail.user, e.detail.group].find((v): v is string => typeof v === "string" && v !== "") ?? "";
}

const REASONS: Record<string, string> = {
  not_found: "대상이 없거나 볼 수 없음",
  forbidden: "이 작업을 할 권한이 없음",
  invalid: "입력값이 올바르지 않음",
  access_lost: "보는 중에 로그인 상태나 권한이 바뀜",
  exists: "같은 이름이 이미 있음",
  quota: "할당량(ResourceQuota)을 넘음",
  deletes_data: "PVC까지 지워질 수 있어 막음",
  policy_denied: "클러스터의 정책이 막음",
  changed: "확인한 뒤에 대상이 바뀜",
  rejected: "API 서버가 받지 않음",
  unknown_result: "API 서버의 답을 받지 못함",
  no_shell: "셸을 시작하지 못함",
  gone: "Pod가 없어졌거나 다시 만들어짐",
  closed: "사용자가 닫았거나 연결이 끊김",
  idle: "오래 입력하지 않음",
  timeout: "시간 제한",
  limit: "출력 제한",
  shutdown: "서버가 다시 시작됨",
  unavailable: "접속하지 못했거나 권한을 다시 확인하지 못함",
  kubernetes_forbidden: "쿠버네티스 RBAC 이 허용하지 않음",
  blocked: "PodDisruptionBudget 이 지금은 막음",
  too_many: "한 번에 열 수 있는 수를 넘음",
  no_pr: "아직 PR 이 없음",
  not_linked: "GitHub App 이 연결되지 않음",
  unreadable: "GitHub App 이 이 저장소에 설치되지 않음",
};

const PHASES: Record<string, string> = {
  started: "시작함 (결과는 다음 기록에 있습니다)",
  done: "마침",
  failed: "실패함",
  unknown: "결과를 모름",
};

/** 바꾸거나 지운 기록의 결과. 시도와 결과를 따로 남기므로 시도를 성공으로 보여 주지 않는다. 다른 기록이면 null. */
export function changeText(e: Pick<AuditEntry, "action" | "detail" | "outcome">): string | null {
  if (e.outcome === "denied" || !(e.action.startsWith("workload.") || e.action.startsWith("node.") || e.action === "pod.evict" || e.action === "configmap.value.edit" || e.action === "resource.delete" || e.action === "resource.patch" || e.action === "resource.create" || e.action === "pod.exec") || typeof e.detail.phase !== "string") return null;
  return PHASES[e.detail.phase] ?? e.detail.phase;
}

export function reasonText(reason: string | undefined): string {
  return reason ? (REASONS[reason] ?? reason) : "남아 있지 않습니다";
}

/** 브라우저와 운영체제. 요청한 쪽이 적은 값이라 참고만 한다. 모르는 모양이면 그대로 보여 준다. */
export function browserText(agent: string): string {
  const browser = ([["Edg/", "Edge"], ["Firefox/", "Firefox"], ["Chrome/", "Chrome"], ["Safari/", "Safari"]] as const).find(([k]) => agent.includes(k))?.[1];
  const os = ([["Android", "Android"], ["iPhone", "iOS"], ["iPad", "iPadOS"], ["Windows", "Windows"], ["Mac OS X", "macOS"], ["Linux", "Linux"]] as const).find(([k]) => agent.includes(k))?.[1];
  return browser && os ? `${browser}, ${os}` : agent;
}

/** 감사 기록의 사람: 그때 이름 · 로그인 아이디, 이름이 바뀌었으면 지금 이름도. */
export function actorLabel(e: Pick<AuditEntry, "actor" | "actorId" | "actorLogin" | "actorNow">): string {
  const name = e.actor || e.actorId;
  const login = e.actorLogin && e.actorLogin !== name ? ` · ${e.actorLogin}` : "";
  const now = e.actorNow && e.actorNow !== e.actor ? ` (지금 ${e.actorNow})` : "";
  return `${name}${login}${now}`;
}
