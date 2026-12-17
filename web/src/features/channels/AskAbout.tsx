import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "../../api/client";
import { roomAccessQuery } from "../../api/queries";
import type { ResourceRef } from "../../api/types";
import { BotIcon } from "../../components/icons";
import { kindLabel } from "../../lib/kinds";
import { formatFull, parseTime } from "../../lib/time";
import { useChange } from "../../lib/useChange";
import { FIELD, Failure, PRIMARY } from "../access/parts";
import { useChatDock } from "../../lib/chatDock";
import { BotNotice } from "./BotNotice";

const SUGGEST = ["지금 상태가 왜 이런가요?", "최근에 무엇이 바뀌었나요?", "문제가 있으면 원인과 조치를 알려 주세요."];

/**
 * 보고 있는 리소스(와 과거 시점)를 맥락으로 붙여 챗봇에게 묻는다. 챗봇을 쓸 수 있는 사람(어디서든 channel.ask)에게만 보인다.
 * 보낸 뒤에는 화면을 옮기지 않고 그 질문방을 오른쪽 대화 창에 연다.
 * 채널을 고르지 않는다: 이 리소스의 그래프마다 나만 보는 질문방이 저절로 생기고, 같은 그래프면 그 방을 다시 쓴다.
 * 챗봇은 묻는 사람의 권한으로, 그 네임스페이스 안에서만 조회한다.
 */
export function AskAbout({ resource, at }: { resource: ResourceRef; at: string | null }) {
  const access = useQuery(roomAccessQuery());
  const [open, setOpen] = useState(false);
  const [text, setText] = useState("");
  const change = useChange();
  const client = useQueryClient();
  const dock = useChatDock();
  if (!access.data?.canAsk || !resource.namespace) return null;
  const when = parseTime(at);
  const button = "inline-flex h-9 items-center gap-2 rounded-md border border-line-strong bg-surface px-3 text-sm font-bold text-ink hover:border-accent hover:bg-accent hover:text-accent-ink";
  if (!open) {
    return (
      <button type="button" onClick={() => setOpen(true)} title="이 리소스를 맥락으로 붙여 챗봇에게 묻습니다" className={button}>
        <BotIcon width={16} height={16} />
        챗봇에게 묻기
      </button>
    );
  }
  return (
    <form
      aria-label="챗봇에게 묻기"
      className="flex w-full flex-col gap-2 rounded-lg border border-line bg-raised p-3"
      onSubmit={(e) => {
        e.preventDefault();
        change.mutate(async () => {
          const made = await api.roomAsk(text.trim(), { uid: resource.uid, kind: resource.kind, namespace: resource.namespace, name: resource.name, ...(at ? { at } : {}) });
          await client.invalidateQueries({ queryKey: ["channels"] });
          // 화면을 옮기지 않고 그 질문방을 오른쪽 대화 창에 연다 (보던 리소스를 그대로 둔다).
          dock.show(made.channel);
          setText("");
          setOpen(false);
        });
      }}
    >
      <BotNotice what="질문" />
      <p className="flex items-center gap-1.5 text-sm font-bold text-ink">
        <BotIcon width={16} height={16} />
        챗봇에게 묻기
      </p>
      <p className="text-xs text-ink-2">{`${kindLabel(resource.kind)} ${resource.namespace}/${resource.name} 를 ${when === null ? "지금 상태로" : `${formatFull(when)} 시점으로`} 함께 넘깁니다.`}</p>
      <textarea value={text} maxLength={1000} rows={3} onChange={(e) => setText(e.target.value)} placeholder="무엇이 궁금한가요?" aria-label="질문" className={`${FIELD} h-auto py-2`} autoFocus />
      <div className="flex flex-wrap gap-1.5">
        {SUGGEST.map((s) => (
          <button key={s} type="button" onClick={() => setText(s)} className="rounded-full border border-line px-2.5 py-0.5 text-xs text-ink-2 hover:border-accent hover:text-accent">
            {s}
          </button>
        ))}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <span className="min-w-0 flex-1 text-xs text-ink-3">{`답은 이 리소스의 질문방(나만 봄)에 달리고, 오른쪽 대화 창에서 이어집니다. 챗봇은 내 권한으로 ${resource.namespace} 네임스페이스 안에서만 조회합니다.`}</span>
        <span className="ml-auto flex gap-2">
          <button type="button" onClick={() => setOpen(false)} className="h-8 rounded-md px-3 text-sm text-ink-2 hover:bg-surface">
            취소
          </button>
          <button type="submit" disabled={!text.trim() || change.isPending} className={`${PRIMARY} h-8`}>
            보내기
          </button>
        </span>
      </div>
      <Failure error={change.error} />
    </form>
  );
}
