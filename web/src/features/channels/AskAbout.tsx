import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "react-router";
import { api } from "../../api/client";
import { channelsQuery } from "../../api/queries";
import type { ResourceRef } from "../../api/types";
import { BotIcon } from "../../components/icons";
import { kindLabel } from "../../lib/kinds";
import { formatFull, parseTime } from "../../lib/time";
import { useChange } from "../../lib/useChange";
import { FIELD, Failure, PRIMARY } from "../access/parts";

const SUGGEST = ["지금 상태가 왜 이런가요?", "최근에 무엇이 바뀌었나요?", "문제가 있으면 원인과 조치를 알려 주세요."];

/**
 * 보고 있는 리소스(와 과거 시점)를 맥락으로 붙여 챗봇에게 묻는다. 물을 수 있는 채널(channel.ask)이 있을 때만 보인다.
 * 보내면 그 채널로 가서 답을 기다린다. 질문에는 이 리소스로 돌아오는 링크가 붙는다.
 */
export function AskAbout({ resource, at }: { resource: ResourceRef; at: string | null }) {
  const channels = useQuery({ ...channelsQuery(), retry: false });
  const usable = (channels.data?.items ?? []).filter((c) => c.canAsk);
  const [open, setOpen] = useState(false);
  const [channel, setChannel] = useState("");
  const [text, setText] = useState("");
  const change = useChange();
  const client = useQueryClient();
  const navigate = useNavigate();
  if (usable.length === 0) return null;
  const target = channel || usable[0]?.id || "";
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
          await api.channelAsk(target, text.trim(), "", { uid: resource.uid, kind: resource.kind, namespace: resource.namespace, name: resource.name, ...(at ? { at } : {}) });
          await client.invalidateQueries({ queryKey: ["channels"] });
          void navigate(`/channels/${encodeURIComponent(target)}`);
        });
      }}
    >
      <p className="flex items-center gap-1.5 text-sm font-bold text-ink">
        <BotIcon width={16} height={16} />
        챗봇에게 묻기
      </p>
      <p className="text-xs text-ink-2">{`${kindLabel(resource.kind)} ${resource.namespace ? `${resource.namespace}/` : ""}${resource.name} 를 ${when === null ? "지금 상태로" : `${formatFull(when)} 시점으로`} 함께 넘깁니다. 답은 채널에 달립니다.`}</p>
      <textarea value={text} maxLength={1000} rows={3} onChange={(e) => setText(e.target.value)} placeholder="무엇이 궁금한가요?" aria-label="질문" className={`${FIELD} h-auto py-2`} autoFocus />
      <div className="flex flex-wrap gap-1.5">
        {SUGGEST.map((s) => (
          <button key={s} type="button" onClick={() => setText(s)} className="rounded-full border border-line px-2.5 py-0.5 text-xs text-ink-2 hover:border-accent hover:text-accent">
            {s}
          </button>
        ))}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {usable.length > 1 ? (
          <label className="flex items-center gap-1.5 text-xs text-ink-2">
            채널
            <select value={target} onChange={(e) => setChannel(e.target.value)} className={`${FIELD} h-8`}>
              {usable.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
          </label>
        ) : (
          <span className="text-xs text-ink-3">{`채널: ${usable[0]?.name ?? ""}`}</span>
        )}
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
