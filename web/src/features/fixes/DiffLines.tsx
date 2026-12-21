import { Fragment, useMemo, type ReactNode } from "react";
import { useDiffColors } from "../../lib/codeColor";
import { diffRows, diffStat, type DiffRow } from "./fixFlow";

/** 사람이 읽는 diff: 줄 머리의 +, - 로 색을 나누고, @@ 머리가 있으면 원래·새 줄 번호를 붙인다. */
export function DiffLines({
  diff,
  path,
  onComment,
  commentable,
  below,
}: {
  diff: string;
  path?: string;
  /** 줄 머리의 + 를 눌렀을 때 (0부터 센 줄). 없으면 + 를 두지 않는다 */
  onComment?: (line: number) => void;
  commentable?: (line: string, kind: DiffRow["kind"]) => boolean;
  /** 그 줄 아래에 둘 것 (댓글) */
  below?: (line: number) => ReactNode;
}) {
  const { add, del } = diffStat(diff);
  const rows = useMemo(() => diffRows(diff), [diff]);
  const colors = useDiffColors(path, rows);
  const numbered = rows.some((r) => r.o || r.n);
  // 파일이 하나면 이름은 위에 있으므로 ---·+++ 줄을 다시 보이지 않는다
  const oneFile = Boolean(path) && rows.filter((r) => r.kind === "head" && r.l.startsWith("+++")).length === 1;
  return (
    <div className="overflow-hidden rounded-md border border-line">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-line bg-raised px-3 py-2 text-xs">
        <span className="min-w-0 flex-1 truncate font-mono font-semibold text-ink">
          {path || "바뀌는 줄"}
        </span>
        <span className="tnum font-bold text-st-healthy">+{add}</span>
        <span className="tnum font-bold text-st-error">−{del}</span>
        <button
          type="button"
          onClick={() => void navigator.clipboard?.writeText(diff)}
          className="rounded border border-line-strong bg-surface px-2 py-0.5 font-semibold text-ink-2 hover:text-ink"
        >
          복사
        </button>
      </div>
      <div
        role="group"
        aria-label="바뀌는 줄"
        className="overflow-auto bg-surface py-1 font-mono text-xs leading-5"
      >
        {rows.map((r, i) => {
          if (oneFile && r.kind === "head" && !r.l.startsWith("@@")) return null;
          const cls =
            r.kind === "add"
              ? "bg-st-healthy-soft text-st-healthy"
              : r.kind === "del"
                ? "bg-st-error-soft text-st-error"
                : r.kind === "head"
                  ? "text-ink-3"
                  : "text-ink";
          return (
            <Fragment key={i}>
            <div className={`group flex ${cls}`}>
              {onComment ? (
                <span className="flex w-6 shrink-0 items-center justify-center">
                  {commentable?.(r.l, r.kind) ? (
                    <button
                      type="button"
                      aria-label={`${i + 1}번째 줄에 댓글`}
                      onClick={() => onComment(i)}
                      className="size-5 rounded bg-accent text-sm leading-none font-bold text-accent-ink opacity-0 group-hover:opacity-100 focus-visible:opacity-100 pointer-coarse:opacity-100"
                    >
                      +
                    </button>
                  ) : null}
                </span>
              ) : null}
              {numbered ? (
                <span
                  aria-hidden
                  className="tnum w-20 shrink-0 pr-2 text-right text-ink-3 select-none"
                >
                  <span className="inline-block w-8">{r.o}</span>
                  <span className="inline-block w-8">{r.n}</span>
                </span>
              ) : null}
              <span
                className="block px-3 whitespace-pre"
                data-diff={
                  r.kind === "add"
                    ? "add"
                    : r.kind === "del"
                      ? "del"
                      : undefined
                }
              >
                {colors?.[i]?.length ? (
                  <>
                    {r.l[0]}
                    {colors[i]?.map((c, k) => (
                      <span key={k} className={c.cls || "text-ink"}>
                        {c.text}
                      </span>
                    ))}
                  </>
                ) : (
                  r.l || " "
                )}
              </span>
            </div>
            {below?.(i)}
            </Fragment>
          );
        })}
      </div>
    </div>
  );
}
