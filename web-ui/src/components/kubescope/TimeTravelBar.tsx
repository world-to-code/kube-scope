import { Pause, Play } from "lucide-react";
import { useKubeScope } from "@/lib/kubescope-store";
import { fmtTime, frames, STATUS_COLORS } from "@/lib/kubescope-data";
import { StatusBadge } from "./StatusDot";

const maxError = Math.max(1, ...frames.map((f) => f.errorCount));

export function TimeTravelBar() {
  const { frameIndex, setFrameIndex, isPlaying, togglePlay } = useKubeScope();
  const frame = frames[frameIndex];

  return (
    <footer
      className="flex h-[112px] shrink-0 items-center gap-4 border-t px-4"
      style={{ borderColor: "var(--ks-border-default)", backgroundColor: "var(--ks-bg-base)" }}
    >
      <button
        onClick={togglePlay}
        className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full transition-transform hover:scale-105"
        style={{ backgroundColor: "var(--ks-selected)", color: "var(--ks-accent-on-dark)" }}
        aria-label={isPlaying ? "Pause" : "Play"}
      >
        {isPlaying ? <Pause className="h-5 w-5" /> : <Play className="h-5 w-5 translate-x-0.5" />}
      </button>

      <div className="flex min-w-0 flex-1 flex-col gap-1.5">
        <div className="flex items-center gap-3">
          <span className="ks-text-label font-mono" style={{ color: "var(--ks-text-muted)" }}>
            {fmtTime(frame.at)}
          </span>
          <span
            className="flex items-center gap-2 ks-text-body font-medium"
            style={{ color: "var(--ks-text-primary)" }}
          >
            <span style={{ color: "var(--ks-status-error)" }}>{frame.errorCount} error</span>
            <span style={{ color: "var(--ks-text-dim)" }}>/</span>
            <span style={{ color: "var(--ks-status-degraded)" }}>
              {frame.degradedCount} degraded
            </span>
          </span>
          <div className="ml-auto flex items-center gap-2">
            <span className="ks-text-caption font-mono" style={{ color: "var(--ks-text-muted)" }}>
              frame {frameIndex + 1}/{frames.length}
            </span>
            <StatusBadge status={frame.overallStatus} />
          </div>
        </div>

        {/* errorCount sparkline over the track */}
        <div className="flex h-6 items-end gap-[3px]">
          {frames.map((f, i) => {
            const h = Math.max(2, Math.round((f.errorCount / maxError) * 24));
            return (
              <button
                key={f.at}
                onClick={() => setFrameIndex(i)}
                title={`${fmtTime(f.at)} · ${f.errorCount} error / ${f.degradedCount} degraded`}
                className="flex-1 rounded-t transition-all"
                style={{
                  height: h,
                  backgroundColor:
                    f.errorCount > 0 ? "var(--ks-status-error)" : "var(--ks-border-subtle)",
                  opacity: i === frameIndex ? 1 : 0.45,
                  outline: i === frameIndex ? "1px solid var(--ks-accent)" : "none",
                }}
              />
            );
          })}
        </div>

        <div className="relative flex items-center">
          <input
            type="range"
            min={0}
            max={frames.length - 1}
            step={1}
            value={frameIndex}
            onChange={(e) => setFrameIndex(Number(e.target.value))}
            className="ks-slider w-full"
            aria-label="Time travel: scrub cluster state across frames"
            aria-valuetext={frames[frameIndex]?.label}
          />
        </div>

        <div className="flex justify-between px-0.5">
          {frames.map((f, i) => (
            <button
              key={f.at}
              onClick={() => setFrameIndex(i)}
              title={f.label}
              className="h-1.5 w-1.5 rounded-full transition-transform hover:scale-150"
              style={{
                backgroundColor: STATUS_COLORS[f.overallStatus],
                opacity: i === frameIndex ? 1 : 0.5,
                outline: i === frameIndex ? "2px solid var(--ks-accent)" : "none",
                outlineOffset: 2,
              }}
            />
          ))}
        </div>
        <p className="ks-text-caption" style={{ color: "var(--ks-text-dim)" }}>
          <kbd>←</kbd>/<kbd>→</kbd> frame · <kbd>Space</kbd> play
        </p>
      </div>
    </footer>
  );
}
