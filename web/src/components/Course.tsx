import { Link } from "react-router";
import type { Moment } from "../lib/incidentDetail";
import { TimeText } from "./TimeText";

const DOT: Record<Moment["kind"], string> = {
  change: "border-2 border-ink-3 bg-surface",
  start: "bg-st-error",
  deploy: "bg-accent",
  step: "bg-ink-3",
  restart: "bg-st-degraded",
  fix: "bg-accent",
  end: "bg-st-healthy",
};

/** 일어난 일을 시각 순으로. ongoing 이 있으면 끝에 "지금" 을 잇는다. */
export function Course({ moments, ongoing, tone = "error" }: { moments: readonly Moment[]; ongoing: string | null; tone?: "error" | "accent" }) {
  const [dot, line, text] = tone === "error" ? ["bg-st-error", "border-st-error", "text-st-error"] : ["bg-accent", "border-accent", "text-accent"];
  return (
    <ol aria-label="경과" className="flex flex-col">
      {moments.map((m, i) => (
        <li key={m.key} className="grid grid-cols-[12px_minmax(0,1fr)] gap-x-3 sm:grid-cols-[var(--time-col)_12px_minmax(0,1fr)]">
          <span className="hidden pb-5 text-right sm:block">
            <TimeText iso={m.at} relative={false} />
            {m.when ? <span className="block text-xs text-ink-3">{m.when}</span> : null}
          </span>
          <span aria-hidden className="relative flex justify-center">
            {i < moments.length - 1 || ongoing ? <span className={`absolute top-3 bottom-[-6px] border-l ${ongoing && i === moments.length - 1 ? `border-dashed ${line}` : "border-line-strong"}`} /> : null}
            <span className={`relative mt-1.5 h-2.5 w-2.5 rounded-full ${DOT[m.kind]}`} />
          </span>
          <span className="flex min-w-0 flex-col pb-5">
            {m.href ? (
              <Link to={m.href} className="text-sm font-semibold break-words text-accent hover:underline">
                {m.title}
              </Link>
            ) : (
              <span className="text-sm font-semibold break-words text-ink">{m.title}</span>
            )}
            {m.detail ? <span className="text-sm break-words text-ink-2">{m.detail}</span> : null}
            <span className="flex gap-2 text-xs text-ink-3 sm:hidden">
              <TimeText iso={m.at} relative={false} className="[&>span]:text-xs [&>span]:text-ink-3" />
              {m.when}
            </span>
          </span>
        </li>
      ))}
      {ongoing ? (
        <li className="grid grid-cols-[12px_minmax(0,1fr)] gap-x-3 sm:grid-cols-[var(--time-col)_12px_minmax(0,1fr)]">
          <span className="hidden text-right text-sm text-ink-2 sm:block">지금</span>
          <span aria-hidden className="flex justify-center">
            <span className={`mt-1.5 h-2.5 w-2.5 animate-pulse rounded-full ${dot}`} />
          </span>
          <span className={`text-sm font-semibold ${text}`}>{ongoing}</span>
        </li>
      ) : null}
    </ol>
  );
}
