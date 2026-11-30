import { memo } from "react";
import type { Kind } from "../api/types";
import { kindShape } from "../lib/kindShape";

const W = 22;
const H = 14;

/** 그래프의 도형을 작게 줄인 표시. 옆에 종류 이름이 늘 있으므로 읽어 주지 않는다. */
export const KindGlyph = memo(function KindGlyph({ kind, className = "" }: { kind: Kind; className?: string }) {
  const s = kindShape(kind, W, H);
  return (
    <svg width={W} height={H} viewBox={`0 0 ${W} ${H}`} aria-hidden className={`shrink-0 ${className}`} fill="var(--surface)" stroke="currentColor" strokeWidth="1.3" strokeLinejoin="round">
      {s.back.map((d) => (
        <path key={d} d={d} />
      ))}
      <path d={s.body} />
      {s.lines.map((d) => (
        <path key={d} d={d} fill="none" />
      ))}
    </svg>
  );
});
