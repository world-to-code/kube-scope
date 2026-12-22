import type { GitCommit, ResourceOrigin, ResourceRef } from "../../api/types";
import { TimeText } from "../../components/TimeText";
import { kindLabel } from "../../lib/kinds";
import { commitUrl, shortRevision } from "../../lib/replay";
import { deployer } from "../../lib/rollouts";

/** 커밋에 딸린 PR 과 이슈를 한 줄씩. PR 이 없으면 직접 들어간 커밋이라고 적는다. */
function RefList({ commit, label }: { commit: GitCommit; label: string }) {
  const issues = commit.issues ?? [];
  const link = "font-semibold text-accent underline-offset-2 hover:underline";
  return (
    <>
      {commit.pulls.length > 0 ? (
        <ul aria-label={label} className="flex flex-col gap-0.5">
          {commit.pulls.map((p) => (
            <li key={p.number}>
              <a href={p.url} target="_blank" rel="noreferrer" className={link}>
                {`PR #${p.number}`}
              </a>{" "}
              <span className="text-ink">{p.title}</span>
              <span className="text-ink-3">{p.author ? ` — ${p.author}` : ""}</span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-xs text-ink-3">PR 없이 브랜치에 직접 들어간 커밋입니다.</p>
      )}
      {issues.length > 0 ? (
        <ul aria-label="관련 이슈" className="flex flex-col gap-0.5">
          {issues.map((i) => (
            <li key={i.number}>
              <a href={i.url} target="_blank" rel="noreferrer" className={link}>
                {`이슈 #${i.number}`}
              </a>{" "}
              <span className="text-ink">{i.title}</span>
              <span className="text-ink-3">{` — ${i.state === "closed" ? "닫힘" : "열림"}`}</span>
            </li>
          ))}
        </ul>
      ) : null}
    </>
  );
}

/** 배포 저장소의 커밋이 가리키는 앱 저장소의 원본 커밋. */
function SourceCommit({ commit }: { commit: GitCommit }) {
  return (
    <div data-testid="origin-source" className="rounded-md border border-line bg-raised px-3 py-2">
      <p>
        원본 커밋{" "}
        <a href={commit.url} target="_blank" rel="noreferrer" className="font-mono font-bold text-accent underline-offset-2 hover:underline">
          {`${commit.repo}@${shortRevision(commit.sha)}`}
        </a>{" "}
        <span className="font-semibold text-ink">{commit.title}</span>
        <span className="text-ink-3">{` — ${commit.author}`}</span>
      </p>
      <RefList commit={commit} label="원본 커밋을 넣은 PR" />
    </div>
  );
}

/**
 * 배포 출처: 이 리소스가 만들어질 때 적용돼 있던 Argo CD 나 Flux 배포와 그 커밋·PR.
 * 커밋 제목과 PR 은 저장소 연결(GitHub App)이 그 저장소를 읽을 수 있을 때만 온다. 없으면 커밋 번호만 보인다.
 */
export function OriginSection({ origin, current, onSelect }: { origin: ResourceOrigin; current: ResourceRef; onSelect: (r: ResourceRef) => void }) {
  const url = origin.commit?.url ?? commitUrl(origin.repoURL, origin.revision);
  const sameAnchor = origin.anchor.uid === current.uid;
  return (
    <div className="flex flex-col gap-1.5 text-sm text-ink-2" data-testid="origin">
      <p>
        커밋{" "}
        {url ? (
          <a href={url} target="_blank" rel="noreferrer" className="font-mono font-bold text-accent underline-offset-2 hover:underline">
            {shortRevision(origin.revision)}
          </a>
        ) : (
          <span className="font-mono font-bold text-ink">{shortRevision(origin.revision)}</span>
        )}
        {origin.commit ? (
          <>
            {" "}
            <span className="font-semibold text-ink">{origin.commit.title}</span>
            <span className="text-ink-3">{` — ${origin.commit.author}`}</span>
          </>
        ) : null}
      </p>
      {origin.commit ? <RefList commit={origin.commit} label="이 커밋을 넣은 PR" /> : null}
      {origin.commit?.source ? <SourceCommit commit={origin.commit.source} /> : null}
      {origin.change ? (
        <div data-testid="origin-change" className="rounded-md border border-line bg-raised px-3 py-2">
          <p>
            {"이 앱을 바꾼 커밋 "}
            <a href={origin.change.url} target="_blank" rel="noreferrer" className="font-mono font-bold text-accent underline-offset-2 hover:underline">
              {shortRevision(origin.change.sha)}
            </a>{" "}
            <span className="font-semibold text-ink">{origin.change.title}</span>
            <span className="text-ink-3">{` — ${origin.change.author}`}</span>
          </p>
          <p className="text-xs text-ink-3">{`위 배포 커밋은 이 앱의 경로(${origin.path ?? ""})를 바꾸지 않았습니다. 저장소의 최신 커밋에 맞추므로, 이 앱의 내용은 이 커밋에서 마지막으로 바뀌었습니다.`}</p>
          <RefList commit={origin.change} label="이 커밋을 넣은 PR" />
          {origin.change.source ? <SourceCommit commit={origin.change.source} /> : null}
        </div>
      ) : null}
      <p className="text-ink-3">
        {deployer(origin.application).label}{" "}
        <button type="button" onClick={() => onSelect(origin.application)} className="font-bold text-accent hover:underline">
          {origin.application.name}
        </button>
        {origin.via ? (
          <>
            {" 이 관리하는 "}
            <button type="button" onClick={() => onSelect(origin.via as ResourceRef)} className="font-bold text-accent hover:underline">
              {`${kindLabel(origin.via.kind)} ${origin.via.name}`}
            </button>
            {" 아래"}
          </>
        ) : (
          " 이 직접 관리"
        )}
        {" · 배포 "}
        <TimeText iso={origin.deployedAt} relative />
      </p>
      <p className="text-xs text-ink-3">
        {sameAnchor ? "이 리소스를 처음 본 때" : `${kindLabel(origin.anchor.kind)} ${origin.anchor.name} 을 처음 본 때`}에 적용돼 있던 배포입니다. 수집을 시작하기 전부터 있던 리소스는 실제 생성보다 늦게 잡힐 수 있습니다.
      </p>
    </div>
  );
}
