import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { api } from "../../api/client";
import type { Channel, ChannelMessage } from "../../api/types";
import { type Thread, threads } from "./threads";
import { formatFull, formatRelative, parseTime } from "../../lib/time";
import { useChange } from "../../lib/useChange";
import { BUTTON, FIELD, Failure, PRIMARY } from "../access/parts";

/** 챗봇이 가져가지 않은 질문을 "받지 못함" 으로 보는 시간. 서버(askPickup)와 같다. */
const PICKUP_MS = 10 * 60_000;
/** 가져간 뒤 답이 이보다 늦으면 "늦어짐" 으로 본다 (조사는 몇 분 걸린다). */
const ANSWER_MS = 15 * 60_000;
const ASK_MAX = 1000;

/** 스레드의 마지막 질문에 답이 왔는지. 답은 질문 뒤에 생긴 글(ID 가 큼)이다. */
function waiting(t: Thread, now: number): string | null {
  const q = [...t.items].reverse().find((m) => m.kind === "question");
  if (!q || t.items.some((m) => m.kind === "answer" && m.id > q.id)) return null;
  const age = now - (parseTime(q.createdAt) ?? now);
  if (q.status === "asked" && age > PICKUP_MS) return "챗봇이 이 질문을 받지 못했습니다. 챗봇(kube-chatops) 연결을 관리자에게 확인해 주세요.";
  if (age > ANSWER_MS) return "답이 늦어지고 있습니다. 챗봇 쪽에서 실패했을 수 있습니다.";
  return q.status === "taken" ? "챗봇이 답을 준비하고 있습니다…" : "챗봇에게 보내는 중입니다…";
}

export function Conversations({ channel, items, now }: { channel: Channel; items: ChannelMessage[]; now: number }) {
  const list = threads(items);
  const [reply, setReply] = useState("");
  if (!channel.canAsk && list.length === 0) return null;
  return (
    <section className="rounded-lg border border-line bg-surface" aria-labelledby="ask-title">
      <h2 id="ask-title" className="border-b border-line px-5 py-3 text-base font-bold text-ink">
        챗봇에게 묻기
      </h2>
      {channel.canAsk ? <Composer channel={channel} thread="" /> : null}
      {list.length > 0 ? (
        <ul className="flex flex-col divide-y divide-line border-t border-line">
          {list.slice(0, 20).map((t) => (
            <li key={t.id} className="flex flex-col gap-2 px-5 py-3">
              {t.items.map((m) => (
                <Bubble key={m.id} m={m} now={now} />
              ))}
              {(() => {
                const w = waiting(t, now);
                return w ? (
                  <p role="status" className="text-sm text-ink-3">
                    {w}
                  </p>
                ) : null;
              })()}
              {channel.canAsk ? (
                reply === t.id ? (
                  <Composer channel={channel} thread={t.id} onDone={() => setReply("")} />
                ) : (
                  <div>
                    <button type="button" className={BUTTON} onClick={() => setReply(t.id)}>
                      이어서 묻기
                    </button>
                  </div>
                )
              ) : null}
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  );
}

function Bubble({ m, now }: { m: ChannelMessage; now: number }) {
  const at = parseTime(m.createdAt);
  const q = m.kind === "question";
  return (
    <div className={`flex flex-col gap-1 rounded-md border px-3 py-2 text-sm ${q ? "border-line bg-raised" : "border-accent/30 bg-accent-soft/40"}`}>
      <p className="flex flex-wrap items-center gap-x-2 text-xs text-ink-3">
        <span className="font-bold text-ink-2">{q ? m.authorName || "알 수 없는 사용자" : "챗봇"}</span>
        <span className="tnum" title={at === null ? "" : formatFull(at)}>
          {at === null ? "" : formatRelative(at, now)}
        </span>
      </p>
      <p className="whitespace-pre-wrap break-words text-ink">{m.body || m.title}</p>
      {m.links.length > 0 ? (
        <div className="flex flex-wrap gap-2">
          {m.links.map((l) => (
            <a key={l.url} href={l.url} target="_blank" rel="noreferrer noopener" className="text-sm text-accent underline">
              {l.label || "링크"}
            </a>
          ))}
        </div>
      ) : null}
    </div>
  );
}

function Composer({ channel, thread, onDone }: { channel: Channel; thread: string; onDone?: () => void }) {
  const [text, setText] = useState("");
  const change = useChange();
  const client = useQueryClient();
  const send = () => {
    const t = text.trim();
    if (!t || change.isPending) return;
    change.mutate(async () => {
      await api.channelAsk(channel.id, t, thread);
      setText("");
      await client.invalidateQueries({ queryKey: ["channels", channel.id, "messages"] });
      onDone?.();
    });
  };
  return (
    <form
      className="flex flex-col gap-2 px-5 py-3"
      onSubmit={(e) => {
        e.preventDefault();
        send();
      }}
    >
      <label className="flex flex-col gap-1 text-sm text-ink-2">
        {thread ? "이어서 묻기" : "질문"}
        <textarea
          value={text}
          maxLength={ASK_MAX}
          rows={thread ? 2 : 3}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
              e.preventDefault();
              send();
            }
          }}
          placeholder={thread ? "앞의 답에 이어서 물어보세요" : "예: demo-app 이 왜 재시작해? (클러스터 상태를 읽고 답합니다)"}
          className={`${FIELD} h-auto py-2`}
        />
      </label>
      <div className="flex flex-wrap items-center gap-2">
        <button type="submit" disabled={!text.trim() || change.isPending} className={PRIMARY}>
          {change.isPending ? "보내는 중…" : "보내기"}
        </button>
        {thread && onDone ? (
          <button type="button" className={BUTTON} onClick={onDone}>
            취소
          </button>
        ) : null}
        <span className="text-xs text-ink-3">{`질문만 받습니다. 조치(재시작·롤백)는 Slack 의 승인 버튼으로 합니다. 질문은 감사 기록에 남습니다. Ctrl+Enter 로 보내기 · ${text.length}/${ASK_MAX}`}</span>
      </div>
      <Failure error={change.error} />
    </form>
  );
}
