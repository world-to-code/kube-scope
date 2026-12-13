import type { FlowSummary, PodMessage, QuarantineStory, ResourceRef, SecurityEvent } from "../../api/types";
import { parseTime } from "../../lib/time";

export type Tone = "attempt" | "blocked" | "alert" | "jail" | "pod" | "bot" | "done";
/** 경과의 단계: 공격(실행·차단), 대응(알림·격리·교체·조사), 마무리(해소·삭제). 파드 생성은 배경. */
export type Phase = "before" | "attack" | "response" | "end";

/** 경과의 한 줄. */
export interface Entry {
  key: string;
  at: number;
  until?: number;
  tone: Tone;
  phase: Phase;
  title: string;
  /** 명령줄 같은 원문 (고정폭으로 보인다) */
  code?: string;
  /** 부모·컨테이너 같은 덧붙임 한 줄 */
  meta?: string;
  /** 알림·챗봇 본문 (길면 접는다) */
  body?: string;
  link?: { label: string; to: string };
  ref?: ResourceRef;
}

const ACTION: Record<string, { text: string; tone: Tone }> = {
  SIGKILL: { text: "차단 (프로세스 종료)", tone: "blocked" },
  OVERRIDE: { text: "차단 (호출 거부)", tone: "blocked" },
  POST: { text: "기록 (막지는 않음)", tone: "attempt" },
  EXEC: { text: "명령 실행", tone: "attempt" },
  FALCO: { text: "Falco 경보", tone: "attempt" },
};

// 알려진 정책 이름의 뜻 (kube-chatops 데모의 Tetragon 정책). 모르는 이름은 그대로 보인다.
const POLICY: Record<string, string> = {
  "webshell-block": "웹 서버가 프로그램 실행",
  "webshell-audit": "웹 서버의 프로그램 실행 기록",
  "webroot-tamper-block": "웹 루트·시스템 경로에 쓰기",
  "dropper-block": "임시 경로·웹 루트에 내려받은 파일 실행",
  "privesc-block": "권한 상승 도구(su·sudo 등) 실행이나 setuid 설정",
  "privesc-audit": "권한 상승 도구 실행 기록",
  "memory-tamper-audit": "메모리 장치(/dev/mem 등) 열기 기록",
};

/** 커널 함수로 무엇을 하려 했는지: 실행, 열기, 지우기, 권한 바꾸기, 쓰기. */
export function hookVerb(hook: string): string {
  if (/exec|bprm/.test(hook)) return "실행";
  if (/unlink|rmdir/.test(hook)) return "지우기";
  if (/chmod|setattr|setuid/.test(hook)) return "권한 바꾸기";
  if (/write|permission/.test(hook)) return "쓰기";
  if (/open/.test(hook)) return "열기";
  return "실행";
}

// 정책 제안 학습에서 사람이 승인해 올린 정책 (kube-chatops WF-06 이 runtime-guard-learned-<제안 번호>-block 으로 만든다)
const LEARNED = /^runtime-guard-learned-([a-f0-9]{12})-block$/;

/** 정책 이름의 뜻: 알려진 정책, 학습 제안으로 승인한 정책. 모르면 빈 글. */
export function policyMeaningOf(p: string): string {
  const m = LEARNED.exec(p);
  return m ? `학습 제안 ${m[1]} 로 승인한 차단` : (POLICY[p] ?? "");
}

export function policyText(policies: readonly string[] | null): string {
  return (policies ?? []).map((p) => (policyMeaningOf(p) ? `${p} (${policyMeaningOf(p)})` : p)).join(", ");
}

/** 막은 정책의 뜻 하나 (기록용 정책보다 차단 정책을 먼저). */
function policyMeaning(policies: readonly string[] | null): string {
  const ps = [...(policies ?? [])].sort((a, b) => Number(b.endsWith("-block")) - Number(a.endsWith("-block")));
  for (const p of ps) if (policyMeaningOf(p)) return policyMeaningOf(p);
  return ps[0] ?? "";
}

/** 격리 라벨을 붙인 도구를 사람이 읽는 말로. */
export function jailerText(by: string | undefined): string {
  if (!by) return "";
  if (by === "n8n") return "n8n 자동 대응 흐름 (보안 알림 → 격리 라벨)";
  if (by.startsWith("kubectl")) return `사람이 kubectl 로 직접 (${by})`;
  if (by === "kubescope") return "KubeScope 화면에서 사람이";
  return by;
}

/** 격리 버튼을 누른 사람을 짧게: 대화 도구 사용자 ID 는 @ID, KubeScope 채널에서 누른 것은 "KubeScope 사용자". */
export function personText(p: string): string {
  if (p.startsWith("kubescope:")) return "KubeScope 사용자";
  return p.startsWith("@") ? p : `@${p}`;
}

export const base = (s: string) => (s.split(" ")[0] ?? "").split("/").pop() ?? "";

/** 부모가 컨테이너 런타임이면 컨테이너 밖(kubectl exec 등)에서 들어온 실행이다. */
export const fromOutside = (parent: string) => /containerd-shim|runc|conmon|crio/.test(base(parent));

/** kubectl exec 가 셸을 고르려고 돌리는 시작 명령 (사람이 친 명령이 아니다). */
const isBootstrap = (e: SecurityEvent) => fromOutside(e.parent) && /^\/\S*sh\b/.test(e.process) && e.process.includes("exec bash");

/** 같은 명령을 잇달아 막은 것은 한 줄로 (몇 번, 처음~마지막). */
export function groupAttempts(events: readonly SecurityEvent[]): { first: SecurityEvent; count: number; from: number; to: number }[] {
  const out: { first: SecurityEvent; count: number; from: number; to: number }[] = [];
  for (const e of events) {
    const at = parseTime(e.at) ?? 0;
    const last = out[out.length - 1];
    if (last && last.first.process === e.process && last.first.action === e.action && last.first.parent === e.parent && last.first.target === e.target && (last.first.policies ?? []).join() === (e.policies ?? []).join()) {
      last.count += 1;
      last.to = at;
      continue;
    }
    out.push({ first: e, count: 1, from: at, to: at });
  }
  return out;
}

/** KubeScope 터미널의 감사 기록에서 온 명령 (보안 도구 없이도 남는다). */
export const fromTerminal = (e: SecurityEvent) => e.source === "kubescope";

/** 쿠버네티스 감사 로그에서 온 exec (KubeScope 밖: kubectl exec, 다른 도구). target 에 도구와 출발 IP 가 있다. */
export const fromAudit = (e: SecurityEvent) => e.source === "audit";

/** 부모는 짧게: 셸 시작 명령처럼 긴 것은 실행 파일 이름만. */
function parentText(parent: string, user?: string): string {
  if (!parent) return "";
  if (parent === "kubescope-terminal") return `KubeScope 터미널${user ? ` · ${user}` : ""} (감사 기록)`;
  if (parent === "k8s-exec" || parent === "k8s-attach") return `쿠버네티스 API ${parent.slice(4)}${user ? ` · ${user}` : ""} (감사 로그)`;
  if (fromOutside(parent)) return "컨테이너 밖에서 들어옴 (kubectl exec 등)";
  return `부모 ${parent.length > 40 ? base(parent) : parent}`;
}

const lines = (s: string, n: number) => s.split("\n").filter((l) => l.trim()).slice(0, n).join("\n");

/** 경과: 파드의 생성·격리·교체·삭제, Tetragon 이 잡은 실행 시도, 알림과 챗봇 글을 시각 순으로. */
export function buildTimeline(story: QuarantineStory, messages: readonly PodMessage[]): Entry[] {
  const out: Entry[] = [];
  for (const g of groupAttempts(story.security.events)) {
    const e = g.first;
    const a = ACTION[e.action] ?? { text: `Tetragon: ${e.action || "조치 모름"}`, tone: "attempt" as Tone };
    const falco = e.source === "falco";
    const blocked = e.action !== "EXEC" && !falco && e.target;
    out.push({
      key: `s-${g.from}-${e.process}-${e.target}`,
      at: g.from,
      until: g.count > 1 ? g.to : undefined,
      tone: a.tone,
      phase: "attack",
      title: blocked
        ? `${a.text} · ${base(e.target)} ${hookVerb(e.hook)}${g.count > 1 ? ` ${g.count}번` : ""}`
        : falco
          ? `Falco 경보 · ${(e.policies ?? [])[0] ?? ""}${e.user ? ` (${e.user})` : ""}${g.count > 1 ? ` · ${g.count}번` : ""}`
          : `${fromTerminal(e) ? "터미널에서 친 명령" : fromAudit(e) ? `파드에 exec · ${e.target}` : isBootstrap(e) ? "셸 접속" : a.text}${g.count > 1 ? ` · ${g.count}번` : ""}`,
      code: fromAudit(e)
        ? e.process
        : (blocked || falco) && e.target && e.target !== e.process.split(" ")[0] ? `${e.process} → ${e.target}` : e.process || e.target,
      meta: [e.action !== "EXEC" && !falco ? policyMeaning(e.policies) : "", parentText(e.parent, e.user), e.container ? `컨테이너 ${e.container}` : "", e.uid !== null ? `uid ${e.uid}` : ""].filter(Boolean).join(" · "),
    });
  }
  for (const m of messages) {
    const to = `/channels/${encodeURIComponent(m.channel)}`;
    const name = m.labels?.alertname ?? m.title;
    if (m.kind === "alert") {
      out.push({ key: `m-${m.id}`, at: parseTime(m.startsAt ?? m.createdAt) ?? 0, tone: "alert", phase: "response", title: `알림 · ${name}`, body: lines(m.body || m.title, 3), link: { label: `${m.channelName || "채널"}에서 보기`, to } });
      const end = parseTime(m.endsAt);
      if (m.status === "resolved" && end !== null) out.push({ key: `m-${m.id}-end`, at: end, tone: "done", phase: "end", title: `알림 멈춤 (조건이 그침) · ${name}` });
    } else {
      out.push({ key: `m-${m.id}`, at: parseTime(m.createdAt) ?? 0, tone: "bot", phase: "response", title: `챗봇 · ${m.title}`, body: lines(m.body ?? "", 8), link: { label: `${m.channelName || "채널"}에서 전체 보기`, to } });
    }
  }
  const q = story.quarantine;
  for (const l of story.life) {
    const at = parseTime(l.at) ?? 0;
    switch (l.kind) {
      case "created":
        out.push({ key: "l-created", at, tone: "pod", phase: "before", title: "파드 생성" });
        break;
      case "quarantined":
        // 사람이 격리 버튼으로 격리했으면 그 사람을 앞에 (도구는 meta 로)
        out.push({ key: "l-jail", at, tone: "jail", phase: "response", title: l.person ? `사람이 격리 (${personText(l.person)})` : l.by ? `파드 격리 · ${jailerText(l.by)}` : "파드 격리", meta: l.by ? `격리 라벨을 붙인 도구: ${l.by} (파드의 managedFields)` : undefined, body: `원래 라벨을 떼어 서비스·ReplicaSet 에서 빠지고, 네트워크 정책이 모든 통신을 막습니다. 파드는 증거로 남깁니다.${q.reason ? `\n근거: ${q.reason}` : ""}` });
        break;
      case "replaced":
        out.push({ key: "l-new", at, tone: "pod", phase: "response", title: `새 파드 기동${l.ref ? ` · ${l.ref.name}` : ""}`, meta: "ReplicaSet 이 격리된 파드 대신 띄움", ref: l.ref });
        break;
      case "restarted":
        out.push({
          key: "l-again",
          at,
          tone: "blocked",
          phase: "response",
          title: `격리 뒤 재시작 ${l.count ?? 0}번${l.waiting ? ` · 지금 ${l.waiting}` : ""}`,
          code: l.probe || undefined,
          meta: [l.reason ? `직전 종료 ${l.reason}${l.exitCode !== null && l.exitCode !== undefined ? ` (${l.exitCode})` : ""}` : "", l.unhealthy ? `상태 검사 실패 경고 ${l.unhealthy}회` : ""].filter(Boolean).join(" · ") || undefined,
          body: "격리는 파드를 그대로 두고 증거를 남기는 조치입니다. 재시작되면 메모리 속 흔적(실행 중이던 프로세스, 내려받은 파일)이 사라집니다. 상태 검사 실패라면 격리 정책이 검사를 막지 않는지 확인합니다.",
        });
        break;
      case "deleted":
        out.push({ key: "l-gone", at, tone: "done", phase: "end", title: l.by ? `격리된 파드 삭제 · ${l.by}` : "격리된 파드 삭제", meta: l.by ? undefined : "누가 지웠는지는 기록에 없습니다" });
        break;
      case "released":
        out.push({ key: "l-free", at, tone: "done", phase: "end", title: "격리 풀림 (격리 라벨이 빠짐)" });
        break;
    }
  }
  // 챗봇의 삭제 조치 글이 삭제보다 늦게 오지 않도록, 같은 시각이면 단계 순서를 지킨다
  const order: Record<Phase, number> = { before: 0, attack: 1, response: 2, end: 3 };
  return out.sort((a, b) => a.at - b.at || order[a.phase] - order[b.phase]);
}

/** 한눈에 보기의 한 항목. */
export interface Fact {
  label: string;
  value: string;
  tone?: "bad" | "warn" | "ok";
  code?: string[];
}

// 웹 앱·인터프리터: 이것이 셸을 띄우면 원격 명령 실행(웹셸, 명령 주입, 역직렬화)으로 본다
const WEB_PARENT = /^(python[\d.]*|node|java|php(-fpm[\d.]*)?|php-cgi|apache2|httpd|nginx|ruby|perl|uwsgi|gunicorn|uvicorn|dotnet)$/;
const SHELL = /^\/\S*\/(ba|da|z|a)?sh$/;

/** 들어온 길 (터미널·감사 로그·kubectl exec 가 아닐 때): 첫 실행의 부모가 무엇이었나. */
function entryText(e: SecurityEvent): string {
  const exe = e.process.split(" ")[0] ?? "";
  const parent = base(e.parent);
  const args = e.parent.split(" ").slice(1).join(" ");
  const who = `${parent}${args ? ` ${args.length > 30 ? `${args.slice(0, 30)}…` : args}` : ""}`;
  if (WEB_PARENT.test(parent) && SHELL.test(exe)) return `웹 앱(${who})이 셸을 띄움 · 원격 명령 실행으로 보임`;
  return `${parent} 가 프로그램을 실행`;
}

/** 무엇이 일어났는지 몇 줄로: 들어온 길, 막은 것, 안 막힌 명령, 대응 시간, 결과. */
export function facts(story: QuarantineStory, messages: readonly PodMessage[], span: (ms: number) => string): Fact[] {
  const ev = story.security.events;
  const out: Fact[] = [];
  const execs = ev.filter((e) => e.action === "EXEC");
  const term = execs.find(fromTerminal);
  const audit = execs.find(fromAudit);
  if (term) out.push({ label: "들어온 길", value: `KubeScope 터미널${term.user ? ` (${term.user})` : ""}`, tone: "warn" });
  else if (audit) out.push({ label: "들어온 길", value: `${audit.target}${audit.user ? ` (${audit.user})` : ""}`, tone: "warn" });
  else if (execs.some((e) => fromOutside(e.parent))) out.push({ label: "들어온 길", value: "컨테이너 밖에서 셸 접속 (kubectl exec 등)", tone: "warn" });
  else if (execs[0]?.parent) out.push({ label: "들어온 길", value: entryText(execs[0]), tone: "warn" });

  const blocked = ev.filter((e) => e.action === "SIGKILL" || e.action === "OVERRIDE");
  if (blocked.length > 0) {
    const byTarget = new Map<string, number>();
    // 막은 대상: 파일이면 경로(짧으면 그대로, /tmp/y 처럼 이름만으로는 알 수 없다), 실행이면 실행 파일 이름
    const what = (e: SecurityEvent) => (e.target ? (e.target.length <= 32 ? e.target : base(e.target)) : base(e.process));
    for (const e of blocked) byTarget.set(what(e), (byTarget.get(what(e)) ?? 0) + 1);
    out.push({ label: "Tetragon 이 막음", value: [...byTarget].map(([b, n]) => `${b} ${n}번`).join(", ") + ` · ${policyMeaning(blocked[0]?.policies ?? null)}`, tone: "bad" });
  }
  const typed = execs.filter((e) => !isBootstrap(e) && !/^\/\S*\/(ba|da|z)?sh$/.test(e.process));
  if (typed.length > 0) out.push({ label: "안 막힌 명령", value: `${typed.length}개 (기록만 됨)`, tone: "warn", code: [...new Set(typed.map((e) => e.process))].slice(0, 4) });
  if (story.security.state === "ok" && ev.length === 0) out.push({ label: "실행 기록", value: "이 시간대에 Tetragon 이벤트와 터미널 명령이 없습니다" });

  const start = parseTime(ev[0]?.at);
  const alert = messages.find((m) => m.kind === "alert");
  const jail = story.life.find((l) => l.kind === "quarantined");
  const steps: string[] = [];
  if (alert && start !== null) steps.push(`알림 ${span((parseTime(alert.startsAt ?? alert.createdAt) ?? start) - start)}`);
  if (jail && start !== null) steps.push(`격리 ${span((parseTime(jail.at) ?? start) - start)}`);
  if (steps.length > 0) out.push({ label: "대응 시간", value: `첫 실행부터 ${steps.join(", ")}` });

  if (jail?.person) out.push({ label: "격리한 쪽", value: `사람이 격리 (${personText(jail.person)})` });
  else if (jail?.by) out.push({ label: "격리한 쪽", value: jailerText(jail.by) });
  const again = story.life.find((l) => l.kind === "restarted");
  if (again) out.push({ label: "격리 뒤", value: `재시작 ${again.count ?? 0}번 — 메모리 속 증거가 사라졌습니다${again.unhealthy ? ` (상태 검사 실패 ${again.unhealthy}회)` : ""}`, tone: "bad" });

  const gone = story.life.find((l) => l.kind === "deleted" || l.kind === "released");
  if (gone && jail) out.push({ label: "결과", value: `${gone.kind === "deleted" ? "격리된 파드 삭제" : "격리 풀림"} (격리 ${span((parseTime(gone.at) ?? 0) - (parseTime(jail.at) ?? 0))})`, tone: "ok" });
  else if (jail) out.push({ label: "결과", value: "격리된 채 남아 있음 (조사 중)", tone: "bad" });
  return out;
}

/** 지난 시간을 짧게: 19초 뒤, 4분 뒤, 1시간 5분 뒤. */
export function after(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s}초 뒤`;
  const m = Math.round(s / 60);
  if (m < 60) return `${m}분 뒤`;
  const h = Math.floor(m / 60);
  return m % 60 ? `${h}시간 ${m % 60}분 뒤` : `${h}시간 뒤`;
}

/** 시각 옆의 짧은 차이: +5초, +1분, +40분 */
export function offset(ms: number): string {
  const s = Math.round(ms / 1000);
  if (s < 60) return `+${s}초`;
  const m = Math.round(s / 60);
  if (m < 60) return `+${m}분`;
  const h = Math.floor(m / 60);
  return m % 60 ? `+${h}시간 ${m % 60}분` : `+${h}시간`;
}

// Cilium 예약 identity: 파드가 아닌 상대가 무엇인지 (1 노드, 2·9·10 클러스터 밖, 4 상태 검사, 6 다른 노드, 7 API 서버, 8 인그레스)
const RESERVED: Record<number, string> = { 1: "노드", 4: "Cilium 상태 검사", 6: "다른 노드", 7: "kube-apiserver", 8: "인그레스" };
const WORLD_IDS = new Set([2, 9, 10]);
const PRIVATE = /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|127\.|169\.254\.|fc|fd|fe80:|::1$)/i;

/** 상대가 클러스터 밖인지: identity 가 world 거나, identity 를 모르면 사설 대역이 아닌 IP·DNS 이름. */
export function isWorld(p: FlowSummary["peer"]): boolean {
  if (p.pod || p.namespace) return false;
  if (p.identity) return WORLD_IDS.has(p.identity);
  if (p.names?.length) return true;
  return Boolean(p.ip) && !PRIVATE.test(p.ip ?? "");
}

/** 흐름 상대를 사람이 읽는 이름으로: 파드(네임스페이스), 예약 상대(노드 등), DNS 이름, IP. */
export function peerText(p: FlowSummary["peer"]): string {
  if (p.pod) return `${p.workload || p.pod} (${p.namespace ?? ""})`;
  if (p.identity && RESERVED[p.identity]) return `${RESERVED[p.identity]}${p.ip ? ` (${p.ip})` : ""}`;
  if (p.names?.length) return `${p.names[0]}${p.ip ? ` (${p.ip})` : ""}`;
  return p.ip || "알 수 없는 상대";
}

/** Hubble 흐름 묶음 → 경과 줄. 막힌 연결, 바깥으로 나간 연결, HTTP·DNS 요청만 넣는다 (같은 클러스터 안의 평범한 연결은 뺀다). */
export function flowEntries(items: readonly FlowSummary[], jailAt: number): Entry[] {
  const out: Entry[] = [];
  for (const f of items) {
    const at = parseTime(f.first) ?? 0;
    const until = parseTime(f.last) ?? at;
    const dropped = f.verdict === "dropped" || f.verdict === "error";
    const world = isWorld(f.peer);
    if (!dropped && !world && !f.http && !f.dns) continue;
    const dir = f.direction === "out" ? "→" : "←";
    const where = `${dir} ${peerText(f.peer)}${f.port ? `:${f.port}` : ""}`;
    const title = f.http
      ? `HTTP ${f.http.method ?? ""} ${f.direction === "in" ? "들어옴" : "나감"}${f.http.code ? ` → ${f.http.code}` : ""}`
      : f.dns
        ? `DNS 질의 ${f.dns.query}`
        : dropped
          ? `연결 막힘 ${where}`
          : `바깥으로 연결 ${where}`;
    out.push({
      key: `f-${at}-${out.length}`,
      at,
      until: f.count > 1 && until > at ? until : undefined,
      tone: dropped ? "blocked" : "attempt",
      phase: at >= jailAt ? "response" : "attack",
      title: f.count > 1 && !f.http ? `${title} · ${f.count}번` : title,
      code: f.http?.url || (f.dns?.ips?.length ? `${f.dns.query} → ${f.dns.ips.slice(0, 3).join(", ")}` : undefined),
      meta: [f.http || f.dns ? where : "", dropped ? `${f.reason ?? "막힘"}${f.deniedBy?.length ? ` · 정책 ${f.deniedBy.join(", ")}` : ""}` : "", f.protocol ?? "", "Hubble"].filter(Boolean).join(" · "),
    });
  }
  return out;
}
