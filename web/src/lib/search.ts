/**
 * 리소스 검색 칸의 문법. 빈칸으로 나눈 낱말마다 뜻이 정해지고 모두 맞아야 나온다.
 *   web                     이름에 든 글자 (화면이 거른다)
 *   app=web, app!=web       라벨 (kubectl -l)
 *   l:app, l:!canary, l:"env in (a,b)"   라벨 선택자 그대로
 *   a:key=value, a:key, a:!key, a:key=*part*   어노테이션
 *   image:nginx             컨테이너 이미지
 *   node:worker-1           Pod 가 뜬 노드
 * 라벨·어노테이션·이미지·노드는 서버(`/resources` 의 label, annotation, image, node)가 거른다.
 */

export interface SearchMatch {
  label?: string;
  annotation?: string;
  image?: string;
  node?: string;
}

export interface ParsedSearch {
  /** 이름에 모두 들어 있어야 하는 낱말 (소문자) */
  names: string[];
  match: SearchMatch;
  /** 무엇으로 찾는지 사람이 읽는 줄 */
  parts: string[];
  /** 틀려서 뺀 낱말과 까닭 */
  errors: string[];
}

/** 따옴표를 지키며 빈칸으로 나눈다. */
export function tokenize(q: string): string[] {
  const out: string[] = [];
  let cur = "";
  let quote: string | null = null;
  let has = false;
  for (const ch of q) {
    if (quote) {
      if (ch === quote) quote = null;
      else cur += ch;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
      has = true;
    } else if (/\s/.test(ch)) {
      if (has || cur) out.push(cur);
      cur = "";
      has = false;
    } else {
      cur += ch;
      has = true;
    }
  }
  if (has || cur) out.push(cur);
  return out.filter((t) => t !== "");
}

const KEY =
  /^([a-z0-9]([-a-z0-9]*[a-z0-9])?(\.[a-z0-9]([-a-z0-9]*[a-z0-9])?)*\/)?[A-Za-z0-9]([-A-Za-z0-9_.]*[A-Za-z0-9])?$/;
const VALUE = /^([A-Za-z0-9]([-A-Za-z0-9_.]*[A-Za-z0-9])?)?$/;

/** 라벨 선택자 낱말 하나를 가볍게 검사한다. 정확한 검사는 서버가 한다. */
function labelError(sel: string): string | null {
  for (const raw of splitSelector(sel)) {
    const req = raw.trim();
    if (!req) return "빈 조건이 있습니다";
    const set = /^(!?)\s*([^\s!=]+)\s+(in|notin)\s*\(([^)]*)\)$/.exec(req);
    if (set) {
      if (set[1]) return `${req}: in 앞에 ! 를 쓸 수 없습니다`;
      if (!KEY.test(set[2] ?? "")) return `${set[2]}: 라벨 키가 아닙니다`;
      const vals = (set[4] ?? "").split(",").map((v) => v.trim());
      if (vals.some((v) => !VALUE.test(v))) return `${req}: 라벨 값이 아닙니다`;
      continue;
    }
    const m = /^(!?)([^!=\s]+)(?:\s*(==|=|!=)\s*(\S*))?$/.exec(req);
    if (!m)
      return `${req}: 라벨 조건이 아닙니다 (예: app=web, !canary, env in (a,b))`;
    if (m[1] && m[3]) return `${req}: ! 와 = 를 함께 쓸 수 없습니다`;
    if (!KEY.test(m[2] ?? "")) return `${m[2]}: 라벨 키가 아닙니다`;
    if (m[3] && !VALUE.test(m[4] ?? ""))
      return `${m[4]}: 라벨 값이 아닙니다 (63자, 영문·숫자·-_.)`;
  }
  return null;
}

/** 괄호 안의 쉼표는 남기고 나눈다. */
function splitSelector(sel: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let cur = "";
  for (const ch of sel) {
    if (ch === "(") depth += 1;
    if (ch === ")") depth -= 1;
    if (ch === "," && depth === 0) {
      out.push(cur);
      cur = "";
    } else cur += ch;
  }
  out.push(cur);
  return out;
}

function annotationError(cond: string): string | null {
  const m = /^(!?)([^!=\s]+)(?:(!=|=)(.*))?$/.exec(cond);
  if (!m || (m[1] && m[3]))
    return `${cond}: 어노테이션 조건이 아닙니다 (예: a:team=web, a:!note, a:owner=*team*)`;
  if (cond.includes(","))
    return `${cond}: 어노테이션 조건은 낱말 하나에 하나만 씁니다`;
  return null;
}

export function parseSearch(q: string): ParsedSearch {
  const names: string[] = [];
  const labels: string[] = [];
  const annotations: string[] = [];
  const images: string[] = [];
  const nodes: string[] = [];
  const errors: string[] = [];
  for (const tok of tokenize(q)) {
    const lower = tok.toLowerCase();
    const prefixed = /^(l|label|a|annotation|image|img|node):(.*)$/i.exec(tok);
    if (prefixed) {
      const kind = (prefixed[1] ?? "").toLowerCase();
      const rest = (prefixed[2] ?? "").trim();
      if (!rest) {
        errors.push(`${tok}: : 뒤에 찾을 것을 씁니다`);
        continue;
      }
      if (kind === "l" || kind === "label") {
        const err = labelError(rest);
        if (err) errors.push(err);
        else labels.push(rest);
      } else if (kind === "a" || kind === "annotation") {
        const err = annotationError(rest);
        if (err) errors.push(err);
        else annotations.push(rest);
      } else if (kind === "image" || kind === "img")
        images.push(rest.toLowerCase());
      else nodes.push(rest.toLowerCase());
      continue;
    }
    if (tok.includes("=")) {
      const err = labelError(tok);
      if (err) errors.push(err);
      else labels.push(tok);
      continue;
    }
    names.push(lower);
  }
  if (images.length > 1) errors.push("image: 는 하나만 씁니다");
  if (nodes.length > 1) errors.push("node: 는 하나만 씁니다");
  const match: SearchMatch = {};
  const parts: string[] = [];
  if (names.length) parts.push(`이름 ${names.join(" ")}`);
  if (labels.length) {
    match.label = labels.join(",");
    parts.push(`라벨 ${labels.join(", ")}`);
  }
  if (annotations.length) {
    match.annotation = annotations.join(",");
    parts.push(`어노테이션 ${annotations.join(", ")}`);
  }
  if (images[0]) {
    match.image = images[0];
    parts.push(`이미지 ${images[0]}`);
  }
  if (nodes[0]) {
    match.node = nodes[0];
    parts.push(`노드 ${nodes[0]}`);
  }
  return { names, match, parts, errors };
}

/** 서버에 보낼 조건이 있나 */
export const hasMatch = (m: SearchMatch) =>
  Boolean(m.label || m.annotation || m.image || m.node);

export const SEARCH_HINT = "이름, app=web, a:키=값, image:nginx, node:노드";

/** 이름이 낱말을 모두 품었나 */
export const nameMatches = (name: string, names: readonly string[]) => {
  const n = name.toLowerCase();
  return names.every((w) => n.includes(w));
};
