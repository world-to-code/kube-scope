/**
 * 정책 글(YAML, JSON)을 쓸 때, 커서가 있는 자리에 맞는 값을 추천한다.
 * 문서 전체를 해석하지 않고 줄과 들여쓰기(YAML), 따옴표와 괄호(JSON)로 자리를 짐작한다. 덜 쓴 글에서도 동작해야 하기 때문이다.
 */
import { ALERT_SOURCES } from "./access";

export interface Suggestion {
  label: string;
  /** 오른쪽에 흐리게 보이는 설명 */
  detail?: string;
  /** 실제로 넣을 글. 없으면 label */
  apply?: string;
}

export interface CompleteResult {
  /** 바꿀 글의 시작 (이미 입력한 부분의 시작) */
  from: number;
  options: Suggestion[];
}

export interface PolicyHints {
  namespaces: readonly string[];
  kinds: ReadonlyArray<{ group: string; resource: string; kind: string }>;
  actions: ReadonlyArray<{ id: string; label: string; change?: boolean; resources?: readonly string[] }>;
  units: ReadonlyArray<{ id: string; name: string }>;
  channels?: ReadonlyArray<{ id: string; name: string }>;
  /** 네임스페이스와 종류가 정해졌을 때 이름을 찾는다 */
  names?: (namespace: string, group: string, resource: string, prefix: string) => Promise<string[]>;
  /** 지금 시각 (만료 추천에 쓴다) */
  now?: number;
}

const STATEMENT_KEYS: ReadonlyArray<Suggestion> = [
  { label: "actions", detail: "허용할 동작 목록" },
  { label: "resources", detail: "대상 목록" },
  { label: "expires", detail: "만료 시각 (바꾸는 동작은 꼭)" },
  { label: "delegable", detail: "다시 나눠 줄 수 있게 (true)" },
];
const RESOURCE_KEYS: ReadonlyArray<Suggestion> = [
  { label: "namespace", detail: "네임스페이스, team-*, \"*\"" },
  { label: "group", detail: "API 그룹 (apps 등). 기본 그룹이면 뺍니다" },
  { label: "resource", detail: "복수형 이름 (pods 등)" },
  { label: "name", detail: "이름, web-*, \"*\"" },
  { label: "owner", detail: "만든 워크로드: apps/deployments/web" },
  { label: "key", detail: "ConfigMap·Secret 키" },
  { label: "unit", detail: "관리 영역 ID (관리 권한만)" },
  { label: "channel", detail: "채널 하나 (channel.* 권한만)" },
  { label: "severity", detail: "이 심각도의 알림만 (channel 과 함께)" },
  { label: "source", detail: "이 출처의 알림만 (channel 과 함께)" },
];

/** 같은 대상(목록의 한 항목)에 이미 적힌 값. 이름 추천에 쓴다. */
export type Siblings = Record<string, string>;

const unquote = (v: string) => v.trim().replace(/^["']|["'],?$/g, "").replace(/["'],?$/, "");

function expiresOptions(now: number): Suggestion[] {
  const at = (ms: number) => new Date(Math.floor((now + ms) / 60_000) * 60_000).toISOString().replace(".000Z", "Z");
  return [
    { label: at(3600_000), detail: "1시간 뒤" },
    { label: at(86_400_000), detail: "하루 뒤" },
    { label: at(7 * 86_400_000), detail: "7일 뒤" },
    { label: at(30 * 86_400_000 - 60_000), detail: "30일 뒤 (바꾸는 동작의 최대)" },
  ];
}

/** 키 하나의 값으로 쓸 수 있는 것. names 처럼 찾아야 하는 것은 load 로 준다. */
function valueOptions(key: string, siblings: Siblings, prefix: string, hints: PolicyHints): Suggestion[] | Promise<Suggestion[]> {
  switch (key) {
    case "namespace":
      return [{ label: "*", detail: "모든 네임스페이스 (나중에 생기는 것도)" }, ...hints.namespaces.filter(Boolean).map((ns) => ({ label: ns }))];
    case "group": {
      const groups = [...new Set(hints.kinds.map((k) => k.group).filter(Boolean))].sort();
      return [{ label: "*", detail: "모든 그룹" }, ...groups.map((g) => ({ label: g, detail: hints.kinds.filter((k) => k.group === g).map((k) => k.kind).slice(0, 3).join(", ") }))];
    }
    case "resource": {
      const group = siblings.group ?? "";
      const kinds = hints.kinds.filter((k) => !("group" in siblings) || group === "*" || k.group === group);
      return [{ label: "*", detail: "모든 종류" }, ...kinds.map((k) => ({ label: k.resource, detail: `${k.kind}${k.group ? ` · ${k.group}` : ""}` }))];
    }
    case "name": {
      const ns = siblings.namespace;
      const base = [{ label: "*", detail: "모든 이름" }];
      if (!hints.names || !ns || ns.includes("*") || !siblings.resource || siblings.resource === "*") return base;
      return hints.names(ns, siblings.group ?? "", siblings.resource, prefix.replace(/\*/g, "")).then((names) => [...base, ...names.map((n) => ({ label: n }))]);
    }
    case "owner": {
      const ns = siblings.namespace;
      if (!hints.names || !ns || ns.includes("*")) return [];
      const workloads = hints.kinds.filter((k) => ["deployments", "statefulsets", "daemonsets", "cronjobs", "jobs"].includes(k.resource));
      const typed = prefix.split("/");
      // apps/deployments/ 까지 쓰면 그 종류의 이름을 찾는다.
      const picked = typed.length === 3 ? workloads.find((k) => k.group === typed[0] && k.resource === typed[1]) : undefined;
      if (picked) return hints.names(ns, picked.group, picked.resource, typed[2] ?? "").then((names) => names.map((n) => ({ label: `${picked.group}/${picked.resource}/${n}`, detail: picked.kind })));
      return workloads.map((k) => ({ label: `${k.group}/${k.resource}/`, detail: `${k.kind}: 이어서 이름을 고릅니다` }));
    }
    case "channel":
      return (hints.channels ?? []).map((c) => ({ label: c.id, detail: c.name }));
    case "severity":
      return ["critical", "high", "warning", "medium", "low", "info"].map((label) => ({ label }));
    case "source":
      return Object.entries(ALERT_SOURCES).map(([label, detail]) => ({ label, detail }));
    case "unit":
      return hints.units.map((u) => ({ label: u.id, detail: u.name }));
    case "expires":
      return expiresOptions(hints.now ?? Date.now());
    case "delegable":
      return [{ label: "true", detail: "다시 나눠 줄 수 있게" }, { label: "false" }];
    default:
      return [];
  }
}

function actionOptions(hints: PolicyHints, siblings?: Siblings): Suggestion[] {
  void siblings;
  return hints.actions.map((a) => ({ label: a.id, detail: `${a.label}${a.change ? " · 바꿈" : ""}` }));
}

/* ───────── YAML ───────── */

const indentOf = (line: string) => line.length - line.trimStart().length;

/**
 * row 줄에서 indent 보다 덜 들여 쓴 가장 가까운 줄로 부모를 찾는다.
 * "키:" 아래면 그 키, 목록 항목("- 키: 값")의 안이면 "그 목록의 키#item".
 */
function yamlParent(lines: readonly string[], row: number, indent: number): string | null {
  for (let i = row - 1; i >= 0; i--) {
    const line = lines[i] ?? "";
    if (!line.trim() || line.trimStart().startsWith("#")) continue;
    const at = indentOf(line);
    if (at >= indent) continue;
    const key = /^\s*(?:-\s+)?([\w.-]+):\s*(.*)$/.exec(line);
    if (/^\s*-\s/.test(line) && indent >= at + 2) {
      // 항목의 첫 키 아래로 더 들여 썼으면 그 키의 안이다 ("- actions:" 아래의 목록).
      if (key && !(key[2] ?? "").trim() && indent > at + 2) return key[1] ?? null;
      const parent = yamlParent(lines, i, at);
      return parent ? `${parent}#item` : null;
    }
    return key && !(key[2] ?? "").trim() ? (key[1] ?? null) : null;
  }
  return null;
}

/** 지금 줄이 들어 있는 목록 항목의 다른 "키: 값". */
function yamlSiblings(lines: readonly string[], row: number): Siblings {
  const out: Siblings = {};
  const here = lines[row] ?? "";
  const itemIndent = /^\s*-\s/.test(here) ? indentOf(here) : indentOf(here) - 2;
  let start = row;
  for (let i = row; i >= 0; i--) {
    const line = lines[i] ?? "";
    if (/^\s*-\s/.test(line) && indentOf(line) === itemIndent) {
      start = i;
      break;
    }
    if (line.trim() && indentOf(line) < itemIndent) return out;
  }
  for (let i = start; i < lines.length; i++) {
    const line = lines[i] ?? "";
    if (i > start && line.trim() && (indentOf(line) <= itemIndent)) break;
    const m = /^\s*(?:-\s+)?([\w.-]+):\s*(.*)$/.exec(line);
    if (m && i !== row && m[2]) out[m[1] ?? ""] = unquote(m[2]);
  }
  return out;
}

function yamlQuote(v: string, quoted: boolean): string {
  if (quoted) return v;
  return /^[*&!|>%@`{[]|: |^$|^(true|false|null|yes|no)$/i.test(v) && !/^(true|false)$/.test(v) ? `"${v}"` : v;
}

function completeYaml(text: string, pos: number, hints: PolicyHints): CompleteResult | Promise<CompleteResult> | null {
  const lines = text.slice(0, pos).split("\n");
  const row = lines.length - 1;
  const before = lines[row] ?? "";
  const lineStart = pos - before.length;
  const all = text.split("\n");

  // 키: 값
  const kv = /^(\s*(?:-\s+)?)([\w.-]+):\s*(["']?)([^"']*)$/.exec(before);
  if (kv) {
    const key = kv[2] ?? "";
    const quoted = (kv[3] ?? "") !== "";
    const prefix = kv[4] ?? "";
    const from = pos - prefix.length;
    if (key === "actions" && !prefix) return null; // 줄을 바꿔 목록으로 쓴다
    const wrap = (opts: Suggestion[]): CompleteResult => ({ from, options: opts.map((o) => ({ ...o, apply: yamlQuote(o.apply ?? o.label, quoted) })) });
    const made = valueOptions(key, yamlSiblings(all, row), prefix, hints);
    return made instanceof Promise ? made.then(wrap) : wrap(made);
  }
  // - 값 (목록 항목) 또는 - 키
  const item = /^(\s*)-\s+(["']?)([\w.*/-]*)$/.exec(before);
  if (item) {
    const parent = yamlParent(all, row, indentOf(before));
    const prefix = item[3] ?? "";
    const from = pos - prefix.length;
    if (parent === "actions") return { from, options: actionOptions(hints) };
    if (parent === "resources") return { from, options: RESOURCE_KEYS.map((k) => ({ ...k, apply: `${k.label}: ` })) };
    if (parent === "statements") return { from, options: STATEMENT_KEYS.map((k) => ({ ...k, apply: `${k.label}:` })) };
    return null;
  }
  // 키를 쓰는 자리
  const key = /^(\s*)([\w.-]*)$/.exec(before);
  if (key) {
    const prefix = key[2] ?? "";
    const from = lineStart + (key[1] ?? "").length;
    const parent = yamlParent(all, row, indentOf(before));
    if (parent === null && indentOf(before) === 0) return { from, options: [{ label: "statements", apply: "statements:", detail: "권한 묶음 목록" }] };
    if (parent === "resources#item") return { from, options: RESOURCE_KEYS.map((k) => ({ ...k, apply: `${k.label}: ` })) };
    if (parent === "statements#item") return { from, options: STATEMENT_KEYS.map((k) => ({ ...k, apply: `${k.label}:` })) };
    if (parent === "actions" && prefix === "") return null;
    return null;
  }
  return null;
}

/* ───────── JSON ───────── */

/** text 에서 닫히지 않은 마지막 "키": [ 또는 { 의 키. 문자열 안의 괄호는 센다 (정책에는 괄호가 든 값이 없다). */
function jsonOpen(text: string): string[] {
  const stack: string[] = [];
  const re = /"([\w.-]+)"\s*:\s*([[{])|([[{])|([\]}])/g;
  for (let m = re.exec(text); m; m = re.exec(text)) {
    if (m[2]) stack.push(m[1] ?? "");
    else if (m[3]) stack.push(m[3] === "[" ? "[]" : "{}");
    else stack.pop();
  }
  return stack;
}

function jsonSiblings(text: string, pos: number): Siblings {
  const start = text.lastIndexOf("{", pos);
  const end = text.indexOf("}", pos);
  const body = text.slice(start + 1, end < 0 ? text.length : end);
  const out: Siblings = {};
  for (const m of body.matchAll(/"([\w.-]+)"\s*:\s*"([^"]*)"/g)) out[m[1] ?? ""] = m[2] ?? "";
  return out;
}

function completeJson(text: string, pos: number, hints: PolicyHints): CompleteResult | Promise<CompleteResult> | null {
  const before = text.slice(0, pos);
  const value = /"([\w.-]+)"\s*:\s*"([^"]*)$/.exec(before);
  if (value) {
    const prefix = value[2] ?? "";
    const from = pos - prefix.length;
    const made = valueOptions(value[1] ?? "", jsonSiblings(text, pos), prefix, hints);
    const wrap = (opts: Suggestion[]): CompleteResult => ({ from, options: opts });
    return made instanceof Promise ? made.then(wrap) : wrap(made);
  }
  const bare = /"(?:true|false)?$|:\s*(t|f|tr|fa|tru|fal|fals)?$/.exec(before);
  if (bare && /"delegable"\s*:\s*\w*$/.test(before)) {
    const prefix = /(\w*)$/.exec(before)?.[1] ?? "";
    return { from: pos - prefix.length, options: [{ label: "true" }, { label: "false" }] };
  }
  const str = /"([^"]*)$/.exec(before);
  if (!str) return null;
  const prefix = str[1] ?? "";
  const from = pos - prefix.length;
  const open = jsonOpen(before.slice(0, before.length - prefix.length - 1));
  const top = open.at(-1);
  // 목록 안의 문자열
  if (top === "actions") return { from, options: actionOptions(hints) };
  // 묶음 안의 키
  if (top === "{}" || top === undefined) {
    const parent = open.at(-2);
    const wrap = (keys: ReadonlyArray<Suggestion>): CompleteResult => ({ from, options: keys.map((k) => ({ ...k, apply: k.label })) });
    if (parent === "resources") return wrap(RESOURCE_KEYS);
    if (parent === "statements") return wrap(STATEMENT_KEYS);
    if (open.length <= 1) return wrap([{ label: "statements", detail: "권한 묶음 목록" }]);
  }
  return null;
}

/** 커서 자리에 맞는 추천. 맞는 자리가 아니면 null. */
export function suggestPolicy(text: string, pos: number, format: "yaml" | "json", hints: PolicyHints): CompleteResult | Promise<CompleteResult | null> | null {
  const r = format === "yaml" ? completeYaml(text, pos, hints) : completeJson(text, pos, hints);
  const some = (v: CompleteResult | null) => (v && v.options.length > 0 ? v : null);
  return r instanceof Promise ? r.then(some, () => null) : some(r);
}
