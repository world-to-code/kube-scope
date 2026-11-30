import { memo } from "react";
import { useRefTime } from "../lib/useRefTime";
import { formatClock, formatFull, formatRelative, parseTime } from "../lib/time";

/** 로컬 시각(초까지) + 보조로 상대 시간. */
export const TimeText = memo(function TimeText({
  iso,
  relative = true,
  stacked = false,
  className = "",
}: {
  iso: string;
  relative?: boolean;
  stacked?: boolean;
  className?: string;
}) {
  const ref = useRefTime();
  const ms = parseTime(iso);
  if (ms === null) return <span className={className}>—</span>;
  return (
    <time dateTime={iso} title={formatFull(ms)} className={`tnum ${stacked ? "flex flex-col" : "inline-flex items-baseline gap-1.5"} ${className}`}>
      <span className="text-sm font-medium whitespace-nowrap text-ink">{formatClock(ms, ref)}</span>
      {relative ? <span className="text-xs whitespace-nowrap text-ink-3">{formatRelative(ms, ref)}</span> : null}
    </time>
  );
});
