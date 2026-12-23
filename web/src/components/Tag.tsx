import type { ReactNode } from "react";

export type TagTone = "error" | "warn" | "neutral" | "accent" | "ok";

const LOOK: Record<TagTone, [string, string]> = {
  error: ["bg-st-error-soft text-st-error", "bg-st-error"],
  warn: ["bg-st-degraded-soft text-st-degraded", "bg-st-degraded"],
  neutral: ["bg-raised text-ink-2", "bg-ink-3"],
  accent: ["bg-accent-soft text-accent", "bg-accent"],
  ok: ["bg-st-healthy-soft text-st-healthy", "bg-st-healthy"],
};

/** 점 하나와 짧은 글의 알약 */
export function Tag({ tone, title, children }: { tone: TagTone; title?: string; children: ReactNode }) {
  const [box, dot] = LOOK[tone];
  return (
    <span title={title} className={`inline-flex shrink-0 items-center gap-1.5 rounded-full px-2 py-0.5 text-xs font-bold whitespace-nowrap ${box}`}>
      <span aria-hidden className={`h-1.5 w-1.5 rounded-full ${dot}`} />
      {children}
    </span>
  );
}

/** 줄 앞의 결과 점 */
export function Dot({ tone, label }: { tone: TagTone; label?: string }) {
  return (
    <>
      <span aria-hidden className={`h-2.5 w-2.5 shrink-0 rounded-full ${LOOK[tone][1]} ${tone === "neutral" ? "opacity-50" : ""}`} />
      {label ? <span className="sr-only">{label}</span> : null}
    </>
  );
}
