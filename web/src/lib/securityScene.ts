// 재연의 "보안 장면": 격리된 파드 하나의 침입 → 차단 → 탐지 → 격리 → 교체를, 재연 단계에서 다시 짠다.
// 화면은 이 결과만 보고 그린다. 시각은 모두 실제 기록이며, 모르는 것(경보가 울린 정확한 시각 등)은 만들지 않는다.
import type { ResourceRef, StoryMember, StoryResponse, StoryStep } from "../api/types";
import { parseTime } from "./time";

/** 공격이 들어온 길. 같은 파드 안의 실행이라도 부모 프로세스로 가른다. */
export type Entry =
  /** kubectl exec -it 같은 대화형 터미널 (부모가 컨테이너 런타임, TERM 을 넘긴다) */
  | "terminal"
  /** 컨테이너 밖에서 들어온 단발 명령 (kubectl exec 명령, probe 등) */
  | "exec"
  /** 웹 서버·앱 프로세스가 셸을 띄움: 웹셸, 명령 주입 같은 취약점 */
  | "web"
  /** 임시 디렉터리에서 내려받은 파일을 실행 */
  | "dropper"
  | "unknown";

export type Outcome =
  /** 프로세스를 죽여 막음 */
  | "blocked"
  /** 호출을 거부해 막음 (파일 쓰기 등) */
  | "denied"
  /** 정책이 기록만 했고 실행은 됐다 */
  | "logged"
  /** 정책에 걸리지 않은 실행 */
  | "ran";

export interface TheaterLine {
  at: number;
  /** 같은 시도를 잇달아 했으면 마지막 시각 */
  until: number | null;
  count: number;
  /** 사람이 친 것처럼 보일 명령줄 */
  command: string;
  outcome: Outcome;
  /** 막거나 기록한 대상 (/usr/bin/su, /var/www/html/index.php …) */
  target: string;
  verb: string;
  policies: string[];
}

export interface Episode {
  pod: ResourceRef;
  entry: Entry;
  /** 셸을 띄운 프로세스 (웹이면 apache2, python3 …) */
  launcher: string;
  user: string;
  start: number;
  firstAlarm: number | null;
  jailAt: number;
  /** 격리 이벤트의 문장에서 읽은 경보 이름 (DemoCompromiseBlocked) */
  alert: string | null;
  jailer: string;
  lines: TheaterLine[];
  replacement: { name: string; at: number } | null;
  /** 장면을 보여 줄 구간 */
  from: number;
  to: number;
}

export type Phase = "intrude" | "respond";

const base = (p: string) => (p.split(" ")[0] ?? "").split("/").pop() ?? "";
const RUNTIME = /containerd-shim|runc|conmon|crio/;
const WEB = /^(apache2|httpd|nginx|php-fpm.*|php|python[0-9.]*|node|java|ruby|perl|gunicorn|uwsgi|uvicorn|flask|tomcat.*)$/;
const SHELL = /^(ba|da|z|a)?sh$/;
// 웹 서버가 명령을 띄울 때 사이에 끼는 도우미 (Java Runtime.exec 는 jspawnhelper 가 대신 exec 한다)
const SPAWN_HELPER = /^jspawnhelper$/;

function verbOf(hook: string | undefined): string {
  const h = hook ?? "";
  if (/unlink|rmdir/.test(h)) return "지우기";
  if (/chmod|setattr|setuid/.test(h)) return "권한 바꾸기";
  if (/write|permission/.test(h)) return "쓰기";
  if (/open/.test(h)) return "열기";
  return "실행";
}

/** 들어온 길: 첫 셸의 부모로 가른다. */
export function entryOf(sec: readonly StoryStep[]): { entry: Entry; launcher: string } {
  // 런타임이 띄운 대화형이 아닌 셸은 컨테이너의 시작 명령일 수도 있다: 다른 길이 없을 때만 exec 로 본다.
  let fallback: { entry: Entry; launcher: string } = { entry: "unknown", launcher: "" };
  for (const s of sec) {
    if (s.reason !== "EXEC") continue;
    const bin = base(s.message ?? "");
    const parent = base(s.parent ?? "");
    if (RUNTIME.test(parent)) {
      if (/TERM=/.test(s.message ?? "")) return { entry: "terminal", launcher: "kubectl exec" };
      if (SHELL.test(bin) && fallback.entry === "unknown") fallback = { entry: "exec", launcher: "kubectl exec" };
      continue;
    }
    if (WEB.test(parent) && (SHELL.test(bin) || SPAWN_HELPER.test(bin))) return { entry: "web", launcher: parent };
    if (/^\/(tmp|dev\/shm|var\/tmp)\//.test(s.message ?? "")) return { entry: "dropper", launcher: parent || "?" };
  }
  for (const s of sec) {
    const t = s.target ?? "";
    // 웹 서버 프로세스가 직접 임시 경로의 파일을 실행: 웹으로 올린 파일을 웹 요청으로 실행한 것
    if (/^\/(tmp|dev\/shm|var\/tmp)\//.test(t)) return { entry: WEB.test(base(s.message ?? "")) ? "web" : "dropper", launcher: base(s.message ?? "") };
    if (WEB.test(base(s.message ?? ""))) return { entry: "web", launcher: base(s.message ?? "") };
  }
  return fallback;
}

function outcomeOf(s: StoryStep): Outcome {
  if (s.reason === "SIGKILL") return "blocked";
  if (s.reason === "OVERRIDE") return "denied";
  if (s.reason === "POST") return "logged";
  return "ran";
}

/** 막힌 시도는 "su" 처럼 사람이 친 명령으로, 실행은 명령줄 그대로. */
function commandOf(s: StoryStep): string {
  const msg = s.message ?? "";
  if (s.reason === "EXEC") return msg.replace(/^\/usr\/(local\/)?s?bin\/|^\/s?bin\//, "");
  const verb = verbOf(s.hook);
  if (s.target && verb === "실행") return base(s.target);
  return msg.replace(/^\/usr\/(local\/)?s?bin\/|^\/s?bin\//, "");
}

/** 셸의 사용자. Tetragon 의 uid 로 (0 은 root). */
function userOf(sec: readonly StoryStep[]): string {
  const uid = sec.find((s) => s.userId !== undefined && s.userId !== null)?.userId;
  if (uid === undefined || uid === null) return "?";
  return uid === 0 ? "root" : `uid ${uid}`;
}

/** 이 재연에서 격리된 파드마다 하나씩. 격리가 없으면 빈 목록. */
export function securityEpisodes(story: Pick<StoryResponse, "members" | "steps">): Episode[] {
  const out: Episode[] = [];
  for (const jail of story.steps) {
    if (jail.type !== "event" || jail.reason !== "Quarantined") continue;
    const jailAt = parseTime(jail.at);
    if (jailAt === null) continue;
    const sec = story.steps.filter((s) => s.type === "security" && s.object.uid === jail.object.uid);
    // 셸 접속 같은 앞부분은 보여 주되, 컨테이너 시작 때의 실행(부모가 런타임이고 대화형이 아닌 것)은 뺀다.
    const shown = sec.filter((s) => !(s.reason === "EXEC" && RUNTIME.test(base(s.parent ?? "")) && !/TERM=/.test(s.message ?? "")));
    const { entry, launcher } = entryOf(sec);
    const lines: TheaterLine[] = shown
      .filter((s) => !(s.reason === "EXEC" && RUNTIME.test(base(s.parent ?? "")))) // 접속 자체는 터미널 제목이 된다
      .map((s) => ({
        at: parseTime(s.at) ?? jailAt,
        until: s.until ? parseTime(s.until) : null,
        count: s.count ?? 1,
        command: commandOf(s),
        outcome: outcomeOf(s),
        target: s.target ?? "",
        verb: verbOf(s.hook),
        policies: s.policies ?? [],
      }));
    const times = shown.map((s) => parseTime(s.at) ?? jailAt);
    const start = times.length > 0 ? Math.min(...times) : jailAt - 5_000;
    const alarms = lines.filter((l) => l.outcome !== "ran").map((l) => l.at);
    const next = story.members.find(
      (m: StoryMember) => m.kind === "Pod" && m.uid !== jail.object.uid && m.createdAt !== null && Math.abs((parseTime(m.createdAt) ?? 0) - jailAt) < 2 * 60_000,
    );
    out.push({
      pod: jail.object,
      entry,
      launcher,
      user: userOf(sec),
      start,
      firstAlarm: alarms.length > 0 ? Math.min(...alarms) : null,
      jailAt,
      alert: /\(([A-Za-z][\w-]*)\)/.exec(jail.message ?? "")?.[1] ?? null,
      jailer: jail.source.replace(/ \(격리 라벨\)$/, ""),
      lines,
      replacement: next ? { name: next.name, at: parseTime(next.createdAt) ?? jailAt } : null,
      from: start - 3_000,
      to: jailAt + 60_000,
    });
  }
  return out;
}

/** 커서가 장면 안에 있으면 그 장면과 단계. 침입은 격리 전까지, 그 뒤는 탐지·대응. */
export function episodeAt(eps: readonly Episode[], t: number): { ep: Episode; phase: Phase } | null {
  const ep = eps.find((e) => t >= e.from && t <= e.to);
  if (!ep) return null;
  return { ep, phase: t < ep.jailAt ? "intrude" : "respond" };
}

/** 커서까지 보인 줄과, 잇단 시도면 그때까지의 횟수. */
export function linesAt(ep: Episode, t: number): Array<TheaterLine & { shownCount: number }> {
  return ep.lines
    .filter((l) => l.at <= t)
    .map((l) => {
      if (l.count <= 1 || l.until === null || l.until <= l.at) return { ...l, shownCount: l.count };
      const frac = Math.min(1, Math.max(0, (t - l.at) / (l.until - l.at)));
      return { ...l, shownCount: Math.max(1, Math.round(1 + frac * (l.count - 1))) };
    });
}
