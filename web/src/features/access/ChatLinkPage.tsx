import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate, useSearchParams } from "react-router";
import { ApiError, api } from "../../api/client";
import type { ChatLink } from "../../api/types";
import { EmptyState, SkeletonRows } from "../../components/States";
import { chatAccountText, providerName } from "../../lib/chatLink";
import { errorMessage } from "../../lib/errors";
import { BUTTON, Failure, PRIMARY } from "./parts";

const EXPIRED_HINT = "링크는 10분 동안 한 번만 쓸 수 있습니다. 대화 도구에서 챗봇에게 계정 연결을 다시 요청하세요.";

/**
 * 대화 도구(Slack 등) 계정 연결 확인 화면. 챗봇이 그 사람에게만 보낸 링크(/link/chat?code=…)로 들어온다.
 * 링크를 열기만 해서는 잇지 않고, 로그인한 본인이 연결을 눌러야 잇는다.
 */
export default function ChatLinkPage() {
  const [params] = useSearchParams();
  const code = params.get("code") ?? "";
  const navigate = useNavigate();
  const client = useQueryClient();
  const info = useQuery({ queryKey: ["chat-link-code", code] as const, queryFn: ({ signal }) => api.chatLinkCode(code, signal), enabled: code !== "", retry: false, staleTime: Infinity });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [done, setDone] = useState<ChatLink | null>(null);

  let body;
  if (done) {
    body = (
      <div role="status" className="flex flex-col gap-3">
        <p className="text-base text-ink">{`${chatAccountText(done)} 를 이 계정에 연결했습니다. 이제 ${providerName(done.provider)} 에서 챗봇에게 물으면 이 계정의 권한으로 조회합니다.`}</p>
        <div>
          <Link to="/access?view=mine" className={PRIMARY}>
            내 권한으로 가기
          </Link>
        </div>
      </div>
    );
  } else if (!code) {
    body = <EmptyState title="연결 링크가 아닙니다" hint={EXPIRED_HINT} />;
  } else if (info.isPending) {
    body = <SkeletonRows rows={2} />;
  } else if (info.error) {
    body = info.error instanceof ApiError && info.error.isNotFound ? <EmptyState title="쓸 수 없는 연결 링크" hint={EXPIRED_HINT} /> : <Failure error={info.error} />;
  } else {
    const account = info.data;
    body = (
      <div className="flex flex-col gap-4">
        <p className="text-base font-semibold text-ink">{`${chatAccountText(account)} 를 이 계정에 연결`}</p>
        <p className="text-sm text-ink-2">
          {`연결하면 이 ${providerName(account.provider)} 계정으로 챗봇에게 물을 때 챗봇이 이 KubeScope 계정의 권한 안에서만 조회합니다. 내가 요청한 링크가 아니면 연결하지 마세요. 연결은 내 권한 화면에서 언제든 끊을 수 있습니다.`}
        </p>
        {error ? (
          <p role="alert" className="text-sm font-semibold text-st-error">
            {error instanceof ApiError && error.isNotFound ? EXPIRED_HINT : errorMessage(error)}
          </p>
        ) : null}
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            disabled={busy}
            className={PRIMARY}
            onClick={() => {
              setBusy(true);
              setError(null);
              api.claimChatLink(code).then(
                (link) => {
                  setDone(link);
                  void client.invalidateQueries({ queryKey: ["access", "chat-links"] });
                },
                (err: unknown) => {
                  setError(err);
                  setBusy(false);
                },
              );
            }}
          >
            연결
          </button>
          <button type="button" disabled={busy} className={BUTTON} onClick={() => void navigate("/", { replace: true })}>
            취소
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto flex max-w-[640px] flex-col gap-5 p-4 sm:p-6">
        <section className="rounded-lg border border-line bg-surface" aria-labelledby="chat-link-title">
          <div className="flex min-h-12 items-center border-b border-line px-5 py-2">
            <h2 id="chat-link-title" className="text-base font-bold text-ink">
              대화 도구 계정 연결
            </h2>
          </div>
          <div className="px-5 py-4">{body}</div>
        </section>
      </div>
    </div>
  );
}
