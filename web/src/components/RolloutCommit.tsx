import type { Rollout } from "../api/types";
import { shortRevision } from "../lib/replay";

/** 어느 커밋의 배포였나. 원본 커밋(앱 저장소)을 찾았으면 그것을 앞세운다. 모르면 ReplicaSet 이름만. 행 전체가 링크라 여기에는 링크를 두지 않는다. */
export function RolloutCommit({ rollout }: { rollout: Rollout }) {
  const o = rollout.origin;
  if (!o) {
    return (
      <span className="truncate text-sm text-ink-2" title={rollout.replicaSet.name}>
        {rollout.replicaSet.name}
      </span>
    );
  }
  const shown = o.commit?.source ?? o.commit;
  const refs = shown ? [...shown.pulls.map((p) => `PR #${p.number}`), ...(shown.issues ?? []).map((i) => `이슈 #${i.number}`)] : [];
  return (
    <span className="flex min-w-0 flex-col" data-testid="rollout-commit">
      <span className="truncate text-sm text-ink" title={shown?.title}>
        <span className="font-mono font-bold">{shortRevision(shown?.sha ?? o.revision)}</span>
        {shown ? ` ${shown.title}` : ""}
      </span>
      <span className="truncate text-xs text-ink-3" title={rollout.replicaSet.name}>
        {refs.length > 0 ? `${refs.join(" · ")} · ` : shown ? "직접 커밋 · " : ""}
        {rollout.replicaSet.name}
      </span>
    </span>
  );
}
