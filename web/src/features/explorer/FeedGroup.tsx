import { useTimeline } from "../../lib/useTimeline";
import type { ReactNode } from "react";
import { Link } from "react-router";
import type { ResourceRef } from "../../api/types";
import { ChevronRightIcon, ReplayIcon, SearchIcon } from "../../components/icons";
import { KindGlyph } from "../../components/KindGlyph";
import { MidName } from "../../components/MidName";
import { Toggle } from "../../components/States";
import { namespaceLabel } from "../../lib/kinds";
import { formatClock, formatFull, formatRelative, parseTime } from "../../lib/time";
import { useRefTime } from "../../lib/useRefTime";

/** 재기 전에 어림하는 접힌 줄의 높이 */
export const FEED_ROW = 69;

/** 리소스 이름. 누르면 상세 패널이 열린다. */
export function NameButton({ resource, onSelect, strong = false }: { resource: ResourceRef; onSelect: (uid: string) => void; strong?: boolean }) {
  const cls = strong ? "text-base font-bold text-ink" : "text-sm font-semibold text-ink";
  if (!resource.uid) return <MidName name={resource.name} className={cls} />;
  return (
    <button type="button" onClick={() => onSelect(resource.uid)} title={`${resource.name} 상세 보기`} className="pointer-events-auto relative flex min-w-0 rounded-sm text-left hover:underline">
      <MidName name={resource.name} className={cls} />
    </button>
  );
}

/**
 * 변화 기록과 이벤트의 한 줄. 어디서(이름), 무슨 일이(what) 있었는지를 먼저 읽는다.
 * 줄을 누르면 그 자리에서 펼치고, 이름을 누르면 상세를 연다.
 */
export function FeedItem({
  head,
  headCount,
  root,
  latest,
  mark,
  what,
  count,
  tags,
  open,
  selected,
  alarm = false,
  showNamespace,
  replayTo,
  onSelect,
  onJump,
  onToggle,
  children,
}: {
  /** 이 줄 위에 놓을 때의 제목 */
  head: string | null;
  /** 그 제목 아래의 줄 수 */
  headCount?: number;
  root: ResourceRef;
  latest: string;
  mark: ReactNode;
  what: ReactNode;
  /** 묶인 수 */
  count: ReactNode;
  tags?: ReactNode;
  open: boolean;
  selected: boolean;
  /** 지금 손댈 보안 위협 */
  alarm?: boolean;
  showNamespace: boolean;
  replayTo: { pathname: string; search: string } | null;
  onSelect: (uid: string) => void;
  onJump: (iso: string) => void;
  onToggle: () => void;
  /** 펼친 내용 */
  children: ReactNode;
}) {
  const ref = useRefTime();
  const ms = parseTime(latest) ?? 0;
  const action = "inline-flex h-8 items-center gap-1.5 rounded-md border border-line-strong bg-surface px-3 text-sm font-bold text-ink hover:bg-raised";
  return (
    <>
    {head ? (
      <h2 className="flex items-center gap-3 px-4 pt-3.5 pb-1.5 text-xs font-semibold text-ink-3 @2xl:px-5">
        {head}
        {headCount !== undefined ? <span className="tnum font-bold text-ink-2">{headCount}</span> : null}
        <span aria-hidden className="h-px flex-1 bg-line" />
      </h2>
    ) : null}
    <div className={`border-b border-line last:border-b-0 ${selected ? "bg-accent-soft" : open ? "bg-raised/60" : alarm ? "bg-st-error-soft/40" : ""}`}>
      <div className="relative">
        <button type="button" aria-expanded={open} aria-label={`${root.name} ${open ? "접기" : "펼치기"}`} onClick={onToggle} className="absolute inset-0 w-full hover:bg-raised/70 focus-visible:outline-offset-[-2px]" />
        <div className="pointer-events-none relative grid grid-cols-[12px_minmax(0,1fr)_48px_16px] items-start gap-x-3 px-4 py-3 @2xl:grid-cols-[72px_12px_minmax(0,1fr)_56px_16px] @2xl:items-center @2xl:px-5">
          <time dateTime={latest} title={`${formatFull(ms)} · ${formatRelative(ms, ref)}`} className="tnum hidden text-sm whitespace-nowrap text-ink-2 @2xl:block">
            {formatClock(ms, ref)}
          </time>
          <span className="flex h-6 items-center justify-center">{mark}</span>
          <div className="flex min-w-0 flex-col gap-1.5 @2xl:grid @2xl:grid-cols-[minmax(180px,0.75fr)_minmax(0,1.6fr)] @2xl:items-center @2xl:gap-x-5">
            <div className="flex min-w-0 items-center gap-2.5">
              <KindGlyph kind={root.kind} size={16} className="text-ink-3" />
              <div className="flex min-w-0 flex-col">
                <span className="flex min-w-0 items-center gap-2">
                  <NameButton resource={root} onSelect={onSelect} strong />
                  {tags}
                </span>
                <span className="truncate text-xs text-ink-3">
                  {showNamespace ? (root.kind === "Node" ? "노드" : namespaceLabel(root.namespace)) : root.kind}
                </span>
              </div>
            </div>
            <div className="min-w-0 text-sm">{what}</div>
            <div className="tnum flex items-baseline gap-2 text-xs text-ink-3 @2xl:hidden">
              <time dateTime={latest}>{`${formatRelative(ms, ref)} · ${formatClock(ms, ref)}`}</time>
            </div>
          </div>
          <span className="tnum self-center text-right text-sm text-ink-2">{count}</span>
          <ChevronRightIcon width={16} height={16} className={`mt-1 text-ink-3 transition-transform @2xl:mt-0 ${open ? "rotate-90" : ""}`} />
        </div>
      </div>
      {open ? (
        <div className="px-4 pb-4 pl-11 @2xl:pr-14 @2xl:pl-[134px]">
          {children}
          <div className="mt-3 flex flex-wrap items-center gap-3">
            {replayTo ? (
              <Link to={replayTo} className={action} title="이 일의 앞뒤를 순서대로 봅니다">
                <ReplayIcon width={14} height={14} />
                재연으로 보기
              </Link>
            ) : null}
            <button type="button" onClick={() => onJump(latest)} className="inline-flex h-8 items-center gap-1.5 px-1 text-sm font-semibold text-ink-2 hover:text-ink hover:underline" title="모든 화면을 이 시각의 상태로 봅니다">
              이때의 클러스터 보기
            </button>
          </div>
        </div>
      ) : null}
    </div>
    </>
  );
}

export interface FilterChip {
  id: string;
  label: string;
  count: number;
}

/** 거르기: 고른 것 하나만. 다시 누르면 풀린다. 수는 불러온 기록에서 센 것이다. */
export function FilterChips({ label, chips, total, value, onChange }: { label: string; chips: readonly FilterChip[]; total: number; value: string; onChange: (id: string) => void }) {
  return (
    <div role="group" aria-label={label} className="flex w-full min-w-0 gap-1.5 overflow-x-auto [scrollbar-width:none] @2xl:flex-wrap">
      {[{ id: "", label: "전체", count: total }, ...chips].map((c) => {
        const on = c.id === value;
        return (
          <button
            key={c.id}
            type="button"
            aria-pressed={on}
            onClick={() => onChange(on ? "" : c.id)}
            className={`inline-flex h-8 shrink-0 items-center gap-1.5 rounded-full border px-3 text-sm font-semibold transition-colors ${on ? "border-ink bg-ink text-surface" : "border-line text-ink-2 hover:border-line-strong hover:bg-raised"}`}
          >
            {c.label}
            <span className={`tnum text-xs ${on ? "" : "text-ink-3"}`}>{c.count}</span>
          </button>
        );
      })}
    </div>
  );
}

/** 목록 위: 시간마다 막대 카드, 그 아래 한 줄에 거르기 칩 · 보기 스위치 · 이름 찾기. */
export function FeedBar({ label, text, onText, toggles, stale, chips, bars, legend }: { label: string; text: string; onText: (v: string) => void; toggles: ReadonlyArray<{ label: string; title: string; on: boolean; onChange: (v: boolean) => void }>; stale: boolean; chips: ReactNode; /** 시간마다 막대 */ bars?: ReactNode; /** 막대 색의 뜻 */ legend?: ReadonlyArray<{ tone: BarTone; label: string }> }) {
  return (
    <div className="flex shrink-0 flex-col gap-3 px-4 pt-4 pb-3 @2xl:px-5">
      {bars ? (
        <section aria-label="시간마다" className="rounded-lg border border-line bg-surface px-5 pt-4 pb-3">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-base font-bold text-ink">시간마다</h2>
            {legend ? (
              <span className="flex flex-wrap gap-3 text-xs text-ink-2">
                {legend.map((l) => (
                  <span key={l.label} className="inline-flex items-center gap-1.5">
                    <span aria-hidden className={`h-2 w-3 rounded-sm ${BAR_COLOR[l.tone]}`} />
                    {l.label}
                  </span>
                ))}
              </span>
            ) : null}
          </div>
          {bars}
        </section>
      ) : null}
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <div className="w-full min-w-0 @2xl:w-auto @2xl:flex-1">{chips}</div>
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
          {stale ? <span className="text-xs font-semibold text-st-error">갱신 실패, 이전 결과 표시 중</span> : null}
          {toggles.map((t) => (
            <Toggle key={t.label} checked={t.on} onChange={t.onChange} title={t.title}>
              {t.label}
            </Toggle>
          ))}
        </div>
        <div className="relative w-full @2xl:w-64">
          <SearchIcon width={15} height={15} className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2 text-ink-3" />
          <input
            type="search"
            aria-label={label}
            placeholder="이름이나 네임스페이스로 찾기"
            maxLength={120}
            value={text}
            onChange={(e) => onText(e.target.value)}
            className="h-9 w-full rounded-md border border-line-strong bg-surface pr-2 pl-8 text-sm text-ink placeholder:text-ink-3 hover:border-ink-3"
          />
        </div>
      </div>
    </div>
  );
}

/** 목록을 담는 카드. 안에서 VirtualFeed 가 스크롤한다 */
export function FeedCard({ children }: { children: ReactNode }) {
  return (
    <div className="mx-4 mb-4 flex min-h-0 flex-1 flex-col overflow-hidden rounded-lg border border-line bg-surface @2xl:mx-5 @2xl:mb-5">{children}</div>
  );
}

export type BarTone = "error" | "degraded" | "healthy" | "accent" | "quiet";
const BAR_COLOR: Record<BarTone, string> = { error: "bg-st-error", degraded: "bg-st-degraded", healthy: "bg-st-healthy", accent: "bg-accent", quiet: "bg-line" };
const BAR_ORDER: readonly BarTone[] = ["quiet", "accent", "healthy", "degraded", "error"];
const HOUR = 3_600_000;

/** 지난 24시간을 한 시간씩 나눠 색별로 센다. 맨 끝 칸이 ref 가 든 시간이다. */
export function hourBuckets<T>(items: readonly T[], read: (x: T) => { ts: number; tone: BarTone }, ref: number, hours = 24): Record<BarTone, number>[] {
  const end = Math.floor(ref / HOUR) * HOUR + HOUR;
  const out = Array.from({ length: hours }, () => ({ error: 0, degraded: 0, healthy: 0, accent: 0, quiet: 0 }));
  for (const x of items) {
    const { ts, tone } = read(x);
    const i = hours - 1 - Math.floor((end - 1 - ts) / HOUR);
    const b = out[i];
    if (b && ts < end) b[tone] += 1;
  }
  return out;
}

/** 시간마다 막대: 언제 무엇이 몰렸는지. 수는 불러온 기록에서 센 것이다. */
/** onPick 이 있으면 막대를 눌러 그 시간의 끝 시각으로 넘어간다 (지금 시간 막대는 빼고). */
export function HourBars({ buckets, refTime, label, onPick }: { buckets: readonly Record<BarTone, number>[]; refTime: number; label: string; onPick?: (endMs: number) => void }) {
  const max = Math.max(1, ...buckets.map((b) => BAR_ORDER.reduce((n, k) => n + b[k], 0)));
  const end = Math.floor(refTime / HOUR) * HOUR + HOUR;
  const hourOf = (i: number) => new Date(end - (buckets.length - i) * HOUR).getHours();
  return (
    <figure aria-label={label} className="flex flex-col gap-1">
      <div className="flex h-12 items-end gap-[3px]">
        {buckets.map((b, i) => {
          const total = BAR_ORDER.reduce((n, k) => n + b[k], 0);
          const h = hourOf(i);
          const fill = BAR_ORDER.map((k) => (b[k] > 0 ? <span key={k} className={`${BAR_COLOR[k]} shrink-0`} style={{ height: `${(b[k] / max) * 100}%` }} /> : null));
          const box = `flex h-full min-w-0 flex-1 flex-col-reverse overflow-hidden ${total === 0 ? "border-b-2 border-line" : ""}`;
          const last = i === buckets.length - 1;
          return onPick && total > 0 && !last ? (
            <button
              key={i}
              type="button"
              onClick={() => onPick(end - (buckets.length - 1 - i) * HOUR)}
              title={`${h}시: ${total}건. 누르면 ${h + 1 === 24 ? 0 : h + 1}시의 클러스터로`}
              aria-label={`${h}시 ${total}건, 이 시간 끝으로 가기`}
              className={`${box} cursor-pointer hover:ring-2 hover:ring-line-strong focus-visible:outline-offset-1`}
            >
              {fill}
            </button>
          ) : (
            <span key={i} title={`${h}시: ${total}건`} className={box}>
              {fill}
            </span>
          );
        })}
      </div>
      <figcaption className="tnum flex justify-between text-[11px] text-ink-3" aria-hidden>
        {[0, 6, 12, 18, buckets.length - 1].map((i) => (
          <span key={i}>{i === buckets.length - 1 ? "지금" : i === 0 ? `${new Date(end - buckets.length * HOUR).getDate() !== new Date(refTime).getDate() ? "어제 " : ""}${hourOf(i)}시` : `${hourOf(i)}시`}</span>
        ))}
      </figcaption>
    </figure>
  );
}

/** 기록의 두 탭: 변화 · 이벤트 */
export function FeedTabs({ value, onChange }: { value: "changes" | "events"; onChange: (v: "changes" | "events") => void }) {
  // 탭 옆 수는 시간 막대와 같은 질의(같은 창)의 합: 변화 수, 경고 이벤트 수
  const buckets = useTimeline().timeline.data?.buckets;
  const total = (k: "changes" | "warnings") => (buckets ? buckets.reduce((n, b) => n + b[k], 0) : null);
  // 탭 줄 모양은 장애 상세와 같다
  const tabs = [
    { id: "changes", label: "변화", count: total("changes"), warn: false, title: "시간 막대 구간의 변화 수" },
    { id: "events", label: "이벤트", count: total("warnings"), warn: true, title: "시간 막대 구간의 경고 이벤트 수" },
  ] as const;
  return (
    <div className="mx-4 flex shrink-0 items-end gap-1 border-b border-line pt-1.5 @2xl:mx-5">
      <div role="tablist" aria-label="기록" className="flex gap-1">
        {tabs.map((t) => (
          <button key={t.id} type="button" role="tab" aria-selected={value === t.id} onClick={() => onChange(t.id)} className={`-mb-px inline-flex h-11 items-center gap-2 border-b-2 px-3 text-sm ${value === t.id ? "border-ink font-bold text-ink" : "border-transparent font-semibold text-ink-2 hover:text-ink"}`}>
            {t.label}
            {t.count ? (
              <span title={t.title} className={`tnum rounded-full px-1.5 text-xs font-bold ${t.warn ? "bg-st-degraded-soft text-st-degraded" : "bg-raised text-ink-2"}`}>
                {t.count > 999 ? "999+" : t.count}
              </span>
            ) : null}
          </button>
        ))}
      </div>
    </div>
  );
}
