import type { ReactNode } from "react";
import { Link, useInRouterContext } from "react-router";
import { ApiError } from "../api/client";
import { errorMessage } from "../lib/errors";
import { RefreshIcon } from "./icons";

/** 다시 시도해도 같은 오류: 권한(denied)과 설치 설정(setup). 화면은 빨간 실패 대신 할 일을 보인다. */
function errorKind(err: unknown): "denied" | "setup" | null {
  if (!(err instanceof ApiError)) return null;
  if (err.status === 403 && err.code === "forbidden") return "denied";
  if (err.code === "not_configured") return "setup";
  return null;
}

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
  const kind = errorKind(error);
  const routed = useInRouterContext();
  return (
    <div role="alert" className={`flex flex-col items-start gap-2 ${compact ? "p-3" : "mx-auto max-w-md p-8"}`}>
      <p className={`text-base font-bold ${kind ? "text-ink" : "text-st-error"}`}>
        {kind === "denied" ? "볼 권한이 없습니다" : kind === "setup" ? "연결되지 않았습니다" : title}
      </p>
      <p className="text-sm break-words text-ink-2">{errorMessage(error)}</p>
      {kind === "denied" ? (
        <p className="text-sm text-ink-2">
          관리자에게 이 화면에 필요한 권한을 요청하세요.{" "}
          {routed ? (
            <Link to="/access?view=mine" className="font-bold text-accent hover:underline">
              내 권한 보기
            </Link>
          ) : null}
        </p>
      ) : kind === "setup" ? (
        <p className="text-sm text-ink-2">
          관리자가 설치 값에서 이 기능의 연동을 켜면 보입니다.
        </p>
      ) : null}
      {code ? <p className="text-xs text-ink-3">{code}</p> : null}
      {onRetry && !kind ? (
        <button
          type="button"
          onClick={onRetry}
          className="mt-1 inline-flex h-9 items-center gap-1.5 rounded-md border border-line-strong bg-surface px-3 text-sm font-semibold hover:bg-raised"
        >
          <RefreshIcon width={15} height={15} />
          다시 시도
        </button>
      ) : null}
    </div>
  );
}

export function EmptyState({ title, hint, action }: { title: string; hint?: ReactNode; action?: ReactNode }) {
  return (
    <div className="mx-auto flex max-w-md flex-col items-center gap-2 px-6 py-12 text-center">
      <svg width="36" height="20" viewBox="0 0 36 20" fill="none" aria-hidden className="mb-1 text-line-strong">
        <path d="M1 15h7l3-9 5 12 4-8 2 5h13" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" strokeDasharray="2 3" />
      </svg>
      <p className="text-lg font-bold text-ink">{title}</p>
      {hint ? <p className="text-sm text-balance text-ink-2">{hint}</p> : null}
      {action ? <div className="mt-2">{action}</div> : null}
    </div>
  );
}

const WIDTHS = ["62%", "48%", "74%", "55%", "68%", "42%", "58%", "70%"];

/** 목록 모양 뼈대. */
export function SkeletonRows({ rows = 8, height = 38 }: { rows?: number; height?: number }) {
  return (
    <div className="flex flex-col" aria-hidden>
      {Array.from({ length: rows }, (_, i) => (
        <div key={i} className="flex items-center gap-2 px-3" style={{ height }}>
          <div className="skeleton h-4 w-4 rounded-full" />
          <div className="skeleton h-4 w-12" />
          <div className="skeleton h-4" style={{ width: WIDTHS[i % WIDTHS.length] }} />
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
    <label title={title} className="inline-flex h-8 cursor-pointer items-center gap-2 text-sm font-medium whitespace-nowrap text-ink-2 select-none hover:text-ink">
      <input type="checkbox" className="peer sr-only" checked={checked} onChange={(e) => onChange(e.target.checked)} />
      <span
        aria-hidden
        className="relative h-[18px] w-8 shrink-0 rounded-full bg-line-strong transition-colors peer-checked:bg-accent peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-accent after:absolute after:top-[3px] after:left-[3px] after:h-3 after:w-3 after:rounded-full after:bg-surface after:transition-transform peer-checked:after:translate-x-3.5"
      />
      {children}
    </label>
  );
}

/** 눌러야 읽는 칸이 아직 비어 있을 때: 무엇을 읽는지와 어떻게 읽는지. */
export function IdleNote({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="flex min-h-40 flex-col items-center justify-center gap-1.5 rounded-lg border border-dashed border-line-strong px-6 py-8 text-center">
      <p className="text-sm font-bold text-ink">{title}</p>
      {children ? <p className="max-w-lg text-sm text-balance text-ink-2">{children}</p> : null}
    </div>
  );
}
