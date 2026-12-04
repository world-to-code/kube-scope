import type { ResourceOrigin, ResourceRef } from "../../api/types";
import { TimeText } from "../../components/TimeText";
import { kindLabel } from "../../lib/kinds";
import { commitUrl, shortRevision } from "../../lib/replay";

/**
 * 어디서 왔나: 이 리소스가 만들어질 때 적용돼 있던 Argo CD 배포와 그 커밋·PR.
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
      {origin.commit && origin.commit.pulls.length > 0 ? (
        <ul aria-label="이 커밋을 넣은 PR" className="flex flex-col gap-0.5">
          {origin.commit.pulls.map((p) => (
            <li key={p.number}>
              <a href={p.url} target="_blank" rel="noreferrer" className="font-semibold text-accent underline-offset-2 hover:underline">
                {`PR #${p.number}`}
              </a>{" "}
              <span className="text-ink">{p.title}</span>
              <span className="text-ink-3">{p.author ? ` — ${p.author}` : ""}</span>
            </li>
          ))}
        </ul>
      ) : null}
      {origin.commit?.source ? (
        <div data-testid="origin-source" className="rounded-md border border-line bg-raised px-3 py-2">
          <p>
            원본 커밋{" "}
            <a href={origin.commit.source.url} target="_blank" rel="noreferrer" className="font-mono font-bold text-accent underline-offset-2 hover:underline">
              {`${origin.commit.source.repo}@${shortRevision(origin.commit.source.sha)}`}
            </a>{" "}
            <span className="font-semibold text-ink">{origin.commit.source.title}</span>
            <span className="text-ink-3">{` — ${origin.commit.source.author}`}</span>
          </p>
          {origin.commit.source.pulls.length > 0 ? (
            <ul aria-label="원본 커밋을 넣은 PR" className="mt-1 flex flex-col gap-0.5">
              {origin.commit.source.pulls.map((p) => (
                <li key={p.number}>
                  <a href={p.url} target="_blank" rel="noreferrer" className="font-semibold text-accent underline-offset-2 hover:underline">
                    {`PR #${p.number}`}
                  </a>{" "}
                  <span className="text-ink">{p.title}</span>
                  <span className="text-ink-3">{p.author ? ` — ${p.author}` : ""}</span>
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      ) : null}
      <p className="text-ink-3">
        Argo CD 앱{" "}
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
