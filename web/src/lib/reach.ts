import type { ReachOutside, ReachPeer, ReachStep, ReachVerdict } from "../api/types";

export const VERDICT_LABEL: Record<ReachVerdict, string> = {
  allow: "허용",
  limited: "일부 포트만",
  deny: "막힘",
  mixed: "파드마다 다름",
  unknown: "알 수 없음",
};

export const STROKE: Record<ReachVerdict, string> = { allow: "text-st-healthy", limited: "text-st-degraded", mixed: "text-st-degraded", unknown: "text-ink-3", deny: "text-st-error" };

/** 정책으로 본 결론. 상대가 듣고 있는지는 보지 않으므로 "보낼 수 있다" 까지만 말한다. */
export const VERDICT_SENTENCE: Record<ReachVerdict, string> = {
  allow: "보낼 수 있음",
  limited: "정해진 포트로만 보낼 수 있음",
  deny: "보낼 수 없음",
  mixed: "파드마다 다름",
  unknown: "판단할 수 없음",
};

export const STEP_LABEL: Record<ReachStep["kind"], string> = { dns: "DNS 조회", egress: "나가는 정책", service: "Service", ingress: "들어오는 정책" };

const REASON: Record<string, string> = {
  no_policy: "적용되는 정책 없음",
  allowed: "정책이 허용",
  not_listed: "허용 목록에 없음",
  denied: "차단 규칙에 걸림",
  host_network: "노드 네트워크라 정책 대상 아님",
  unclear: "정책만으로는 판단 불가",
  served: "받는 파드로 연결",
  port_not_served: "Service 가 열지 않은 포트",
  no_backend: "받을 파드 없음",
  no_selector: "연결된 파드를 알 수 없음",
};

/** 관문 하나의 까닭. 포트 제한이 있으면 포트를 적는다. */
export function stepText(s: ReachStep): string {
  if (s.verdict === "limited") return portText(s.ports, s.except);
  if (s.kind === "dns" && s.verdict === "deny") return "이름을 조회할 수 없음";
  return REASON[s.reason] ?? s.reason;
}

const onePort = (p: string) => {
  const [port = "", proto = ""] = p.split("/");
  const name = port === "*" ? "모든" : port;
  return proto === "" || proto === "TCP" ? name : `${name} ${proto}`;
};

export function portText(ports: readonly string[], except: readonly string[] = []): string {
  const base = ports.length > 0 ? `${ports.map(onePort).join(", ")} 포트` : "모든 포트";
  return except.length > 0 ? `${base} (${except.map(onePort).join(", ")} 제외)` : base;
}

export interface ReachGroup {
  namespace: string;
  peers: ReachPeer[];
  /** 통하는 상대 수 (일부 포트만인 것도 센다) */
  open: number;
  /** 모두 같으면 그 판정, 섞여 있으면 null */
  verdict: ReachVerdict | null;
}

const RANK: Record<ReachVerdict, number> = { allow: 0, limited: 1, mixed: 2, unknown: 3, deny: 4 };
export const isOpen = (v: ReachVerdict) => v === "allow" || v === "limited" || v === "mixed";

/** 네임스페이스로 묶는다. 고른 워크로드와 같은 곳이 맨 위, 그다음은 통하는 곳. */
export function groupPeers(peers: readonly ReachPeer[], own: string): ReachGroup[] {
  const by = new Map<string, ReachPeer[]>();
  for (const p of peers) by.set(p.target.namespace, [...(by.get(p.target.namespace) ?? []), p]);
  return [...by.entries()]
    .map(([namespace, list]) => ({
      namespace,
      peers: list.sort((a, b) => RANK[a.verdict] - RANK[b.verdict] || a.target.name.localeCompare(b.target.name)),
      open: list.filter((p) => isOpen(p.verdict)).length,
      verdict: list.every((p) => p.verdict === list[0]?.verdict) ? (list[0]?.verdict ?? null) : null,
    }))
    .sort((a, b) => Number(b.namespace === own) - Number(a.namespace === own) || Number(b.open > 0) - Number(a.open > 0) || a.namespace.localeCompare(b.namespace));
}

export function outsideText(o: ReachOutside): string {
  if (o.verdict !== "limited") return VERDICT_LABEL[o.verdict];
  return `${o.items.length}곳만 허용`;
}
