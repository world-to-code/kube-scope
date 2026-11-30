import type { ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { meQuery } from "../../api/queries";
import { loginHref } from "../../lib/login";

const REASONS: Record<string, string> = {
  denied: "로그인은 됐지만 KubeScope를 볼 수 있는 그룹이 아닙니다. 관리자에게 그룹에 넣어 달라고 요청하세요.",
  expired: "로그인 시간이 지났거나 다른 탭에서 다시 로그인을 시작했습니다. 다시 시도하세요.",
  unavailable: "로그인 서버나 저장소에 연결하지 못했습니다. 잠시 뒤 다시 시도하세요.",
  failed: "로그인을 확인하지 못했습니다. 다시 시도하세요.",
};

/**
 * 로그인을 쓰는 설치에서 로그인하지 않았으면 로그인 화면을 보여 준다.
 * 화면을 가리기만 한다. 데이터는 서버가 막으므로, 로그인 상태를 묻지 못하면 화면을 그대로 열고 API 의 오류를 보여 준다.
 */
export function LoginGate({ children }: { children: ReactNode }) {
  const me = useQuery(meQuery());
  if (me.isPending) return null;
  if (!me.data?.enabled || me.data.user) return <>{children}</>;

  const { pathname, search } = window.location;
  const reason = new URLSearchParams(search).get("login");
  return (
    <main className="grid h-full min-h-screen place-items-center bg-bg p-6">
      <div className="w-full max-w-[400px] rounded-lg border border-line-strong bg-surface p-8">
        <h1 className="display text-2xl text-ink">KubeScope</h1>
        <p className="mt-2 text-base text-ink-2">클러스터를 보려면 로그인하세요.</p>
        {reason ? (
          <p role="alert" className="mt-4 text-sm font-semibold text-st-error">
            {REASONS[reason] ?? REASONS.failed}
          </p>
        ) : null}
        <a href={loginHref(pathname, search)} className="mt-6 inline-flex h-11 w-full items-center justify-center rounded-md bg-accent px-4 text-base font-bold text-surface hover:opacity-90">
          로그인
        </a>
      </div>
    </main>
  );
}
