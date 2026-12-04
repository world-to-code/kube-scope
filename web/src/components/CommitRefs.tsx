import type { GitCommit } from "../api/types";

const LINK = "font-semibold text-accent underline-offset-2 hover:underline";

/**
 * 커밋 하나에 딸린 것: 넣은 PR, 가리키는 이슈. PR 이 없으면 브랜치에 직접 들어간 커밋이라고 적는다.
 * 한 줄로 흐르게 그린다 (배포 줄, 상세 구역이 같이 쓴다).
 */
export function CommitRefs({ commit }: { commit: GitCommit }) {
  const issues = commit.issues ?? [];
  return (
    <span data-testid="commit-refs" className="inline-flex flex-wrap items-baseline gap-x-2">
      {commit.pulls.length === 0 ? <span className="text-xs text-ink-3">PR 없이 직접 커밋</span> : null}
      {commit.pulls.map((p) => (
        <a key={`p${p.number}`} href={p.url} target="_blank" rel="noreferrer" title={p.title} className={LINK}>
          {`PR #${p.number}`}
        </a>
      ))}
      {issues.map((i) => (
        <a key={`i${i.number}`} href={i.url} target="_blank" rel="noreferrer" title={`${i.title} (${i.state === "closed" ? "닫힘" : "열림"})`} className={LINK}>
          {`이슈 #${i.number}`}
        </a>
      ))}
    </span>
  );
}
