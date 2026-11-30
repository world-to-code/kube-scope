import { memo, useMemo, useState, type PointerEvent } from "react";
import { COUNT_LABEL, pct, type CountKey, type StepSeries, type Win } from "../../lib/replay";
import { formatClock } from "../../lib/time";

/** 그림의 기본 높이. 패널 안에서는 남는 높이에 맞춰 `height` 로 바꾼다. */
export const COUNT_HEIGHT = 136;
const PAD_TOP = 14;
const PAD_BOTTOM = 10;

/** 선마다 뜻이 하나: 원하는 수는 점선, 준비된 수는 굵은 실선, 가용한 수는 가는 실선. */
const LINE: Record<CountKey, { stroke: string; width: number; dash?: string; text: string }> = {
  desired: { stroke: "var(--ink-3)", width: 2, dash: "5 4", text: "text-ink-2" },
  ready: { stroke: "var(--st-healthy)", width: 4, text: "text-st-healthy" },
  available: { stroke: "var(--accent)", width: 1.5, text: "text-accent" },
};

function valueAt(series: StepSeries, t: number): number | null {
  let v: number | null = null;
  for (const p of series.points) {
    if (p.t > t) break;
    v = p.v;
  }
  return v;
}

export function LineSample({ k }: { k: CountKey }) {
  const l = LINE[k];
  return (
    <svg width="26" height="10" aria-hidden className="shrink-0">
      <line x1="1" x2="25" y1="5" y2="5" stroke={l.stroke} strokeWidth={l.width} strokeDasharray={l.dash} />
    </svg>
  );
}

/**
 * 파드 수 흐름: 원하는 수·준비된 수·가용한 수의 계단 선.
 * 가로 위치는 % 로 잡아 아래의 Pod 줄들과 같은 시간 축을 쓴다.
 */
export const CountChart = memo(function CountChart({
  series,
  domain,
  refTime,
  onSeek,
  gutterClass,
  height: HEIGHT = COUNT_HEIGHT,
}: {
  series: readonly StepSeries[];
  domain: Win;
  refTime: number;
  onSeek: (t: number) => void;
  /** 왼쪽 이름 칸 · 그림 · 오른쪽 값 칸의 격자 (Pod 줄과 같은 것을 쓴다) */
  gutterClass: string;
  /** 그림 높이(px) */
  height?: number;
}) {
  const [hover, setHover] = useState<number | null>(null);
  const max = Math.max(1, ...series.flatMap((s) => s.points.map((p) => p.v)));
  const y = (v: number) => PAD_TOP + (1 - v / max) * (HEIGHT - PAD_TOP - PAD_BOTTOM);

  const paths = useMemo(
    () =>
      series.map((s) => {
        // 볼 범위의 왼쪽 끝에서의 값부터 시작한다.
        let d = "";
        let started = false;
        const startV = valueAt(s, domain.from);
        if (startV !== null) {
          d = `M0 ${y(startV)}`;
          started = true;
        }
        for (const p of s.points) {
          if (p.t <= domain.from || p.t > domain.to) continue;
          const x = pct(p.t, domain);
          d += started ? `H${x}V${y(p.v)}` : `M${x} ${y(p.v)}`;
          started = true;
        }
        if (started) d += "H100";
        return { key: s.key, d };
      }),
    // y 는 max 와 높이에만 달려 있다.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [series, domain.from, domain.to, max, HEIGHT],
  );

  // 오른쪽 끝의 값 이름표. 선마다 하나씩 두고, 값이 같거나 가까우면 서로 밀어내 겹치지 않게 한다.
  const labels = useMemo(() => {
    const list = series
      .map((s) => ({ key: s.key, v: valueAt(s, domain.to) }))
      .filter((l): l is { key: CountKey; v: number } => l.v !== null)
      .map((l) => ({ ...l, top: y(l.v) }))
      .sort((a, b) => a.top - b.top);
    const GAP = 17;
    for (let i = 1; i < list.length; i += 1) {
      const prev = list[i - 1];
      const cur = list[i];
      if (prev && cur && cur.top - prev.top < GAP) cur.top = prev.top + GAP;
    }
    // 아래로 밀려 그림 밖으로 나가면 통째로 올린다.
    const over = (list[list.length - 1]?.top ?? 0) - (HEIGHT - 8);
    if (over > 0) for (const l of list) l.top -= over;
    return list;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [series, domain.to, max, HEIGHT]);

  const ticks = max <= 4 ? Array.from({ length: max + 1 }, (_, i) => i) : [0, Math.round(max / 2), max];
  const timeOf = (e: PointerEvent<HTMLDivElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const f = rect.width > 0 ? Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width)) : 0;
    return domain.from + (domain.to - domain.from) * f;
  };

  if (series.length === 0) {
    return <p className="px-5 py-4 text-sm text-ink-3">이 종류는 파드 수가 기록되지 않습니다.</p>;
  }

  return (
    <div className={gutterClass}>
      <div className="relative" style={{ height: HEIGHT }} aria-hidden>
        <span className="absolute top-0 left-5 text-xs text-ink-3">Pod 수</span>
        {ticks.map((v) => (
          <span key={v} className="tnum absolute right-2 -translate-y-1/2 text-xs text-ink-3" style={{ top: y(v) }}>
            {v}
          </span>
        ))}
      </div>
      <div
        className="relative cursor-crosshair touch-none"
        style={{ height: HEIGHT }}
        role="img"
        aria-label={`파드 수 흐름. 구간 끝의 값: ${labels.map((l) => `${COUNT_LABEL[l.key]} ${l.v}`).join(", ")}`}
        onPointerMove={(e) => setHover(timeOf(e))}
        onPointerLeave={() => setHover(null)}
        onPointerDown={(e) => onSeek(timeOf(e))}
      >
        {ticks.map((v) => (
          <span key={v} className={`absolute right-0 left-0 border-t ${v === 0 ? "border-line-strong" : "border-dashed border-line"}`} style={{ top: y(v) }} />
        ))}
        <svg viewBox={`0 0 100 ${HEIGHT}`} preserveAspectRatio="none" className="absolute inset-0 h-full w-full overflow-visible">
          {paths.map((p) => (
            <path key={p.key} d={p.d} fill="none" stroke={LINE[p.key].stroke} strokeWidth={LINE[p.key].width} strokeDasharray={LINE[p.key].dash} strokeLinejoin="round" vectorEffect="non-scaling-stroke" />
          ))}
        </svg>
        {hover !== null ? (
          <>
            <span className="pointer-events-none absolute top-0 bottom-0 w-px bg-ink-3" style={{ left: `${pct(hover, domain)}%` }} />
            <div
              className="pointer-events-none absolute top-1 z-10 rounded-md border border-line-strong bg-surface px-2.5 py-1.5 text-xs whitespace-nowrap shadow-[var(--shadow-pop)]"
              style={pct(hover, domain) > 70 ? { right: `${100 - pct(hover, domain)}%`, marginRight: 8 } : { left: `${pct(hover, domain)}%`, marginLeft: 8 }}
            >
              <div className="tnum font-bold text-ink">{formatClock(hover, refTime)}</div>
              {series.map((s) => (
                <div key={s.key} className="flex items-center gap-2 text-ink-2">
                  <LineSample k={s.key} />
                  <span>{COUNT_LABEL[s.key]}</span>
                  <span className="tnum ml-auto pl-3 font-bold text-ink">{valueAt(s, hover) ?? "—"}</span>
                </div>
              ))}
            </div>
          </>
        ) : null}
      </div>
      <div className="relative" style={{ height: HEIGHT }} aria-hidden>
        {labels.map((l) => (
          <span key={l.key} className="absolute left-2 flex -translate-y-1/2 items-baseline gap-1.5 text-xs font-semibold whitespace-nowrap" style={{ top: l.top }}>
            <span className={LINE[l.key].text}>{COUNT_LABEL[l.key]}</span>
            <span className="tnum text-sm font-bold text-ink">{l.v}</span>
          </span>
        ))}
      </div>
    </div>
  );
});
