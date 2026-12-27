import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router";
import { accessMeQuery, githubMeQuery } from "../../api/queries";
import { startGitHubLink } from "../../lib/githubLink";
import { useChange } from "../../lib/useChange";
import { hasFeature } from "../../lib/access";
import { appForRepo } from "./fixFlow";

/**
 * 수정안 PR 에 내 이름으로 리뷰를 달 GitHub 계정. 저장소 주인의 앱으로 이은 계정을 보이고, 없으면 잇는 버튼을 둔다.
 */
/** 보일 것이 없으면 상자도 그리지 않는다 (className 은 감싸는 상자) */
export function GitHubViewer({ repo, className = "" }: { repo: string; className?: string }) {
  const me = useQuery(githubMeQuery());
  const change = useChange();
  const app = appForRepo(me.data?.apps ?? [], repo);
  const access = useQuery({ ...accessMeQuery(), retry: false });
  if (!me.data) return null;
  const root = hasFeature(access.data, "setting.github");
  // 이 화면에서 리뷰를 쓸 수 없는 까닭과 할 일 (최고 관리자만 연결 화면을 연다)
  const blocked = !me.data.available
    ? "GitHub App 이 연결되지 않아 PR 리뷰는 GitHub 에서만 쓸 수 있습니다."
    : !app
      ? `이 저장소(${repo.split("/")[0] ?? repo})에 연결된 GitHub App 이 없어 PR 리뷰는 GitHub 에서만 쓸 수 있습니다.`
      : !app.ready
        ? "GitHub App 에 계정 잇기 설정(client secret)이 아직 없어 내 이름으로 리뷰를 쓸 수 없습니다."
        : null;
  if (blocked) {
    return (
      <p className={`text-sm text-ink-3 ${className}`}>
        {blocked}{" "}
        {root ? (
          <Link to="/access?view=github" className="font-bold text-accent hover:underline">
            저장소 연결
          </Link>
        ) : (
          "관리자에게 연결을 요청하세요."
        )}
      </p>
    );
  }
  if (!app) return null;
  if (app.login) {
    return (
      <p className={`text-sm text-ink-2 ${className}`}>
        {"리뷰는 "}
        <span className="font-semibold text-ink">{`@${app.login}`}</span>
        {" 로 답니다 · "}
        <Link to="/access?view=mine" className="text-accent underline underline-offset-2">
          계정 관리
        </Link>
      </p>
    );
  }
  return (
    <div className={`flex flex-col gap-1.5 ${className}`}>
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
