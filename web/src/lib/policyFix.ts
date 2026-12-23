import { parse as parseYaml } from "yaml";
import type { FixRequestBody } from "../api/types";
import { changedLines } from "./lineDiff";

/** 정책 YAML 의 들어옴·나감 규칙 수. 칸이 없으면 null, 읽을 수 없으면 undefined */
export function ruleCounts(text: string): { ingress: number | null; egress: number | null } | undefined {
  try {
    const doc = parseYaml(text) as { spec?: { ingress?: unknown; egress?: unknown } } | null;
    const n = (v: unknown) => (Array.isArray(v) ? v.length : null);
    return { ingress: n(doc?.spec?.ingress), egress: n(doc?.spec?.egress) };
  } catch {
    return undefined;
  }
}

/** 미리 본 정책 변경을 수정안 요청으로. 바뀐 줄이 없거나 YAML 을 읽을 수 없으면 null */
export function policyFixBody(policy: { namespace: string; name: string }, initial: string, text: string, why: string): FixRequestBody | null {
  const lines = changedLines(initial, text);
  const before = ruleCounts(initial);
  const after = ruleCounts(text);
  if (!lines || lines.length === 0 || !before || !after) return null;
  return {
    kind: "policy",
    target: { kind: "NetworkPolicy", namespace: policy.namespace, name: policy.name },
    summary: why.trim(),
    lines: lines.slice(0, 60),
    ingress: [before.ingress ?? 0, after.ingress ?? 0],
    egress: [before.egress ?? 0, after.egress ?? 0],
    hasIngress: after.ingress !== null,
    hasEgress: after.egress !== null,
  };
}
