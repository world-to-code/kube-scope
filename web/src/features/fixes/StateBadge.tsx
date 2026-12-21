import type { Fix } from "../../api/types";
import { HUMAN_TURN } from "./fixFlow";

// 상태 색: 끝나고 잘 된 것, 실패·막힌 것, 사람을 기다리는 것, 진행 중인 것
const GOOD = new Set(["merged", "applied", "verified"]);
const BAD = new Set(["failed", "blocked", "rejected", "checks_failed", "error", "not_improved"]);

function tone(f: Pick<Fix, "state" | "terminal">): string {
  if (BAD.has(f.state)) return "bg-st-error-soft text-st-error";
  if (GOOD.has(f.state)) return "bg-st-healthy-soft text-st-healthy";
  if (HUMAN_TURN.has(f.state) || f.state === "needs_review") return "bg-st-degraded-soft text-st-degraded";
  if (f.terminal) return "bg-raised text-ink-2";
  return "bg-accent-soft text-accent";
}

/** fit: 좁은 칸에서는 칸 너비에서 자르고 전체는 title 로 */
export function StateBadge({ fix, fit = false }: { fix: Pick<Fix, "state" | "label" | "terminal">; fit?: boolean }) {
  const text = fix.label || fix.state;
  return fit ? (
    <span title={text} className={`inline-block h-6 max-w-full truncate rounded px-2 text-xs leading-6 font-bold ${tone(fix)}`}>
      {text}
    </span>
  ) : (
    <span className={`inline-flex h-6 shrink-0 items-center rounded px-2 text-xs font-bold whitespace-nowrap ${tone(fix)}`}>{text}</span>
  );
}
