import { memo, useMemo, useState, type CSSProperties, type PointerEvent } from "react";
import { createPortal } from "react-dom";
import type { StoryMember } from "../../api/types";
import { ChevronLeftIcon } from "../../components/icons";
import { KindBadge } from "../../components/KindBadge";
import {
  SEGMENT_DURATION_LABEL,
  SEGMENT_LABEL,
  SEGMENT_ORDER,
  formatElapsed,
  pct,
  phaseSegments,
  laneStart,
  phaseTable,
  pointAt,
  problemSpans,
  shortImage,
  type LaneGroup,
  type SegmentKind,
  type Win,
} from "../../lib/replay";
import { STATUS_LABEL } from "../../lib/status";
import { formatClock, parseTime } from "../../lib/time";

export const LANE_HEIGHT = 46;
/** 풀이 상자의 폭과, 들어갈 만한 높이. 줄 아래에 이만큼 없으면 위로 띄운다. */
const POPOVER_WIDTH = 460;
const POPOVER_ROOM = 280;

/** 범례: 칸의 무늬와 이름을 같이 보여 준다 (색만으로 구분하지 않는다). */
export function PhaseLegend() {
  return (
    <ul className="flex flex-wrap items-center gap-x-4 gap-y-1.5 text-xs text-ink-2" aria-label="범례">
      {SEGMENT_ORDER.map((k) => (
        <li key={k} className="flex items-center gap-1.5">
          <span className={`seg seg-${k} inline-block h-3.5 w-6 rounded-[3px]`} aria-hidden />
          {SEGMENT_LABEL[k]}
        </li>
      ))}
      <li className="flex items-center gap-1.5">
        <span className="inline-flex h-3.5 w-6 items-start" aria-hidden>
          <span className="seg-problem-error h-1.5 w-full rounded-sm" />
        </span>
        오류 상태였던 때 (위쪽 띠)
      </li>
      <li className="flex items-center gap-1.5">
        <span className="inline-flex h-3.5 w-6 items-start" aria-hidden>
          <span className="seg-problem-degraded h-1.5 w-full rounded-sm" />
        </span>
        저하 상태였던 때 (위쪽 끊긴 띠)
      </li>
      <li className="flex items-center gap-1 text-ink-3">
        <ChevronLeftIcon width={12} height={12} />
        구간 전부터 있던 Pod
      </li>
    </ul>
  );
}

function PhasePopover({ member, win, refTime, active, fixed }: { member: StoryMember; win: Win; refTime: number; active: SegmentKind | null; fixed: CSSProperties | null }) {
  const rows = phaseTable(member, win);
  const begin = laneStart(member, win);
  const problems = problemSpans(member.points, win, member.deletedAt);
  const deleted = parseTime(member.deletedAt);
  return (
    <div
      role="tooltip"
      style={fixed ?? undefined}
      className={`rounded-lg border border-line-strong bg-surface p-3 text-sm shadow-[var(--shadow-pop)] ${fixed ? "pointer-events-none fixed z-[60] w-[min(460px,calc(100vw-24px))]" : "absolute top-full left-0 z-30 mt-0.5 w-[min(460px,90vw)]"}`}
    >
      <p className="mb-0.5 font-bold break-all text-ink">{member.name}</p>
      <p className="mb-2 text-xs break-all text-ink-3">
        {member.node ? `노드 ${member.node}` : "노드 미정"}
        {member.images?.length ? ` · ${member.images.join(", ")}` : ""}
      </p>
      <table className="w-full border-collapse text-left">
        <thead>
          <tr className="text-xs text-ink-3">
            <th className="pb-1 font-medium">단계</th>
            <th className="pb-1 font-medium">시작</th>
            <th className="pb-1 text-right font-medium">머문 시간</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={`${r.kind}-${i}`} className={r.kind === active ? "bg-accent-soft" : ""}>
              <td className="py-0.5 pr-3">
                <span className="flex items-center gap-2">
                  <span className={`seg seg-${r.kind} inline-block h-3 w-5 shrink-0 rounded-[3px]`} aria-hidden />
                  {SEGMENT_LABEL[r.kind]}
                </span>
              </td>
              <td className="tnum py-0.5 pr-3 whitespace-nowrap text-ink-2">{i === 0 && member.createdAt === null ? (begin.before ? "구간 전부터" : `${formatClock(r.at, refTime)} (첫 관측)`) : formatClock(r.at, refTime)}</td>
              <td className="tnum py-0.5 text-right whitespace-nowrap font-semibold text-ink">
                {r.durationMs === null ? "이어지는 중" : i === 0 && member.createdAt === null ? `구간 안에서 ${formatElapsed(r.durationMs)}` : `${SEGMENT_DURATION_LABEL[r.kind]} ${formatElapsed(r.durationMs)}`}
              </td>
            </tr>
          ))}
          {deleted !== null ? (
            <tr>
              <td className="py-0.5 pr-3 text-ink-2">지워짐</td>
              <td className="tnum py-0.5 pr-3 text-ink-2">{formatClock(deleted, refTime)}</td>
              <td />
            </tr>
          ) : null}
        </tbody>
      </table>
      {problems.length > 0 ? (
        <ul className="mt-2 border-t border-line pt-2 text-xs">
          {problems.slice(0, 4).map((p) => (
            <li key={p.from} className={p.status === "error" ? "text-st-error" : "text-st-degraded"}>
              <span className="font-bold">{STATUS_LABEL[p.status]}</span> {p.reason} · <span className="tnum">{formatClock(p.from, refTime)}</span>부터 {formatElapsed(p.to - p.from)}
            </li>
          ))}
          {problems.length > 4 ? <li className="text-ink-3">외 {problems.length - 4}번</li> : null}
        </ul>
      ) : null}
    </div>
  );
}

const Lane = memo(function Lane({ member, win, domain, refTime, gutterClass, onSeek }: { member: StoryMember; win: Win; domain: Win; refTime: number; gutterClass: string; onSeek: (t: number) => void }) {
  const [open, setOpen] = useState(false);
  // 스크롤되는 패널 안에서는 풀이가 패널 밖으로 잘리지 않게 화면 기준으로 띄운다: 줄 아래에 자리가 없으면 위로.
  const [fixed, setFixed] = useState<CSSProperties | null>(null);
  const show = (el: HTMLElement) => {
    if (el.closest("[data-lane-scroll]")) {
      const row = el.getBoundingClientRect();
      const track = el.children[1]?.getBoundingClientRect() ?? row;
      const left = Math.max(12, Math.min(track.left, window.innerWidth - POPOVER_WIDTH - 12));
      const below = window.innerHeight - row.bottom;
      setFixed(below < POPOVER_ROOM && row.top > below ? { left, bottom: window.innerHeight - row.top + 2 } : { left, top: row.bottom + 2 });
    } else {
      setFixed(null);
    }
    setOpen(true);
  };
  const [active, setActive] = useState<SegmentKind | null>(null);
  const segments = useMemo(() => phaseSegments(member, win), [member, win]);
  const problems = useMemo(() => problemSpans(member.points, win, member.deletedAt), [member, win]);
  const image = member.images?.[0];
  const begin = useMemo(() => laneStart(member, win), [member, win]);
  const before = begin.before;
  const timeOf = (e: PointerEvent<HTMLDivElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const f = rect.width > 0 ? Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width)) : 0;
    return domain.from + (domain.to - domain.from) * f;
  };
  const summary = phaseTable(member, win)
    .map((r) => SEGMENT_LABEL[r.kind])
    .join(" → ");

  const tail = Math.max(0, member.name.lastIndexOf("-"));
  return (
    <li
      className={`${gutterClass} relative border-b border-line outline-offset-[-2px] ${open ? "bg-raised" : ""}`}
      style={{ height: LANE_HEIGHT }}
      tabIndex={0}
      aria-label={`${member.name}${before ? ", 구간 전부터 있음" : ""}${member.node ? `, 노드 ${member.node}` : ""}. ${summary}${member.deletedAt ? " → 지워짐" : ""}`}
      onMouseEnter={(e) => show(e.currentTarget)}
      onMouseLeave={() => {
        setOpen(false);
        setActive(null);
      }}
      onFocus={(e) => show(e.currentTarget)}
      onBlur={() => setOpen(false)}
    >
      <div className="flex min-w-0 flex-col justify-center pr-3 pl-5">
        <span className="flex min-w-0 text-sm font-semibold text-ink" title={member.name}>
          {/* 좁으면 형제끼리 같은 앞부분을 줄이고 구별되는 끝을 남긴다 */}
          <span className="truncate">{member.name.slice(0, tail)}</span>
          <span className="shrink-0">{member.name.slice(tail)}</span>
        </span>
        <span className="truncate text-xs text-ink-3" title={image}>
          {member.node ?? "노드 미정"}
          {image ? ` · ${shortImage(image)}` : ""}
        </span>
      </div>
      <div className="relative cursor-crosshair touch-none" onPointerDown={(e) => onSeek(timeOf(e))}>
        {before ? (
          <span className="absolute top-1/2 left-0 z-10 flex -translate-x-full -translate-y-1/2 items-center text-ink-3" title="이 Pod 는 구간이 시작되기 전부터 있었습니다" data-before>
            <ChevronLeftIcon width={13} height={13} />
            <span className="sr-only">구간 전부터</span>
          </span>
        ) : null}
        {segments.map((s) => {
          if (s.to <= domain.from || s.from >= domain.to) return null;
          const left = pct(s.from, domain);
          const width = pct(s.to, domain) - left;
          return (
            <span
              key={`${s.kind}-${s.from}`}
              data-seg={s.kind}
              className={`seg seg-${s.kind} absolute top-[13px] bottom-[9px] rounded-[3px] ${active === s.kind ? "ring-2 ring-ink" : ""}`}
              style={{ left: `${left}%`, width: `${width}%` }}
              title={`${SEGMENT_LABEL[s.kind]}: ${formatClock(s.from, refTime)} ~ ${s.open ? "구간 끝까지 이어짐" : formatClock(s.to, refTime)} (${formatElapsed(s.to - s.from)})`}
              onMouseEnter={() => setActive(s.kind)}
            />
          );
        })}
        {problems.map((p) => {
          if (p.to <= domain.from || p.from >= domain.to) return null;
          const left = pct(p.from, domain);
          return (
            <span
              key={`p-${p.from}`}
              data-problem={p.status}
              className={`seg seg-problem-${p.status} absolute top-[5px] h-[6px] rounded-sm`}
              style={{ left: `${left}%`, width: `${pct(p.to, domain) - left}%` }}
              title={`${STATUS_LABEL[p.status]} ${p.reason}: ${formatClock(p.from, refTime)}부터 ${formatElapsed(p.to - p.from)}`}
            />
          );
        })}
        {open ? (
          fixed ? (
            // 패널의 스크롤 영역에 잘리지 않게 문서 맨 위에 그린다.
            createPortal(<PhasePopover member={member} win={win} refTime={refTime} active={active} fixed={fixed} />, document.body)
          ) : (
            <PhasePopover member={member} win={win} refTime={refTime} active={active} fixed={null} />
          )
        ) : null}
      </div>
      <div />
    </li>
  );
});

/** 커서 시각에 그 소유자(ReplicaSet 등)의 준비/원하는 수. */
function OwnerCount({ owner, cursor }: { owner: StoryMember; cursor: number }) {
  const p = pointAt(owner.points, cursor);
  if (!p || p.desired === undefined) return null;
  return (
    <span className="tnum pl-2 text-xs whitespace-nowrap text-ink-2">
      준비 <span className="font-bold text-ink">{p.ready ?? "—"}</span>/{p.desired}
    </span>
  );
}

export function Lanes({
  groups,
  workloadUid,
  win,
  domain,
  cursor,
  refTime,
  gutterClass,
  onSeek,
}: {
  groups: readonly LaneGroup[];
  workloadUid: string;
  win: Win;
  domain: Win;
  cursor: number;
  refTime: number;
  gutterClass: string;
  onSeek: (t: number) => void;
}) {
  return (
    <div>
      {groups.map((g) => {
        const created = parseTime(g.owner.createdAt);
        return (
          <section key={g.owner.uid} aria-label={`${g.owner.kind} ${g.owner.name}`}>
            {g.owner.uid === workloadUid ? null : (
              <div className={`${gutterClass} h-9 items-center border-b border-line bg-raised`}>
                <div className="col-span-2 flex min-w-0 items-center gap-2 pl-5">
                  <KindBadge kind={g.owner.kind} />
                  <span className="truncate text-sm font-bold text-ink" title={g.owner.name}>
                    {g.owner.name}
                  </span>
                  {g.fresh ? (
                    <span className="shrink-0 rounded-full border border-accent px-2 py-px text-xs font-bold text-accent">새로 만들어짐{created !== null ? ` ${formatClock(created, refTime)}` : ""}</span>
                  ) : (
                    <span className="shrink-0 text-xs text-ink-3">구간 전부터 있음</span>
                  )}
                  <span className="shrink-0 text-xs text-ink-3">Pod {g.pods.length}개</span>
                </div>
                <OwnerCount owner={g.owner} cursor={cursor} />
              </div>
            )}
            <ul>
              {g.pods.map((m) => (
                <Lane key={m.uid} member={m} win={win} domain={domain} refTime={refTime} gutterClass={gutterClass} onSeek={onSeek} />
              ))}
            </ul>
          </section>
        );
      })}
    </div>
  );
}
