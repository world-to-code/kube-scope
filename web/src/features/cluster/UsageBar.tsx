import { USAGE_WARN, bytesText, coresText } from "../../lib/resourceTable";

/** 지금 사용량 / 할당 가능 을 막대로. 값은 하나(사용)라 색도 하나, 85% 넘으면 주의 색과 "높음" 글로 함께 알린다. */
export function UsageBar({ metric, used, capacity }: { metric: "cpu" | "memory"; used: number | undefined; capacity: number | null }) {
  const label = metric === "cpu" ? "CPU" : "메모리";
  const fmt = metric === "cpu" ? (n: number) => `${coresText(n)}코어` : bytesText;
  if (used === undefined || capacity === null || capacity <= 0) {
    return (
      <div className="grid grid-cols-[56px_minmax(0,1fr)_auto] items-center gap-3 text-sm">
        <span className="font-semibold text-ink-2">{label}</span>
        <span className="h-2 rounded-full bg-raised" />
        <span className="text-xs text-ink-3">값 없음</span>
      </div>
    );
  }
  const ratio = Math.min(1, Math.max(0, used / capacity));
  const high = ratio >= USAGE_WARN;
  const pct = Math.round((used / capacity) * 100);
  const text = `${label} 사용 ${fmt(used)} / 할당 가능 ${fmt(capacity)}, ${pct}%${high ? ", 높음" : ""}`;
  return (
    <div role="img" aria-label={text} title={text} className="grid grid-cols-[56px_minmax(0,1fr)_auto] items-center gap-3 text-sm">
      <span className="font-semibold text-ink-2">{label}</span>
      <span className="h-2 overflow-hidden rounded-full bg-raised">
        <span className="block h-full rounded-full" style={{ width: `${Math.max(ratio * 100, 1)}%`, background: high ? "var(--st-degraded)" : "var(--chart)" }} />
      </span>
      <span className="tnum text-xs whitespace-nowrap text-ink-3">
        <b className={`text-sm ${high ? "text-st-degraded" : "text-ink"}`}>{`${pct}%`}</b>
        {` · ${fmt(used)} / ${fmt(capacity)}`}
        {high ? <span className="ml-1 font-semibold text-st-degraded">높음</span> : null}
      </span>
    </div>
  );
}
