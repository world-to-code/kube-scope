import { isMap, isScalar, isSeq, parseAllDocuments, type Node, type Pair } from "yaml";
import type { SchemaField } from "./manifestComplete";

/** 편집기에 긋는 밑줄 하나. from·to 는 글 안의 자리 */
export interface LintIssue {
  from: number;
  to: number;
  severity: "error" | "warning" | "info";
  message: string;
}

type Schema = (apiVersion: string, kind: string) => Promise<SchemaField | null>;

/**
 * 리소스 YAML 을 API 서버 스키마로 본다. 스키마에 없는 키, 틀린 형식, 쓸 수 없는 값, 빠진 필수 칸.
 * 손으로 쓴 추천 표는 자주 쓰는 칸만 있어 쓰지 않는다. 스키마를 못 읽으면 문법만 본다.
 * 적용 전 dry-run 이 최종 판단이고, 이것은 쓰는 동안 먼저 알려 주는 것이다.
 */
export async function lintManifest(text: string, schema?: Schema): Promise<LintIssue[]> {
  const docs = parseAllDocuments(text, { prettyErrors: false });
  if (!Array.isArray(docs)) return [];
  const out: LintIssue[] = [];
  for (const doc of docs) {
    const bad = doc.errors[0];
    if (bad) {
      const [from, to] = bad.pos;
      out.push({ from, to: Math.max(to, from + 1), severity: "error", message: `YAML 문법이 맞지 않습니다: ${SYNTAX[bad.code] ?? bad.code}` });
      continue;
    }
    if (!schema || !isMap(doc.contents)) continue;
    const apiVersion = String(doc.get("apiVersion") ?? "");
    const kind = String(doc.get("kind") ?? "");
    if (!apiVersion || !kind) continue;
    const root = await schema(apiVersion, kind).catch(() => null);
    if (!root) continue;
    walk(doc.contents, root, [], null, out);
  }
  return out;
}

// 자주 나는 문법 오류 (yaml 패키지의 code)
const SYNTAX: Record<string, string> = {
  BAD_INDENT: "들여쓰기가 맞지 않습니다",
  TAB_AS_INDENT: "들여쓰기에 탭을 썼습니다",
  DUPLICATE_KEY: "같은 키를 두 번 썼습니다",
  MISSING_CHAR: "닫는 글자(따옴표, 괄호)가 빠졌습니다",
  BLOCK_AS_IMPLICIT_KEY: "키 자리에 여러 줄 값이 있습니다",
  MULTILINE_IMPLICIT_KEY: "키가 여러 줄에 걸쳐 있습니다",
  UNEXPECTED_TOKEN: "이 자리에 올 수 없는 글자입니다",
};

type Range = [number, number];

function rangeOf(n: Node | null | undefined): Range | null {
  const r = n?.range;
  return r ? [r[0], Math.max(r[1], r[0] + 1)] : null;
}

const show = (v: readonly string[], max = 6) => v.slice(0, max).join(", ") + (v.length > max ? " …" : "");

/** 오타로 보이는 가까운 키 (대소문자만 다르거나 두 글자 안쪽) */
function nearest(key: string, keys: readonly string[]): string | null {
  const low = key.toLowerCase();
  let best: string | null = null;
  let bestD = 3;
  for (const k of keys) {
    if (k.toLowerCase() === low) return k;
    const d = distance(low, k.toLowerCase(), bestD);
    if (d < bestD) [best, bestD] = [k, d];
  }
  return best;
}

function distance(a: string, b: string, cap: number): number {
  if (Math.abs(a.length - b.length) >= cap) return cap;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) {
      cur[j] = Math.min((prev[j] ?? 0) + 1, (cur[j - 1] ?? 0) + 1, (prev[j - 1] ?? 0) + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    prev = cur;
  }
  return prev[b.length] ?? cap;
}

/** 값이 비었다 (키만 쓰고 값을 안 씀, null, ~). 쓰는 중이거나 생략한 것으로 보고 넘어간다 */
const empty = (n: unknown) => n == null || (isScalar(n) && n.value == null);

function walk(node: unknown, field: SchemaField, path: readonly string[], keyAt: Range | null, out: LintIssue[]): void {
  if (empty(node)) return;
  const at = rangeOf(node as Node) ?? keyAt;
  const push = (r: Range | null, severity: LintIssue["severity"], message: string) => {
    if (r) out.push({ from: r[0], to: r[1], severity, message });
  };
  switch (field.t) {
    case "o": {
      // 칸이 정해지지 않은 것(map, 수량처럼 형식이 여럿인 것)은 보지 않는다
      if (!field.f) return;
      if (!isMap(node)) return push(at, "warning", "객체(키: 값)가 와야 합니다");
      // 다른 키도 받는 객체(u)는 아는 칸만 본다
      pairs(node.items, field, path, keyAt, out, !!field.u);
      return;
    }
    case "a": {
      if (!isSeq(node)) return push(at, "warning", "목록(- 로 시작하는 항목)이 와야 합니다");
      const item: SchemaField = { t: "o", ...(field.f ? { f: field.f } : {}), ...(field.r ? { r: field.r } : {}), ...(field.u ? { u: true } : {}) };
      for (const it of node.items) {
        const first = isMap(it) ? (it.items[0] as Pair<Node> | undefined) : undefined;
        walk(it, item, [...path, "[]"], rangeOf(first?.key) ?? rangeOf(it as Node), out);
      }
      return;
    }
    case "l": {
      if (isMap(node)) return push(at, "warning", "목록(- 로 시작하는 항목)이 와야 합니다");
      if (isSeq(node) && field.v?.length) {
        for (const it of node.items) {
          if (isScalar(it) && it.value != null && !field.v.includes(String(it.value))) {
            push(rangeOf(it), "warning", `쓸 수 없는 값입니다. 쓸 수 있는 값: ${show(field.v)}`);
          }
        }
      }
      return;
    }
    case "n": {
      if (!isScalar(node)) return push(at, "warning", "숫자가 와야 합니다");
      if (typeof node.value !== "number") push(at, "warning", "숫자가 와야 합니다 (따옴표 없이)");
      return;
    }
    case "b": {
      if (!isScalar(node) || typeof node.value !== "boolean") push(at, "warning", "true 나 false 가 와야 합니다 (따옴표 없이)");
      return;
    }
    case "s": {
      // 글자 칸은 숫자도 받는 것(int-or-string, 수량)이 있어 값 하나면 형식을 따지지 않는다
      if (!isScalar(node)) return push(at, "warning", "값 하나(글자)가 와야 합니다");
      if (field.v?.length && node.value != null && !field.v.includes(String(node.value))) {
        push(at, "warning", `쓸 수 없는 값입니다. 쓸 수 있는 값: ${show(field.v)}`);
      }
      return;
    }
  }
}

function pairs(items: readonly Pair[], field: SchemaField, path: readonly string[], keyAt: Range | null, out: LintIssue[], open: boolean): void {
  const known = field.f ?? {};
  const names = Object.keys(known);
  const seen = new Set<string>();
  for (const p of items) {
    const key = isScalar(p.key) ? String(p.key.value) : "";
    const kr = rangeOf(p.key as Node);
    if (!key) continue;
    seen.add(key);
    // status 는 고치는 칸이 아니라 스키마에서 뺐다. API 서버가 무시한다
    if (path.length === 0 && key === "status") continue;
    const sub = known[key];
    if (!sub) {
      if (open) continue;
      const near = nearest(key, names);
      if (kr) out.push({ from: kr[0], to: kr[1], severity: "warning", message: `\`${key}\` 는 이 자리에 없는 칸입니다${near ? `. 혹시 \`${near}\`?` : ""}` });
      continue;
    }
    walk(p.value, sub, [...path, key], kr, out);
  }
  const missing = (field.r ?? []).filter((r) => !seen.has(r));
  if (missing.length && keyAt) {
    out.push({ from: keyAt[0], to: keyAt[1], severity: "info", message: `꼭 써야 하는 칸이 빠졌습니다: ${missing.join(", ")}` });
  }
}
