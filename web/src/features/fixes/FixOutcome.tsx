import type { Fix } from "../../api/types";
import { useNow } from "../../lib/clock";
import { formatFull, formatRelative, parseTime } from "../../lib/time";
import { outcomeOf } from "./fixFlow";

const LOOK = {
  ok: { box: "border-st-healthy/50 bg-st-healthy-soft", title: "text-st-healthy", text: "반영 뒤 나아졌습니다" },
  bad: { box: "border-st-degraded/50 bg-st-degraded-soft", title: "text-st-degraded", text: "반영했지만 나아지지 않았습니다" },
  pending: { box: "border-line bg-surface", title: "text-ink", text: "반영 뒤 나아졌는지 보는 중입니다" },
} as const;

/** 반영 확인 결과: 나아졌는지, 무엇을 기준으로 어떤 값이 나왔는지. 반영 전이면 그리지 않는다. */
export function FixOutcome({ fix }: { fix: Fix }) {
  const now = useNow();
  const o = outcomeOf(fix, parseTime);
  if (!o) return null;
  const look = LOOK[o.verdict];
  const at = o.verdict === "pending" ? o.since : o.at;
  return (
    <section aria-label="반영 결과" className={`flex flex-col gap-1.5 rounded-lg border px-4 py-3 ${look.box}`}>
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <h3 className={`text-base font-bold ${look.title}`}>{look.text}</h3>
        {at != null ? (
          <span className="text-xs text-ink-3" title={formatFull(at)}>
            {o.verdict === "pending" ? `${formatRelative(at, now)}부터` : `${formatRelative(at, now)} 판정`}
          </span>
        ) : null}
      </div>
      {o.verdict === "pending" ? (
        <p className="text-sm text-ink-2">
          반영이 끝난 뒤 기준 지표를 한 창 동안 지켜본 다음 판정합니다.
        </p>
      ) : o.line ? (
        <p className="text-sm text-ink">
          <span className="font-bold">판정</span> <span className="tnum">{o.line}</span>
        </p>
      ) : null}
    </section>
  );
}
