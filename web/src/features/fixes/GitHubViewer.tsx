import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router";
import { githubMeQuery } from "../../api/queries";
import { startGitHubLink } from "../../lib/githubLink";
import { useChange } from "../../lib/useChange";
import { appForRepo } from "./fixFlow";

/**
 * 수정안 PR 에 내 이름으로 리뷰를 달 GitHub 계정. 저장소 주인의 앱으로 이은 계정을 보이고, 없으면 잇는 버튼을 둔다.
 */
export function GitHubViewer({ repo }: { repo: string }) {
  const me = useQuery(githubMeQuery());
  const change = useChange();
  const app = appForRepo(me.data?.apps ?? [], repo);
  if (!me.data?.available || !app) return null;
  if (app.login) {
    return (
      <p className="text-sm text-ink-2">
        {"리뷰는 "}
        <span className="font-semibold text-ink">{`@${app.login}`}</span>
        {" 로 답니다 · "}
        <Link to="/access?view=mine" className="text-accent underline underline-offset-2">
          계정 관리
        </Link>
      </p>
    );
  }
  if (!app.ready) return null;
  return (
    <div className="flex flex-col gap-1.5">
      <p className="text-sm text-ink-2">GitHub 계정을 이으면 이 화면에서 내 이름으로 줄 댓글과 리뷰를 답니다.</p>
      <button
        type="button"
        disabled={change.isPending}
        onClick={() => change.mutate(() => startGitHubLink(app.id))}
        className="inline-flex h-8 w-fit items-center rounded-md border border-line-strong bg-surface px-3 text-sm font-bold text-ink hover:bg-raised disabled:opacity-50"
      >
        GitHub 계정 잇기
      </button>
      {change.error ? (
        <p role="alert" className="text-sm font-semibold text-st-error">
          잇기를 시작하지 못했습니다.
        </p>
      ) : null}
    </div>
  );
}
