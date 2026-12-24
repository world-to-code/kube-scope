import { USAGE_WARN, bytesText, coresText } from "../../lib/resourceTable";

/** 지금 사용량 / 할당 가능 을 막대로. 값은 하나(사용)라 색도 하나, 85% 넘으면 주의 색과 "높음" 글로 함께 알린다. */
/** 노드 막대 하나: 사용(metrics-server) 이나 예약(요청 합)을 할당 가능량에 견준다. 85% 넘으면 호박색. */
export function UsageBar({ metric, used, capacity, verb = "사용", partial = false }: { metric: "cpu" | "memory" | "pods"; used: number | undefined; capacity: number | null; verb?: "사용" | "예약"; partial?: boolean }) {
  const label = metric === "cpu" ? "CPU" : metric === "memory" ? "메모리" : "Pod 자리";
  const fmt = metric === "cpu" ? (n: number) => `${coresText(n)}코어` : metric === "memory" ? bytesText : (n: number) => `${n}개`;
  if (used === undefined || capacity === null || capacity <= 0) {
    return (
      <div className="grid grid-cols-[64px_minmax(0,1fr)_auto] items-center gap-3 text-sm">
        <span className="font-semibold text-ink-2">{label}</span>
        <span className="h-2 rounded-full bg-raised" />
        <span className="text-xs text-ink-3">값 없음</span>
      </div>
    );
  }
  const ratio = Math.min(1, Math.max(0, used / capacity));
  const high = ratio >= USAGE_WARN;
  const pct = Math.round((used / capacity) * 100);
  const text = `${label} ${verb} ${fmt(used)} / 할당 가능 ${fmt(capacity)}, ${pct}%${high ? ", 높음" : ""}${partial ? " (볼 수 없는 Pod 가 있어 더 클 수 있음)" : ""}`;
  return (
    <div role="img" aria-label={text} title={text} className="grid grid-cols-[64px_minmax(0,1fr)_auto] items-center gap-3 text-sm">
      <span className="font-semibold text-ink-2">{label}</span>
      <span className="h-2 overflow-hidden rounded-full bg-raised">
        <span className="block h-full rounded-full" style={{ width: `${Math.max(ratio * 100, 1)}%`, background: high ? "var(--st-degraded)" : "var(--chart)" }} />
      </span>
      <span className="tnum text-xs whitespace-nowrap text-ink-3">
        <b className={`text-sm ${high ? "text-st-degraded" : "text-ink"}`}>{`${pct}%`}</b>
        {` · ${partial ? "≥ " : ""}${fmt(used)} / ${fmt(capacity)}`}
        {high ? <span className="ml-1 font-semibold text-st-degraded">높음</span> : null}
      </span>
    </div>
  );
}
