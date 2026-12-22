import { memo } from "react";
import { useRefTime } from "../lib/useRefTime";
import { formatClock, formatDated, formatFull, formatRelative, parseTime } from "../lib/time";

/** 로컬 시각(초까지) + 보조로 상대 시간. dated 면 오늘이어도 날짜를 붙인다. */
export const TimeText = memo(function TimeText({
  iso,
  relative = true,
  stacked = false,
  dated = false,
  className = "",
}: {
  iso: string;
  relative?: boolean;
  stacked?: boolean;
  dated?: boolean;
  className?: string;
}) {
  const ref = useRefTime();
  const ms = parseTime(iso);
  if (ms === null) return <span className={className}>—</span>;
  return (
    <time dateTime={iso} title={formatFull(ms)} className={`tnum ${stacked ? "flex flex-col" : "inline-flex items-baseline gap-1.5"} ${className}`}>
      <span className="text-sm font-medium whitespace-nowrap text-ink">{dated ? formatDated(ms, ref) : formatClock(ms, ref)}</span>
      {relative ? <span className="text-xs whitespace-nowrap text-ink-3">{formatRelative(ms, ref)}</span> : null}
    </time>
  );
});
