import type { Fix, PullFile, PullReview, PullStatus } from "../../api/types";

// 수정안이 지나는 단계. 상태 이름은 챗봇(kube-chatops)이 보내는 것이다. 모르는 상태면 단계를 그리지 않는다.
export const STAGES = [
  { key: "make", label: "만들기", states: ["queued", "locating", "writing"] },
  { key: "check", label: "검사", states: ["checking", "waiting_ci"] },
  { key: "decide", label: "결정", states: ["ready", "file_changed"] },
  { key: "review", label: "PR 검토", states: ["pr_open"] },
  {
    key: "ship",
    label: "반영",
    states: ["merged", "building", "deploying", "rolling_out"],
  },
  {
    key: "verify",
    label: "확인",
    states: [
      "verifying",
      "analyzing",
      "not_improved",
      "reverting",
      "verified",
      "reverted",
      "reworked",
    ],
  },
] as const;

/** 단계 밖에서 끝난 상태 (그 전까지 간 단계에서 멈췄다) */
const STOPPED = new Set([
  "failed",
  "discarded",
  "not_target",
  "stopped",
  "expired",
]);

export function stageOf(state: string): number {
  return STAGES.findIndex((s) =>
    (s.states as readonly string[]).includes(state),
  );
}

export type Progress = { at: number; stopped: boolean; done: boolean } | null;

/** 지금 단계. 단계 밖에서 끝났으면 기록에서 마지막으로 간 단계에서 멈춘 것으로 본다. */
export function progressOf(f: Pick<Fix, "state" | "history">): Progress {
  const i = stageOf(f.state);
  if (i >= 0)
    return {
      at: i,
      stopped: false,
      done:
        f.state === "verified" ||
        f.state === "reverted" ||
        f.state === "reworked",
    };
  if (!STOPPED.has(f.state)) return null;
  let last = 0;
  for (const h of f.history)
    last = Math.max(last, stageOf(h.from ?? ""), stageOf(h.to ?? ""));
  return { at: last, stopped: true, done: false };
}

/** 사람이 정할 차례인 상태: PR 을 올릴지, 다시 만들지, PR 을 병합할지, 되돌릴지 */
export const HUMAN_TURN = new Set([
  "ready",
  "file_changed",
  "pr_open",
  "not_improved",
]);

/** 지금 할 일 한 문장. 버튼이 있는 상태는 버튼이 무엇을 하는지까지. */
export function nextStep(f: Pick<Fix, "state" | "terminal" | "pr">): string {
  switch (f.state) {
    case "queued":
    case "locating":
    case "writing":
      return "챗봇이 고칠 파일을 찾아 수정안을 쓰고 있습니다. 끝나면 바뀌는 줄이 보입니다.";
    case "checking":
    case "waiting_ci":
      return "수정안을 검사하고 있습니다. 통과하면 PR 을 올릴 수 있고, 그 전에 버릴 수도 있습니다.";
    case "ready":
      return "PR 을 올릴지 정해 주세요. 올리면 그 파일이 그 사이 바뀌지 않았는지 다시 보고 PR 을 엽니다. 병합은 저장소에서 사람이 합니다.";
    case "file_changed":
      return "수정안을 만든 뒤 그 파일이 바뀌었습니다. 바뀐 파일로 다시 만들거나 버리세요.";
    case "pr_open":
      return f.pr
        ? `PR #${f.pr} 을 저장소에서 검토하고 병합하세요. 병합하면 반영과 확인을 이어서 봅니다.`
        : "PR 을 올리고 있습니다.";
    case "merged":
    case "building":
    case "deploying":
    case "rolling_out":
      return "병합한 변경이 클러스터에 반영되기를 기다리고 있습니다.";
    case "verifying":
      return "반영한 뒤 문제가 나아졌는지 지켜보고 있습니다.";
    case "analyzing":
      return "반영했지만 나아지지 않아, 지표 전후와 이벤트·로그로 원인을 분석하고 있습니다.";
    case "not_improved":
      return "반영했지만 나아지지 않았습니다. 그 뒤로 나아졌다면 다시 확인하고, 아니면 원인 분석을 보고 다시 고칠지, 되돌릴지, 버릴지 정해 주세요. 다시 고쳐도 PR 전에 한 번 더 묻습니다.";
    case "reworked":
      return "원인 분석을 바탕으로 새 수정안을 만들어 이어 갑니다.";
    case "reverting":
      return "되돌리기 PR 의 병합을 기다리고 있습니다.";
    case "verified":
      return "반영한 뒤 나아진 것을 확인했습니다.";
    default:
      return f.terminal ? "끝난 수정안입니다." : "챗봇이 진행하고 있습니다.";
  }
}

/** diff 의 더한 줄·뺀 줄 수 */
export function diffStat(diff: string): { add: number; del: number } {
  let add = 0;
  let del = 0;
  for (const l of diff.split("\n")) {
    if (l.startsWith("+") && !l.startsWith("+++")) add++;
    else if (l.startsWith("-") && !l.startsWith("---")) del++;
  }
  return { add, del };
}

const HUNK = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/;

export type DiffRow = {
  l: string;
  kind: "head" | "add" | "del" | "same";
  o: string;
  n: string;
};

/** diff 를 줄로 나눈다. @@ 머리가 있으면 원래(o)·새(n) 줄 번호를 붙인다. */
export function diffRows(diff: string): DiffRow[] {
  let oldNo = 0;
  let newNo = 0;
  return diff.split("\n").map((l): DiffRow => {
    const h = HUNK.exec(l);
    if (h) {
      oldNo = Number(h[1]);
      newNo = Number(h[2]);
      return { l, kind: "head", o: "", n: "" };
    }
    if (l.startsWith("+++") || l.startsWith("---"))
      return { l, kind: "head", o: "", n: "" };
    const on = oldNo > 0 || newNo > 0;
    if (l.startsWith("+"))
      return { l, kind: "add", o: "", n: on ? String(newNo++) : "" };
    if (l.startsWith("-"))
      return { l, kind: "del", o: on ? String(oldNo++) : "", n: "" };
    return {
      l,
      kind: "same",
      o: on ? String(oldNo++) : "",
      n: on ? String(newNo++) : "",
    };
  });
}

/** PR 의 바뀐 줄 합 */
export function filesStat(files: readonly PullFile[]): {
  add: number;
  del: number;
} {
  return files.reduce(
    (a, f) => ({ add: a.add + f.additions, del: a.del + f.deletions }),
    { add: 0, del: 0 },
  );
}

/** 바뀐 파일 탭의 숫자: PR 이 있으면 PR 의 것(파일 수와 줄), 없으면 초안의 것. */
export function filesBadge(
  fix: Pick<Fix, "diff">,
  review: PullReview | null,
): string | undefined {
  if (review) {
    const s = filesStat(review.files);
    return `${review.files.length} · +${s.add} −${s.del}`;
  }
  if (!fix.diff) return undefined;
  const s = diffStat(fix.diff);
  return `+${s.add} −${s.del}`;
}

/**
 * 저장소에 쓸 GitHub App: 저장소 주인의 앱을 먼저 고른다 (개인 계정의 앱은 조직 저장소에 설치할 수 없다).
 * 주인이 같은 앱이 없으면 이을 수 있는 앱이 하나뿐일 때만 그 앱을 쓴다.
 */
export function appForRepo<T extends { owner: string; ready: boolean }>(
  apps: readonly T[],
  repo: string,
): T | undefined {
  const owner = repo.split("/")[0]?.toLowerCase() ?? "";
  const same = apps.find((a) => a.owner.toLowerCase() === owner);
  if (same) return same;
  const ready = apps.filter((a) => a.ready);
  return ready.length === 1 ? ready[0] : undefined;
}

/** 챗봇이 보내는 상태 이름을 사람이 읽는 말로. 모르는 이름은 그대로. */
export const STATE_TEXT: Record<string, string> = {
  queued: "만들기 시작",
  locating: "고칠 곳 찾기",
  writing: "수정안 쓰기",
  checking: "검사",
  waiting_ci: "저장소 CI 기다림",
  ready: "준비됨",
  file_changed: "그 사이 파일이 바뀜",
  pr_open: "PR 올림",
  merged: "병합됨",
  building: "이미지 만들기",
  deploying: "배포 반영 기다림",
  rolling_out: "파드 바꿔 띄우기",
  verifying: "반영 확인 시작",
  analyzing: "원인 분석",
  not_improved: "나아지지 않음",
  reverting: "되돌리기 PR 올림",
  verified: "나아짐",
  reverted: "되돌림",
  reworked: "다시 고침",
  failed: "실패",
  discarded: "버림",
  not_target: "고칠 대상 아님",
  stopped: "멈춤",
  expired: "시간이 지나 끝냄",
};

export const stateText = (s: string): string => STATE_TEXT[s] ?? s;

/** 기록에서 따로 보일 단계 (사람이 누른 것과 결과). 나머지는 저절로 지나간 단계로 접는다. */
const KEY_STATES = new Set([
  "ready",
  "file_changed",
  "pr_open",
  "merged",
  "verified",
  "not_improved",
  "reverting",
  "reverted",
  "reworked",
  "failed",
  "discarded",
  "not_target",
  "stopped",
  "expired",
]);

export function isKeyStep(s: { to: string; by?: string }): boolean {
  return Boolean(s.by) || KEY_STATES.has(s.to);
}

export type Outcome =
  | { verdict: "pending"; since: number | null }
  | { verdict: "ok" | "bad"; at: number | null; line?: string }
  | null;

/**
 * 반영 확인 결과. 판정 줄(예: "15분 동안 최댓값 0 (기준 < 1)")은 확인이 끝난 단계(→ verified, → analyzing)의 메모에 있다.
 * 반영 전이면 null.
 */
export function outcomeOf(
  f: Pick<Fix, "state" | "history">,
  parse: (s: string) => number | null,
): Outcome {
  const steps = f.history;
  let judged: {
    verdict: "ok" | "bad";
    at: number | null;
    line?: string;
  } | null = null;
  let since: { at: number | null } | null = null;
  for (const s of steps) {
    if (s.to === "verifying") {
      since = { at: parse(s.at) };
      judged = null;
    } else if (
      s.from === "verifying" &&
      (s.to === "verified" || s.to === "analyzing")
    ) {
      judged = {
        verdict: s.to === "verified" ? "ok" : "bad",
        at: parse(s.at),
        line: s.note,
      };
    }
  }
  if (f.state === "verifying")
    return { verdict: "pending", since: since?.at ?? null };
  if (judged) return judged;
  if (f.state === "verified") return { verdict: "ok", at: null };
  if (f.state === "not_improved" || f.state === "analyzing")
    return { verdict: "bad", at: null };
  return null;
}

/** 조사 도구 이름을 사람이 읽는 출처로 (k8s__get_events → 쿠버네티스 이벤트) */
const SOURCE: [RegExp, string][] = [
  [/event/, "이벤트"],
  [/^loki__|log/, "로그"],
  [/^prometheus__|metric/, "지표"],
  [/^tempo__|trace/, "추적"],
  [/change/, "변경"],
  [/^argocd__|rollout|deploy/, "배포"],
  [/^k8s__/, "쿠버네티스"],
];
export function sourceLabel(s: string): string {
  return SOURCE.find(([re]) => re.test(s))?.[1] ?? s;
}

/** 검사 하나의 상태: 통과 · 실패 · 도는 중 · 기다림(건너뜀 포함) */
export type Tone = "ok" | "bad" | "run" | "wait";

/** 같은 이름의 검사가 여러 번(push · pull_request) 돌면 하나로: 도는 중 > 실패 > 통과 */
export function uniqueChecks(
  checks: PullStatus["checks"],
): { name: string; url: string; tone: Tone; label: string }[] {
  const rank: Record<Tone, number> = { run: 3, bad: 2, ok: 1, wait: 0 };
  const by = new Map<
    string,
    { name: string; url: string; tone: Tone; label: string }
  >();
  for (const c of checks) {
    const done = c.status === "completed";
    const tone: Tone = !done
      ? "run"
      : c.conclusion === "success"
        ? "ok"
        : ["skipped", "neutral", "cancelled"].includes(c.conclusion)
          ? "wait"
          : "bad";
    const label = !done
      ? "도는 중"
      : tone === "ok"
        ? "통과"
        : tone === "wait"
          ? c.conclusion === "cancelled"
            ? "취소"
            : "건너뜀"
          : "실패";
    const prev = by.get(c.name);
    if (!prev || rank[tone] > rank[prev.tone])
      by.set(c.name, {
        name: c.name,
        url: c.url || prev?.url || "",
        tone,
        label,
      });
  }
  return [...by.values()].sort(
    (a, b) => rank[b.tone] - rank[a.tone] || a.name.localeCompare(b.name),
  );
}

const UNIT: Record<string, string> = { s: "초", m: "분", h: "시간", d: "일" };
/** 지표 창(15m, 1h30m)을 사람이 읽는 말로. 모르는 꼴은 그대로. */
export function windowText(w: string): string {
  if (!/^(\d+[smhd])+$/.test(w)) return w;
  return w.replace(/(\d+)([smhd])/g, (_, n: string, u: string) => `${n}${UNIT[u] ?? u} `).trim();
}

/** "준비됨 · PR 을 올릴지 정해 주세요" 를 상태와 할 일로 나눈다 */
export function splitLabel(label: string): [string, string] {
  const i = label.indexOf(" · ");
  return i < 0 ? [label, ""] : [label.slice(0, i), label.slice(i + 3)];
}
