import type { Fix } from "../../api/types";
import { HUMAN_TURN, splitLabel } from "./fixFlow";

// 상태 색: 끝나고 잘 된 것, 실패·막힌 것, 사람을 기다리는 것, 진행 중인 것
const GOOD = new Set(["merged", "applied", "verified"]);
const BAD = new Set(["failed", "blocked", "rejected", "checks_failed", "error", "not_improved"]);

function tone(f: Pick<Fix, "state" | "terminal">): [string, string] {
  if (BAD.has(f.state)) return ["bg-st-error-soft text-st-error", "bg-st-error"];
  if (GOOD.has(f.state)) return ["bg-st-healthy-soft text-st-healthy", "bg-st-healthy"];
  if (HUMAN_TURN.has(f.state) || f.state === "needs_review") return ["bg-st-degraded-soft text-st-degraded", "bg-st-degraded"];
  if (f.terminal) return ["bg-raised text-ink-2", "bg-ink-3"];
  return ["bg-accent-soft text-accent", "bg-accent"];
}

/** fit: 좁은 칸에서는 상태만 배지로, 할 일은 그 아래 글로 줄을 바꿔 다 보여 준다 */
export function StateBadge({ fix, fit = false }: { fix: Pick<Fix, "state" | "label" | "terminal">; fit?: boolean }) {
  const text = fix.label || fix.state;
  const [box, dot] = tone(fix);
  const [head, tail] = fit ? splitLabel(text) : [text, ""];
  const badge = (
    <span className={`inline-flex h-6 items-center gap-1.5 rounded-full px-2 text-xs font-bold ${fit ? "max-w-full min-w-0" : "shrink-0 whitespace-nowrap"} ${box}`}>
      <span aria-hidden className={`h-1.5 w-1.5 shrink-0 rounded-full ${dot}`} />
      <span className={fit ? "truncate" : ""}>{head}</span>
    </span>
  );
  if (!tail) return badge;
  return (
    <span className="flex min-w-0 flex-col items-start gap-1">
      {badge}
      <span className="text-xs break-keep text-ink-2">{tail}</span>
    </span>
  );
}
