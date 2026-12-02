import type { AccessDirectory, RbacBinding, RbacResponse, RbacRisk, RbacRole, RbacSubject } from "../api/types";

/** 강한 권한의 이름과 설명. 서버가 정해 둔 것만 찾으므로, 없다고 안전한 것은 아니다. */
export const RISK_TEXT: Record<RbacRisk["code"], [string, string]> = {
  all: ["모든 권한", "모든 리소스에 모든 동작을 할 수 있습니다."],
  rbac: ["권한 올리기", "역할을 연결하거나(bind) 자기에게 없는 권한을 역할에 넣을 수(escalate) 있습니다."],
  impersonate: ["다른 신원 사용", "다른 사용자, 그룹, ServiceAccount인 척 요청할 수 있습니다."],
  tokens: ["토큰 만들기", "ServiceAccount의 토큰을 만들어 그 권한을 쓸 수 있습니다."],
  secrets: ["Secret 읽기", "Secret의 값을 읽을 수 있습니다."],
  exec: ["컨테이너 접속", "exec나 attach로 컨테이너에서 명령을 실행할 수 있습니다."],
  nodes: ["노드 프록시", "kubelet API로 노드의 Pod에 명령을 실행할 수 있습니다."],
  workloads: ["워크로드 실행", "Pod를 만드는 리소스를 만들거나 바꿔, 네임스페이스의 Secret과 ServiceAccount를 쓸 수 있습니다."],
};

export const SUBJECT_TEXT: Record<string, string> = { User: "사용자", Group: "그룹", ServiceAccount: "ServiceAccount" };

/** KubeScope 사용자의 쿠버네티스 신원이면 사용자 id. */
export function kubescopeUser(s: RbacSubject): string | null {
  const m = /^u-([0-9a-f-]{36})$/.exec(s.name);
  return s.kind === "ServiceAccount" && s.namespace === "kubescope-users" ? (m?.[1] ?? null) : null;
}

/** 받은 대상을 읽기 좋게. KubeScope 사용자는 이름으로 바꾼다. */
export function subjectText(s: RbacSubject, dir?: AccessDirectory): string {
  const id = kubescopeUser(s);
  if (id) return `KubeScope 사용자 ${dir?.users.find((u) => u.id === id)?.name ?? id.slice(0, 8)}`;
  return s.kind === "ServiceAccount" ? `${s.namespace}/${s.name}` : s.name;
}

export interface RbacRow {
  binding: RbacBinding;
  role: RbacRole | undefined;
  risks: readonly RbacRisk[];
}

export function rbacRows(data: RbacResponse): RbacRow[] {
  const roles = new Map(data.roles.map((r) => [r.uid, r]));
  return data.bindings.map((binding) => {
    const role = roles.get(binding.role);
    return { binding, role, risks: role?.risks ?? [] };
  });
}

/** 위험한 것부터: 모든 권한, 강한 권한의 수, 이름 순. */
export function sortRows(rows: readonly RbacRow[]): RbacRow[] {
  const weight = (r: RbacRow) => (r.risks.some((v) => v.code === "all") ? 100 : 0) + r.risks.filter((v) => !v.named).length * 2 + r.risks.length;
  return [...rows].sort((a, b) => weight(b) - weight(a) || a.binding.namespace.localeCompare(b.binding.namespace) || a.binding.name.localeCompare(b.binding.name));
}

/** 찾는 말이 받은 대상, 역할, 바인딩 이름에 모두 들어 있는지. */
export function matches(row: RbacRow, q: string, dir?: AccessDirectory): boolean {
  const text = [row.binding.name, row.binding.namespace, row.binding.roleName, ...row.binding.subjects.map((s) => `${s.kind} ${subjectText(s, dir)} ${s.name}`)].join(" ").toLowerCase();
  return q.toLowerCase().split(/\s+/).filter(Boolean).every((w) => text.includes(w));
}

export function ruleText(r: RbacRole["rules"][number]): string {
  if (r.nonResourceURLs?.length) return `URL ${r.nonResourceURLs.join(", ")}: ${r.verbs?.join(", ") ?? ""}`;
  const groups = (r.apiGroups ?? []).map((g) => (g === "" ? "core" : g)).join(", ");
  const names = r.resourceNames?.length ? ` (이름: ${r.resourceNames.join(", ")})` : r.nameCount ? ` (이름 ${r.nameCount}개로 좁힘)` : "";
  return `${groups} › ${(r.resources ?? []).join(", ")}${names}: ${(r.verbs ?? []).join(", ")}`;
}
