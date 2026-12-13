import { useQuery } from "@tanstack/react-query";
import { api } from "../../api/client";
import { chatLinksQuery } from "../../api/queries";
import { chatAccountText } from "../../lib/chatLink";
import { formatFull, parseTime } from "../../lib/time";
import { Confirm, Failure } from "./parts";

/**
 * 내 계정에 이어진 대화 도구(Slack 등) 계정. 그 계정으로 챗봇에게 물으면 챗봇이 내 권한 안에서 조회한다.
 * 잇기는 대화 도구에서 챗봇이 보낸 일회용 링크로만 한다 (이름이나 메일로 저절로 잇지 않는다).
 */
export function ChatLinks() {
  const list = useQuery(chatLinksQuery());
  const items = list.data?.items ?? [];
  return (
    <section className="rounded-lg border border-line bg-surface" aria-labelledby="chat-links-title">
      <div className="flex min-h-12 flex-wrap items-center justify-between gap-2 border-b border-line px-5 py-2">
        <h3 id="chat-links-title" className="text-base font-bold text-ink">{`대화 도구 계정 ${items.length}개`}</h3>
      </div>
      <div className="flex flex-col gap-3 px-5 py-4">
        <p className="text-sm text-ink-2">
          이어진 계정으로 챗봇에게 물으면 챗봇이 내 권한 안에서만 조회합니다. 연결하려면 대화 도구에서 챗봇에게 계정 연결을 요청하고, 챗봇이 보낸 링크를 이 브라우저에서 엽니다.
        </p>
        <Failure error={list.error} />
        {items.length === 0 && list.isSuccess ? <p className="text-sm text-ink-3">이어진 계정이 없습니다.</p> : null}
        {items.length > 0 ? (
          <ul className="flex flex-col divide-y divide-line rounded-md border border-line">
            {items.map((l) => {
              const at = parseTime(l.createdAt);
              return (
                <li key={l.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2.5">
                  <div className="min-w-0">
                    <p className="font-semibold break-all text-ink">{chatAccountText(l)}</p>
                    <p className="text-sm text-ink-3">{`연결 ${at === null ? l.createdAt : formatFull(at)}`}</p>
                  </div>
                  <Confirm label="연결 끊기" name={chatAccountText(l)} warning="이 계정으로 물으면 챗봇은 내 권한을 쓰지 않습니다." run={() => api.removeChatLink(l.id)} />
                </li>
              );
            })}
          </ul>
        ) : null}
      </div>
    </section>
  );
}
