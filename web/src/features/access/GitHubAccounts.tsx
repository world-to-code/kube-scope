import { useQuery } from "@tanstack/react-query";
import { useSearchParams } from "react-router";
import { api } from "../../api/client";
import { githubMeQuery } from "../../api/queries";
import type { GitHubMeApp } from "../../api/types";
import { formatFull, parseTime } from "../../lib/time";
import { githubLinkResult, startGitHubLink } from "../../lib/githubLink";
import { useChange } from "../../lib/useChange";
import { BUTTON, Confirm, Failure, PRIMARY } from "./parts";

/**
 * 내 GitHub 계정. 이으면 수정안 화면에서 내 이름으로 PR 에 리뷰와 댓글을 단다.
 * 앱(조직·계정마다 하나)마다 따로 잇는다. 토큰은 서버에 잠가 두고 이 화면에는 오지 않는다.
 */
export function GitHubAccounts() {
  const me = useQuery(githubMeQuery());
  const [params, setParams] = useSearchParams();
  const result = githubLinkResult(params.get("github"));
  if (!me.data) return null;
  if (!me.data.available || me.data.apps.length === 0)
    return (
      <section className="rounded-lg border border-line bg-surface px-5 py-4" aria-label="GitHub 계정">
        <h3 className="text-base font-bold text-ink">GitHub 계정</h3>
        <p className="mt-1 text-sm text-ink-2">
          아직 연결된 GitHub App 이 없어 이을 계정이 없습니다. 최고 관리자가 저장소를 연결하면, 여기서 GitHub 계정을 이어 수정안 화면에서 내 이름으로 PR 에 리뷰를 답니다.
        </p>
      </section>
    );
  const linked = me.data.apps.filter((a) => a.login).length;
  return (
    <section className="rounded-lg border border-line bg-surface" aria-labelledby="github-accounts-title">
      <div className="flex min-h-12 flex-wrap items-center justify-between gap-2 border-b border-line px-5 py-2">
        <h3 id="github-accounts-title" className="text-base font-bold text-ink">{`GitHub 계정 ${linked}개`}</h3>
      </div>
      <div className="flex flex-col gap-3 px-5 py-4">
        <p className="text-sm text-ink-2">
          GitHub 계정을 이으면 수정안 화면에서 내 이름으로 PR 에 줄 댓글과 리뷰를 답니다. GitHub 에서 그 저장소에 할 수 없는 일은 여기서도 할 수 없습니다.
        </p>
        {result ? (
          <div role="status" className={`flex flex-wrap items-center gap-3 rounded-md border px-3 py-2 text-sm ${result.ok ? "border-st-healthy bg-st-healthy-soft" : "border-st-error bg-st-error-soft"}`}>
            <p className="min-w-0 flex-1 font-semibold text-ink">{result.text}</p>
            <button
              type="button"
              className={BUTTON}
              onClick={() => {
                const next = new URLSearchParams(params);
                next.delete("github");
                setParams(next, { replace: true });
              }}
            >
              닫기
            </button>
          </div>
        ) : null}
        <Failure error={me.error} />
        <ul className="flex flex-col divide-y divide-line rounded-md border border-line">
          {me.data.apps.map((a) => (
            <Account key={a.id} app={a} />
          ))}
        </ul>
      </div>
    </section>
  );
}

function Account({ app }: { app: GitHubMeApp }) {
  const change = useChange();
  const linkedAt = parseTime(app.linkedAt ?? "");
  return (
    <li aria-label={`${app.owner} 의 GitHub App`} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2.5">
      <div className="min-w-0">
        <p className="font-semibold break-all text-ink">
          {app.login ? `@${app.login}` : "이어지지 않음"}
          <span className="ml-2 text-xs font-semibold text-ink-3">{`${app.owner} 저장소용 앱 (${app.slug})`}</span>
        </p>
        <p className="text-sm text-ink-3">
          {app.login && linkedAt !== null ? `연결 ${formatFull(linkedAt)}` : app.ready ? "잇기를 누르면 GitHub 가 허락을 묻습니다." : "관리자가 이 앱의 계정 연결을 아직 켜지 않았습니다."}
        </p>
      </div>
      {app.login ? (
        <Confirm label="연결 끊기" name={`@${app.login}`} warning="GitHub 에서도 이 앱에 준 허락을 거둡니다." run={() => api.accessChange("DELETE", `/me/github/${app.id}`)} />
      ) : app.ready ? (
        <div className="flex items-center gap-2">
          <button type="button" className={PRIMARY} disabled={change.isPending} onClick={() => change.mutate(() => startGitHubLink(app.id))}>
            GitHub 계정 잇기
          </button>
          <Failure error={change.error} />
        </div>
      ) : null}
    </li>
  );
}
