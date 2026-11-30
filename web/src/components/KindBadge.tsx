import { memo } from "react";
import type { Kind } from "../api/types";
import { KIND_SHORT } from "../lib/kinds";

/** 종류 약어 칩. 색을 쓰지 않고 글자로만 구분한다 — 색은 상태를 위해 아껴 둔다. */
export const KindBadge = memo(function KindBadge({ kind, className = "" }: { kind: Kind; className?: string }) {
  // 이벤트의 대상은 수집하지 않는 종류(InferenceService 등)일 수 있다. 약어가 없으면 폭을 내용에 맞추고 길면 자른다.
  const short: string | undefined = KIND_SHORT[kind];
  const width = short === undefined ? "max-w-[112px] px-1.5" : "w-[46px] justify-center";
  return (
    <span
      title={kind}
      className={`inline-flex h-[18px] shrink-0 items-center rounded-[4px] border border-line bg-raised font-mono text-2xs font-medium text-ink-2 ${width} ${className}`}
    >
      <span className="truncate">{short ?? kind}</span>
    </span>
  );
});
