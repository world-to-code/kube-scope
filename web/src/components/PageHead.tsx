import type { ReactNode } from "react";

/**
 * 화면 머리 줄: 왼쪽에 화면 이름과 보는 범위, 오른쪽에 화면 전체에 걸리는 단추.
 * 모든 목록 화면이 같은 높이·같은 글씨로 시작하게 한다. 긴 설명은 본문 첫 줄에 둔다.
 */
export function PageHead({ title, note, actions }: { title: ReactNode; note?: ReactNode; actions?: ReactNode }) {
  return (
    <div className="flex min-h-12 shrink-0 flex-wrap items-center gap-x-4 gap-y-2 border-b border-line bg-surface px-5 py-2">
      <div className="flex min-w-0 flex-1 items-baseline gap-2.5">
        <h1 className="display shrink-0 text-lg text-ink">{title}</h1>
        {note ? <span className="min-w-0 truncate text-sm text-ink-3">{note}</span> : null}
      </div>
      {actions ? <div className="flex flex-wrap items-center gap-2">{actions}</div> : null}
    </div>
  );
}
