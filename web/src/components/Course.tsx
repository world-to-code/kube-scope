import type { ReactNode } from "react";
import { Link } from "react-router";
import type { Moment } from "../lib/incidentDetail";
import { CheckIcon, ChangesIcon, IncidentIcon, PullRequestIcon, RefreshIcon, RewindIcon, RolloutIcon, WorkloadIcon } from "./icons";
import { TimeText } from "./TimeText";

type IconC = typeof CheckIcon;
/** 종류마다 그림과 색: 동그라미 바탕, 그림 색, 제목 색 */
const LOOK: Record<Moment["kind"], { Icon: IconC; ring: string; title: string }> = {
  change: { Icon: ChangesIcon, ring: "bg-accent-soft text-accent", title: "text-ink" },
  deploy: { Icon: RolloutIcon, ring: "bg-accent-soft text-accent", title: "text-ink" },
  start: { Icon: IncidentIcon, ring: "bg-st-error-soft text-st-error", title: "text-st-error" },
  step: { Icon: WorkloadIcon, ring: "bg-raised text-ink-2", title: "text-ink" },
  restart: { Icon: RefreshIcon, ring: "bg-st-error-soft text-st-error", title: "text-st-error" },
  fix: { Icon: PullRequestIcon, ring: "bg-accent-soft text-accent", title: "text-ink" },
  end: { Icon: CheckIcon, ring: "bg-st-healthy-soft text-st-healthy", title: "text-st-healthy" },
};

function Row({ time, icon, last, dashed, children }: { time: ReactNode; icon: ReactNode; last: boolean; dashed: boolean; children: ReactNode }) {
  return (
    <li className="grid grid-cols-[26px_minmax(0,1fr)] gap-x-3 sm:grid-cols-[var(--time-col)_26px_minmax(0,1fr)]">
      <span className="hidden pt-1 pb-5 text-right sm:block">{time}</span>
      <span aria-hidden className="relative flex justify-center">
        {!last ? <span className={`absolute top-7 bottom-0 border-l ${dashed ? "border-dashed border-st-error" : "border-line-strong"}`} /> : null}
        {icon}
      </span>
      <span className="flex min-w-0 flex-col pt-0.5 pb-5">{children}</span>
    </li>
  );
}

/** 일어난 일을 시각 순으로. 종류마다 그림과 색을 두고, 되풀이는 "N번" 으로 센다. ongoing 이 있으면 끝을 점선으로 "지금" 에 잇는다. */
export function Course({ moments, ongoing, tone = "error" }: { moments: readonly Moment[]; ongoing: string | null; tone?: "error" | "accent" }) {
  const text = tone === "error" ? "text-st-error" : "text-accent";
  return (
    <ol aria-label="경과" className="flex flex-col">
      {moments.map((m, i) => {
        const look = LOOK[m.kind];
        const lastOne = i === moments.length - 1;
        return (
          <Row
            key={m.key}
            last={lastOne && !ongoing}
            dashed={Boolean(ongoing) && lastOne}
            time={
              <>
                <TimeText iso={m.at} relative={false} />
                {m.when ? <span className="block text-xs text-ink-3">{m.when}</span> : null}
              </>
            }
            icon={
              <span className={`relative inline-flex h-6 w-6 items-center justify-center rounded-full ${look.ring}`}>
                <look.Icon width={13} height={13} />
              </span>
            }
          >
            <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5">
              {m.href ? (
                <Link to={m.href} className="text-sm font-bold break-words text-accent hover:underline">
                  {m.title}
                </Link>
              ) : (
                <span className={`text-sm font-bold break-words ${look.title}`}>{m.title}</span>
              )}
              {m.count && m.count > 1 ? (
                <span className="tnum inline-flex items-center gap-1 rounded-full bg-st-error-soft px-2 py-px text-xs font-bold text-st-error">
                  <span aria-hidden className="h-1.5 w-1.5 rounded-full bg-st-error" />
                  {m.count}번
                </span>
              ) : null}
            </span>
            {m.detail ? <span className="text-sm break-words text-ink-2">{m.detail}</span> : null}
            <span className="flex gap-2 text-xs text-ink-3 sm:hidden">
              <TimeText iso={m.at} relative={false} className="[&>span]:text-xs [&>span]:text-ink-3" />
              {m.when}
            </span>
          </Row>
        );
      })}
      {ongoing ? (
        <Row
          last
          dashed={false}
          time={<span className="text-sm text-ink-2">지금</span>}
          icon={
            <span className="inline-flex h-6 w-6 items-center justify-center rounded-full bg-raised text-ink-2">
              <RewindIcon width={13} height={13} />
            </span>
          }
        >
          <span className={`text-sm font-bold ${text}`}>{ongoing}</span>
        </Row>
      ) : null}
    </ol>
  );
}
