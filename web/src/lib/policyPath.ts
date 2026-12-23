import type { NetworkPolicyInfo } from "../api/types";

/** 정책 상세 주소 /network/policies/:ns/:name */
export function policyPath(p: Pick<NetworkPolicyInfo, "namespace" | "name">): string {
  return `/network/policies/${encodeURIComponent(p.namespace)}/${encodeURIComponent(p.name)}`;
}

/** 정책 상세의 검색어. 같은 이름이 종류마다 있을 수 있어 NetworkPolicy 가 아니면 종류를 싣는다 */
export function policySearch(p: Pick<NetworkPolicyInfo, "kind">, carry: string, tab = ""): string {
  const sp = new URLSearchParams(carry);
  if (p.kind !== "NetworkPolicy") sp.set("kind", p.kind);
  if (tab) sp.set("tab", tab);
  const s = sp.toString();
  return s ? `?${s}` : "";
}
