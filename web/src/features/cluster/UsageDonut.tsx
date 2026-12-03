import { USAGE_WARN, bytesText, coresText } from "../../lib/resourceTable";

/** 지금 사용량 / 할당 가능 을 도넛으로. 한 가지 값(사용)과 나머지(여유)뿐이라 색은 하나, 많이 쓰면 주의 색과 글로 함께 알린다. */
export function UsageDonut({ metric, used, capacity }: { metric: "cpu" | "memory"; used: number | undefined; capacity: number | null }) {
  const label = metric === "cpu" ? "CPU" : "메모리";
  const fmt = metric === "cpu" ? (n: number) => `${coresText(n)}코어` : bytesText;
  if (used === undefined || capacity === null || capacity <= 0) {
    return (
      <figure className="flex flex-col items-center gap-1 text-center">
        <div className="flex size-24 items-center justify-center rounded-full border-[10px] border-line text-xs text-ink-3">값 없음</div>
        <figcaption className="text-xs font-semibold text-ink-2">{label}</figcaption>
      </figure>
    );
  }
  const ratio = Math.min(1, Math.max(0, used / capacity));
  const high = ratio >= USAGE_WARN;
  const r = 40;
  const c = 2 * Math.PI * r;
  const pct = Math.round((used / capacity) * 100);
  const text = `${label} 사용 ${fmt(used)} / 할당 가능 ${fmt(capacity)}, ${pct}%${high ? ", 높음" : ""}`;
  return (
    <figure className="flex flex-col items-center gap-1 text-center">
      <svg viewBox="0 0 100 100" className="size-24" role="img" aria-label={text}>
        <title>{text}</title>
        <circle cx="50" cy="50" r={r} fill="none" strokeWidth="12" style={{ stroke: "var(--line)" }} />
        {ratio > 0 ? (
          <circle
            cx="50"
            cy="50"
            r={r}
            fill="none"
            strokeWidth="12"
            strokeLinecap="round"
            strokeDasharray={`${Math.max(ratio * c - 2, 0.5)} ${c}`}
            transform="rotate(-90 50 50)"
            style={{ stroke: high ? "var(--st-degraded)" : "var(--chart)" }}
          />
        ) : null}
        <text x="50" y="50" textAnchor="middle" dominantBaseline="central" className="tnum" style={{ fill: "var(--ink)", fontSize: 20, fontWeight: 700 }}>
          {pct}%
        </text>
      </svg>
      <figcaption className="flex flex-col text-xs">
        <span className="font-semibold text-ink-2">
          {label}
          {high ? <span className="ml-1 text-st-degraded">높음</span> : null}
        </span>
        <span className="tnum text-ink-3">
          {fmt(used)} / {fmt(capacity)}
        </span>
      </figcaption>
    </figure>
  );
}
