import type { Proposal } from "../../api/types";

export type Stage = { key: "waiting" | "pr" | "applied" | "ignored" | "done"; text: string; tone: string };

const TONE = {
  waiting: "bg-st-degraded-soft text-st-degraded",
  pr: "bg-accent-soft text-accent",
  applied: "bg-st-healthy-soft text-st-healthy",
  ignored: "bg-raised text-ink-3",
  done: "bg-raised text-ink-2",
};

/**
 * 제안이 어디까지 왔는지. 챗봇이 라벨 state(waiting|pr|ignored)를 주면 그것을, 없으면 카드로 판단한다:
 * 버튼이 남아 있으면 결정 기다림, 카드에 "PR #n" 이 있으면 PR 올림, "무시" 가 있으면 무시함.
 * 번호를 이름에 담은 오브젝트가 클러스터에 있으면 적용됨이 가장 앞선다.
 */
export function stageOf(p: Proposal): Stage {
  if (p.applied.length > 0) return { key: "applied", text: "적용됨", tone: TONE.applied };
  const state = p.labels?.state ?? "";
  const pr = /PR #(\d+)/.exec(p.body ?? "")?.[1] ?? p.labels?.pr;
  if (state === "pr" || (!state && pr && !(p.actions?.length ?? 0))) return { key: "pr", text: pr ? `PR #${pr} 올림 · 머지 기다림` : "PR 올림 · 머지 기다림", tone: TONE.pr };
  if (state === "ignored" || (!state && /무시함/.test(p.body ?? "") && !(p.actions?.length ?? 0))) return { key: "ignored", text: "무시함", tone: TONE.ignored };
  if (state === "waiting" || (p.actions?.length ?? 0) > 0) return { key: "waiting", text: "결정 기다림", tone: TONE.waiting };
  return { key: "done", text: "처리됨", tone: TONE.done };
}

export const ORDER: Record<Stage["key"], number> = { waiting: 0, pr: 1, applied: 2, done: 3, ignored: 4 };

