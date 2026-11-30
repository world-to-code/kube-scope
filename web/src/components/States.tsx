import type { ReactNode } from "react";
import { ApiError } from "../api/client";
import { errorMessage } from "../lib/errors";
import { RefreshIcon } from "./icons";

function errorCode(err: unknown): string | null {
  if (!(err instanceof ApiError)) return null;
  return err.status > 0 ? `HTTP ${err.status} · ${err.code}` : err.code;
}

export function ErrorState({
  title = "불러오지 못했습니다",
  error,
  onRetry,
  compact = false,
}: {
  title?: string;
  error: unknown;
  onRetry?: () => void;
  compact?: boolean;
}) {
  const code = errorCode(error);
  return (
    <div role="alert" className={`flex flex-col items-start gap-2 ${compact ? "p-3" : "mx-auto max-w-md p-8"}`}>
      <p className="text-sm font-semibold text-st-error">{title}</p>
      <p className="text-sm break-words text-ink-2">{errorMessage(error)}</p>
      {code ? <p className="font-mono text-2xs text-ink-3">{code}</p> : null}
      {onRetry ? (
        <button
          type="button"
          onClick={onRetry}
          className="mt-1 inline-flex h-7 items-center gap-1.5 rounded-md border border-line-strong bg-surface px-2.5 text-xs font-medium hover:bg-raised"
        >
          <RefreshIcon width={13} height={13} />
          다시 시도
        </button>
      ) : null}
    </div>
  );
}

export function EmptyState({ title, hint, action }: { title: string; hint?: ReactNode; action?: ReactNode }) {
  return (
    <div className="mx-auto flex max-w-sm flex-col items-center gap-1.5 px-6 py-10 text-center">
      <svg width="36" height="20" viewBox="0 0 36 20" fill="none" aria-hidden className="mb-1 text-line-strong">
        <path d="M1 15h7l3-9 5 12 4-8 2 5h13" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" strokeDasharray="2 3" />
      </svg>
      <p className="text-sm font-medium text-ink">{title}</p>
      {hint ? <p className="text-xs text-balance text-ink-3">{hint}</p> : null}
      {action ? <div className="mt-2">{action}</div> : null}
    </div>
  );
}

const WIDTHS = ["62%", "48%", "74%", "55%", "68%", "42%", "58%", "70%"];

/** 목록 모양 뼈대. */
export function SkeletonRows({ rows = 8, height = 28 }: { rows?: number; height?: number }) {
  return (
    <div className="flex flex-col" aria-hidden>
      {Array.from({ length: rows }, (_, i) => (
        <div key={i} className="flex items-center gap-2 px-3" style={{ height }}>
          <div className="skeleton h-3.5 w-3.5 rounded-full" />
          <div className="skeleton h-3.5 w-10" />
          <div className="skeleton h-3.5" style={{ width: WIDTHS[i % WIDTHS.length] }} />
        </div>
      ))}
    </div>
  );
}

export function SkeletonBlock({ className = "" }: { className?: string }) {
  return <div className={`skeleton ${className}`} aria-hidden />;
}

export function LoadingLabel({ children = "불러오는 중" }: { children?: ReactNode }) {
  return (
    <span className="sr-only" role="status">
      {children}
    </span>
  );
}

/** 작은 토글 스위치 (체크박스). */
export function Toggle({
  checked,
  onChange,
  children,
  title,
}: {
  checked: boolean;
  onChange: (next: boolean) => void;
  children: ReactNode;
  title?: string;
}) {
  return (
    <label title={title} className="inline-flex cursor-pointer items-center gap-1.5 text-xs whitespace-nowrap text-ink-2 select-none hover:text-ink">
      <input type="checkbox" className="peer sr-only" checked={checked} onChange={(e) => onChange(e.target.checked)} />
      <span
        aria-hidden
        className="relative h-3.5 w-6 rounded-full bg-line-strong transition-colors peer-checked:bg-accent peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-accent after:absolute after:top-0.5 after:left-0.5 after:h-2.5 after:w-2.5 after:rounded-full after:bg-surface after:transition-transform peer-checked:after:translate-x-2.5"
      />
      {children}
    </label>
  );
}
