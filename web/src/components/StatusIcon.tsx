import { memo } from "react";
import { useChangeCount } from "../lib/hooks";
import type { Status } from "../api/types";
import { STATUS_LABEL, isCompleted } from "../lib/status";
import { STATUS_SOFT_BG, STATUS_TEXT } from "./statusClasses";

/**
 * 상태마다 색과 "모양" 이 모두 다르다 (색각 이상에서도 구분되도록).
 * 오류=팔각형 ✕, 저하=삼각형 !, 대기=시계, 종료 중=점선 원, 정상=채운 원 ✓, 신호 없음=빈 고리.
 */
function Glyph({ status }: { status: Status }) {
  switch (status) {
    case "error":
      return (
        <>
          <path d="M5.1 1h5.8L15 5.1v5.8L10.9 15H5.1L1 10.9V5.1L5.1 1Z" fill="currentColor" />
          <path d="m5.6 5.6 4.8 4.8M10.4 5.6l-4.8 4.8" stroke="var(--surface)" strokeWidth="1.7" strokeLinecap="round" />
        </>
      );
    case "degraded":
      return (
        <>
          <path d="M8 1.2 15.3 14H.7L8 1.2Z" fill="currentColor" stroke="currentColor" strokeWidth="1" strokeLinejoin="round" />
          <path d="M8 5.8v4M8 11.9v.2" stroke="var(--surface)" strokeWidth="1.7" strokeLinecap="round" />
        </>
      );
    case "pending":
      return (
        <>
          <circle cx="8" cy="8" r="6.2" stroke="currentColor" strokeWidth="1.6" />
          <path d="M8 4.6V8l2.4 1.6" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" className="status-turn" />
        </>
      );
    case "terminating":
      return (
        <>
          <circle cx="8" cy="8" r="6.2" stroke="currentColor" strokeWidth="1.6" strokeDasharray="2.6 2.2" className="status-turn" />
          <rect x="5.4" y="5.4" width="5.2" height="5.2" rx="0.8" fill="currentColor" />
        </>
      );
    case "healthy":
      return (
        <>
          <circle cx="8" cy="8" r="7" fill="currentColor" />
          <path d="m4.8 8.2 2.2 2.2 4.2-4.6" stroke="var(--surface)" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" />
        </>
      );
    case "unknown":
      return <circle cx="8" cy="8" r="4.2" stroke="currentColor" strokeWidth="1.5" />;
  }
}

export const StatusIcon = memo(function StatusIcon({
  status,
  reason,
  size = 16,
  className = "",
  decorative = false,
}: {
  status: Status;
  /** 정상이면서 Completed 이면 '완료' 모양(빈 원 안의 체크)으로 그린다 */
  reason?: string;
  size?: number;
  className?: string;
  /** 옆에 상태 글자가 이미 있으면 true (스크린 리더에 두 번 읽히지 않게) */
  decorative?: boolean;
}) {
  // 보고 있는 동안 상태가 바뀌면 아이콘이 한 번 튄다. 처음 그려질 때는 움직이지 않는다.
  const changes = useChangeCount(status);
  const done = isCompleted(status, reason);
  const label = done ? "완료" : STATUS_LABEL[status];
  return (
    <svg
      key={changes}
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      className={`shrink-0 ${done ? "text-ink-3" : STATUS_TEXT[status]} ${changes > 0 ? "status-pop" : ""} ${className}`}
      role={decorative ? undefined : "img"}
      aria-hidden={decorative ? true : undefined}
      aria-label={decorative ? undefined : label}
    >
      {decorative ? null : <title>{label}</title>}
      {done ? (
        <>
          <circle cx="8" cy="8" r="6.2" stroke="currentColor" strokeWidth="1.6" />
          <path d="m5.2 8.2 1.9 1.9 3.7-4" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
        </>
      ) : (
        <Glyph status={status} />
      )}
    </svg>
  );
});

/** 아이콘 + 한글 상태 이름 (+ 이유). */
export function StatusPill({ status, reason, className = "" }: { status: Status; reason?: string; className?: string }) {
  if (isCompleted(status, reason)) {
    return (
      <span className={`inline-flex min-w-0 items-center gap-1.5 rounded-full bg-raised py-1 pr-3 pl-2 text-sm font-semibold text-ink-2 ${className}`}>
        <StatusIcon status={status} reason={reason} size={16} decorative />
        <span className="shrink-0">완료</span>
      </span>
    );
  }
  return (
    <span
      className={`inline-flex min-w-0 items-center gap-1.5 rounded-full py-1 pr-3 pl-2 text-sm font-semibold ${STATUS_SOFT_BG[status]} ${STATUS_TEXT[status]} ${className}`}
    >
      <StatusIcon status={status} size={16} decorative />
      <span className="shrink-0">{STATUS_LABEL[status]}</span>
      {reason ? (
        <span className="truncate font-medium" title={reason}>
          {reason}
        </span>
      ) : null}
    </span>
  );
}
