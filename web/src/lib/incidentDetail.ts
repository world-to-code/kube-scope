// 장애 상세: 근거를 원인과 경과로 나누고, 같은 말은 한 번만 하게 묶는다.
import type { Fix, Incident, IncidentEvidence, IncidentFinding } from "../api/types";
import { findingText, headline, relativeToStart } from "./incidents";
import { parseTime } from "./time";

/** 장애 앞뒤의 변경. 경과에 놓고, 다른 원인이 없을 때만 원인으로 올린다. */
const CHANGES = new Set(["spec", "manual", "rollout", "deploy", "configmap"]);

export interface Cause {
  key: string;
  level: IncidentFinding["level"];
  title: string;
  detail: string;
  /** 이 원인이 나온 곳 (Pod / 컨테이너) */
  where: string[];
  /** 원인이 가리키는 리소스로 가는 주소 */
  href?: string;
  hrefLabel?: string;
  /** 근거 줄: 이 원인을 낸 관측마다 시각과 곳 */
  proof: { at?: string; text: string }[];
  /** 근거의 종류 (oom, crash, node …) */
  code: string;
}

/** 원인이 가리키는 다른 리소스 (할당량). 근거의 리소스는 Pod 를 만들지 못한 쪽이다. */
function linkOf(f: IncidentFinding): { href?: string; hrefLabel?: string } {
  const quota = typeof f.data.quota === "string" ? f.data.quota : "";
  if (f.code !== "quota" || !quota || !f.resource?.namespace) return {};
  return { href: `/find?${new URLSearchParams({ kind: "ResourceQuota", namespace: f.resource.namespace, name: quota }).toString()}`, hrefLabel: `할당량 ${quota} 보기` };
}

const RANK: Record<IncidentFinding["level"], number> = { cause: 0, likely: 1, context: 2 };

/** 원인 자리에 놓을 것. 제목과 덧붙임이 같으면 한 줄로 묶는다. */
export function causesOf(findings: readonly IncidentFinding[], start: string, jailed = false): Cause[] {
  const main = findings.filter((f) => f.level !== "context" && !(jailed && f.code === "security"));
  const direct = main.filter((f) => !CHANGES.has(f.code));
  const out = new Map<string, Cause>();
  for (const f of direct.length > 0 || jailed ? direct : main) {
    const t = findingText(f, start);
    const who = f.resource ? `${f.resource.name}${f.container ? ` / ${f.container}` : ""}` : "";
    const named = who !== "" && t.title.startsWith(`${who}: `);
    const title = named ? t.title.slice(who.length + 2) : t.title;
    const key = [f.code, title, t.detail].join("\n");
    const cur = out.get(key);
    const line = { at: f.at, text: who || f.resource?.name || title };
    if (!cur) out.set(key, { key, level: f.level, title, detail: t.detail, where: named ? [who] : [], proof: [line], code: f.code, ...linkOf(f) });
    else {
      cur.proof.push(line);
      if (named && !cur.where.includes(who)) cur.where.push(who);
      if (RANK[f.level] < RANK[cur.level]) cur.level = f.level;
    }
  }
  return [...out.values()].sort((a, b) => RANK[a.level] - RANK[b.level]);
}

export interface Moment {
  key: string;
  at: string;
  kind: "change" | "start" | "restart" | "fix" | "end" | "deploy" | "step";
  title: string;
  detail?: string;
  /** 시작과 견준 때 */
  when: string;
  /** 이어진 화면 */
  href?: string;
  /** 같은 일이 되풀이된 수 */
  count?: number;
}

/** 장애의 경과를 시각 순으로: 앞의 변경, 시작, 재시작의 처음과 마지막, 수정안, 회복. */
export function momentsOf(it: Incident, ev: Pick<IncidentEvidence, "findings" | "restarts">, fixes: readonly Fix[]): Moment[] {
  const out: Moment[] = [];
  const add = (m: Omit<Moment, "when">) => out.push({ ...m, when: m.kind === "start" ? "" : relativeToStart(m.at, it.start) });
  ev.findings.forEach((f, i) => {
    if (!f.at || !CHANGES.has(f.code)) return;
    const t = findingText(f, it.start);
    const when = relativeToStart(f.at, it.start);
    add({ key: `c${i}`, at: f.at, kind: "change", title: when && t.title.startsWith(`${when}: `) ? t.title.slice(when.length + 2) : t.title, detail: t.detail });
  });
  add({ key: "start", at: it.start, kind: "start", title: "장애 시작", detail: headline(it) });

  const byContainer = new Map<string, IncidentEvidence["restarts"]>();
  for (const r of ev.restarts) byContainer.set(`${r.pod.name} / ${r.container}`, [...(byContainer.get(`${r.pod.name} / ${r.container}`) ?? []), r]);
  for (const [who, rs] of byContainer) {
    const sorted = [...rs].sort((a, b) => (parseTime(a.at) ?? 0) - (parseTime(b.at) ?? 0));
    const first = sorted[0];
    const last = sorted.at(-1);
    if (!first || !last) continue;
    const total = rs.reduce((n, r) => n + r.count, 0);
    const why = (r: typeof first) => `${r.reason || "이유 모름"}${r.exitCode !== null ? `, 종료 코드 ${r.exitCode}` : ""}`;
    const firstCount = first === last ? total : first.count;
    add({ key: `r${who}`, at: first.at, kind: "restart", title: `컨테이너 재시작 · ${who}`, detail: why(first), count: firstCount > 1 ? firstCount : undefined });
    if (first !== last) add({ key: `l${who}`, at: last.at, kind: "restart", title: `마지막 재시작 · 모두 ${total}회`, detail: `${who} · ${why(last)}` });
  }
  for (const f of fixes) add({ key: `f${f.id}`, at: f.createdAt, kind: "fix", title: `수정안 만듦: ${f.title || f.id.slice(0, 8)}`, href: `/fixes/${f.id}` });
  if (it.end !== null) add({ key: "end", at: it.end, kind: "end", title: "회복" });

  // 같은 시각이면 넣은 차례대로 (변경 → 시작 → 재시작 → 회복)
  const t = (m: Moment) => parseTime(m.at) ?? 0;
  return out.map((m, i) => ({ m, i })).sort((a, b) => t(a.m) - t(b.m) || a.i - b.i).map((x) => x.m);
}

/** 주소의 번호로 장애를 찾는다. 앞의 기록이 더 들어와 시작이 당겨졌어도 같은 워크로드의 그 시각을 덮는 장애를 잇는다. */
export function findIncident(items: readonly Incident[], id: string): Incident | null {
  const exact = items.find((i) => i.id === id);
  if (exact) return exact;
  const cut = id.lastIndexOf("@");
  const at = cut < 0 ? null : parseTime(id.slice(cut + 1));
  if (at === null) return null;
  return items.find((i) => i.root.uid === id.slice(0, cut) && (parseTime(i.start) ?? Infinity) <= at && (i.end === null || (parseTime(i.end) ?? 0) >= at)) ?? null;
}
