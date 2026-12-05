import type { ReactNode } from "react";
import type { Rollout, StoryDeploy } from "../api/types";
import { commitUrl, shortRevision } from "../lib/replay";

// 줄 전체가 재연으로 가는 링크(늘린 링크)라서, 이 안의 링크는 그 위에 올려 따로 눌리게 한다.
const LINK = "relative z-10 text-accent underline-offset-2 hover:underline";

/**
 * 어느 커밋의 배포였나. 원본 커밋(앱 저장소)을 찾았으면 그것을 앞세운다. 모르면 ReplicaSet 이름만.
 * 커밋 번호, PR, 이슈는 GitHub 로 가는 링크다 (새 탭).
 */
export function RolloutCommit({ rollout }: { rollout: Rollout }) {
  if (!rollout.origin) {
    return (
      <span className="truncate text-sm text-ink-2" title={rollout.replicaSet.name}>
        {rollout.replicaSet.name}
      </span>
    );
  }
  return <DeployCommit deploy={rollout.origin} sub={rollout.replicaSet.name} />;
}

/** 배포 커밋 한 줄 + 아래 작은 줄(PR·이슈 링크와 sub). 배포 기록의 ReplicaSet 줄과 Argo CD 동기화 줄이 함께 쓴다. */
export function DeployCommit({ deploy: o, sub, subTitle }: { deploy: StoryDeploy; sub: ReactNode; subTitle?: string }) {
  const shown = o.commit?.source ?? o.commit;
  const sha = shortRevision(shown?.sha ?? o.revision);
  const url = shown?.url || commitUrl(o.repoURL, o.revision);
  const refs = shown ? [...shown.pulls.map((p) => ({ key: `p${p.number}`, text: `PR #${p.number}`, url: p.url, title: p.title })), ...(shown.issues ?? []).map((i) => ({ key: `i${i.number}`, text: `이슈 #${i.number}`, url: i.url, title: i.title }))] : [];
  return (
    <span className="flex min-w-0 flex-col" data-testid="rollout-commit">
      <span className="truncate text-sm text-ink" title={shown?.title}>
        {url ? (
          <a href={url} target="_blank" rel="noreferrer" aria-label={`커밋 ${sha}`} className={`font-mono font-bold ${LINK}`}>
            {sha}
          </a>
        ) : (
          <span className="font-mono font-bold">{sha}</span>
        )}
        {shown ? ` ${shown.title}` : ""}
      </span>
      <span className="truncate text-xs text-ink-3" title={subTitle ?? (typeof sub === "string" ? sub : undefined)}>
        {refs.map((r) => (
          <span key={r.key}>
            <a href={r.url} target="_blank" rel="noreferrer" title={r.title} className={`font-semibold ${LINK}`}>
              {r.text}
            </a>
            {" · "}
          </span>
        ))}
        {refs.length === 0 && shown ? "직접 커밋 · " : ""}
        {sub}
      </span>
    </span>
  );
}
