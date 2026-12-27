import { SkeletonBlock } from "./States";
import { Link, type To } from "react-router";

export type SummaryTone = "error" | "degraded" | "healthy";

export interface SummaryItem {
  label: string;
  /** null 이면 아직 받는 중 */
  value: string | null;
  /** 숫자 밑 한 줄 */
  detail?: string;
  tone?: SummaryTone;
  /** 누르면 이 숫자를 이룬 목록으로 간다 */
  to?: To;
}

const TONE: Record<SummaryTone, string> = {
  error: "text-st-error",
  degraded: "text-st-degraded",
  healthy: "text-st-healthy",
};

function Body({ item }: { item: SummaryItem }) {
  return (
    <>
      <span className="text-xs font-semibold text-ink-2">{item.label}</span>
      {item.value === null ? (
        <>
          <SkeletonBlock className="my-1 h-6 w-20" />
          <SkeletonBlock className="h-3.5 w-28 max-w-full" />
        </>
      ) : (
      <span className={`tnum text-xl font-bold whitespace-nowrap sm:text-2xl ${item.tone ? TONE[item.tone] : "text-ink"}`}>{item.value}</span>
      )}
      {item.value !== null && item.detail ? (
        <span className="line-clamp-2 text-xs text-ink-3" title={item.detail}>
          {item.detail}
        </span>
      ) : null}
    </>
  );
}

const BOX = "flex h-full min-w-0 flex-col gap-0.5 rounded-xl border border-line bg-surface px-4 py-3 shadow-card";

/** 화면 첫 줄의 숫자 카드. 카드마다 제목, 큰 숫자, 한 줄 설명. */
export function SummaryCards({ label, items }: { label: string; items: readonly SummaryItem[] }) {
  return (
    <ul aria-label={label} className="grid grid-cols-2 gap-3 lg:grid-cols-4">
      {items.map((item) => (
        <li key={item.label} className="min-w-0">
          {item.to ? (
            <Link to={item.to} aria-label={item.value === null ? `${item.label} 불러오는 중` : `${item.label} ${item.value}${item.detail ? `, ${item.detail}` : ""}`} className={`${BOX} hover:border-accent`}>
              <Body item={item} />
            </Link>
          ) : (
            <div className={BOX}>
              <Body item={item} />
            </div>
          )}
        </li>
      ))}
    </ul>
  );
}
