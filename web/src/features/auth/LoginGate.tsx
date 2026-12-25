import { useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { api, ApiError } from "../../api/client";
import { accessMeQuery, meQuery } from "../../api/queries";
import { errorMessage } from "../../lib/errors";
import { clearInvite, pendingInvite } from "../../lib/invite";
import { loginHref } from "../../lib/login";
import { LocalAuth } from "./LocalAuth";
import { MAIN, PLAIN, Screen } from "./Screen";

const REASONS: Record<string, string> = {
  denied: "로그인은 됐지만 KubeScope를 볼 수 있는 그룹이 아닙니다. 관리자에게 그룹에 넣어 달라고 요청하세요.",
  expired: "로그인 시간이 지났거나 다른 탭에서 다시 로그인을 시작했습니다. 다시 시도하세요.",
  unavailable: "로그인 서버나 저장소에 연결하지 못했습니다. 잠시 뒤 다시 시도하세요.",
  failed: "로그인을 확인하지 못했습니다. 다시 시도하세요.",
};

/** 로그인했지만 KubeScope 사용자로 등록되지 않은 계정. 초대받았으면 여기서 연결한다. */
function Unregistered({ name }: { name: string }) {
  const [token] = useState(pendingInvite);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const run = async (work: () => Promise<void>) => {
    setBusy(true);
    setError("");
    try {
      await work();
      clearInvite();
      window.location.assign(import.meta.env.BASE_URL); // 전에 거부된 응답이 남지 않게 새로 연다
    } catch (err) {
      setError(err instanceof ApiError && err.isNotFound ? "쓸 수 없는 초대입니다. 관리자에게 새 링크를 요청하세요." : errorMessage(err));
      setBusy(false);
    }
  };
  return (
    <Screen title="계정 연결" text={token ? `'${name}' 계정을 초대받은 사용자에 연결합니다. 다른 계정으로 연결하려면 먼저 로그아웃하세요.` : `'${name}' 계정은 아직 등록되지 않았습니다. 관리자에게 초대 링크를 요청하세요.`}>
      {error ? (
        <p role="alert" className="mt-4 text-sm font-semibold text-st-error">
          {error}
        </p>
      ) : null}
      {token ? (
        <button type="button" disabled={busy} onClick={() => void run(() => api.accessChange("POST", "/accept", { token }))} className={`${MAIN} mt-8`}>
          이 계정 연결하기
        </button>
      ) : null}
      <button
        type="button"
        disabled={busy}
        onClick={() => {
          setBusy(true);
          // 초대 값은 남겨 둔다. 다른 계정으로 다시 로그인해 이어서 연결할 수 있다.
          api.logout().then(
            () => window.location.assign(import.meta.env.BASE_URL),
            (err: unknown) => {
              setError(errorMessage(err));
              setBusy(false);
            },
          );
        }}
        className={`${PLAIN} mt-3`}
      >
        로그아웃
      </button>
    </Screen>
  );
}

/**
 * 로그인을 쓰는 설치에서 로그인하지 않았으면 로그인 화면을 보여 준다.
 * 화면을 가리기만 한다. 데이터는 서버가 막으므로, 로그인 상태를 묻지 못하면 화면을 그대로 열고 API 의 오류를 보여 준다.
 */
export function LoginGate({ children }: { children: ReactNode }) {
  const me = useQuery(meQuery());
  const user = me.data?.user;
  const access = useQuery({ ...accessMeQuery(), enabled: Boolean(user) });
  if (me.isPending || (user && access.isPending)) return null;
  if (user && access.error instanceof ApiError && access.error.code === "not_registered") return <Unregistered name={user.name} />;
  if (!me.data?.enabled || user) return <>{children}</>;
  if (me.data.method === "local") return <LocalAuth />;

  const { pathname, search } = window.location;
  const reason = new URLSearchParams(search).get("login");
  return (
    <Screen text="클러스터를 보려면 로그인하세요.">
      {reason ? (
        <p role="alert" className="mt-4 text-sm font-semibold text-st-error">
          {REASONS[reason] ?? REASONS.failed}
        </p>
      ) : null}
      <a href={loginHref(pathname, search)} className={`${MAIN} mt-8`}>
        SSO 로 로그인
      </a>
      <p className="mt-5 text-sm leading-relaxed text-balance text-ink-3">조직 계정 로그인 화면으로 넘어갔다가, 로그인하면 보던 화면으로 돌아옵니다.</p>
    </Screen>
  );
}
