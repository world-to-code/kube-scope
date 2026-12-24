import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "../../api/client";
import { meQuery } from "../../api/queries";
import type { Channel, ChannelAction, ChannelMessage } from "../../api/types";
import { actionTarget } from "../../lib/chat";
import { parseTime } from "../../lib/time";
import { useChange } from "../../lib/useChange";
import { BUTTON, Failure } from "../access/parts";
import { useBot } from "./useBot";

/** 챗봇이 이보다 늦게 가져가면 실행하지 않는다 (서버 actPickup 과 같다). */
const PICKUP_MS = 2 * 60_000;

const STYLE: Record<string, string> = {
  primary: "inline-flex h-8 items-center rounded-md bg-primary px-3 text-sm font-bold text-primary-ink hover:opacity-90 disabled:opacity-40",
  danger: "inline-flex h-8 items-center rounded-md bg-st-error px-3 text-sm font-bold text-white hover:opacity-90 disabled:opacity-40",
};

/**
 * 챗봇 글의 버튼. Slack 의 카드와 같은 버튼이고, 누르면 확인 창을 거쳐 챗봇에게 넘긴다.
 * 처리하는 동안은 누른 사람과 상태를 보이고 버튼을 잠근다. 처리가 끝나면 챗봇이 카드를 고쳐 버튼이 빠진다.
 */
export function ActionBar({ channel, m, now }: { channel: Channel; m: ChannelMessage; now: number }) {
  const [asking, setAsking] = useState<ChannelAction | null>(null);
  const bot = useBot();
  const actions = m.actions ?? [];
  if (actions.length === 0) return null;
  const a = m.acting;
  const age = a ? now - (parseTime(a.at) ?? now) : 0;
  const lost = a?.status === "asked" && age > PICKUP_MS;
  const busy = !!a && !lost;
  const label = (id: string) => actions.find((x) => x.id === id)?.label ?? id;
  const can = !!channel.canAct;
  return (
    <div className="flex flex-col gap-1.5 border-t border-line pt-2" aria-label="조치 버튼" role="group">
      <div className="flex flex-wrap gap-2">
        {actions.map((x) => (
          <button
            key={x.id}
            type="button"
            disabled={!can || busy}
            title={can ? undefined : "이 채널의 ‘챗봇 조치 승인’ 권한이 있어야 누를 수 있습니다"}
            onClick={() => setAsking(x)}
            className={STYLE[x.style ?? ""] ?? `${BUTTON} h-8`}
          >
            {x.label}
          </button>
        ))}
      </div>
      {a ? (
        <p role="status" className={`text-xs ${lost ? "text-st-degraded" : "text-ink-2"}`}>
          {lost
            ? `${a.by || "누군가"} 님이 누른 ‘${label(a.action)}’ 을 챗봇이 2분 안에 받지 못해 실행하지 않았습니다. 다시 누를 수 있습니다.`
            : a.status === "taken"
              ? `${a.by || "누군가"} 님이 ‘${label(a.action)}’ 을 승인했습니다 · 챗봇이 처리하고 있습니다. 결과는 이 카드와 아래 글로 옵니다.`
              : `${a.by || "누군가"} 님이 ‘${label(a.action)}’ 을 승인했습니다 · 챗봇에게 보내는 중…`}
        </p>
      ) : can && bot && !bot.online ? (
        <p className="text-xs text-st-degraded">챗봇이 응답하지 않아 지금 누르면 처리되지 않을 수 있습니다.</p>
      ) : !can ? (
        <p className="text-xs text-ink-3">버튼은 이 채널의 ‘챗봇 조치 승인’ 권한이 있어야 누를 수 있습니다. Slack 에서도 같은 버튼을 누를 수 있습니다.</p>
      ) : null}
      {asking ? <ConfirmAct channel={channel} m={m} action={asking} onClose={() => setAsking(null)} /> : null}
    </div>
  );
}

/** 누르기 전 확인 창: 무엇을 · 어디에 · 누구 이름으로. 설명은 챗봇이 정한 고정 문구(모델이 쓴 글이 아님)를 그대로 보인다. */
function ConfirmAct({ channel, m, action, onClose }: { channel: Channel; m: ChannelMessage; action: ChannelAction; onClose: () => void }) {
  const change = useChange();
  const client = useQueryClient();
  const panel = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const before = document.activeElement;
    panel.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
      if (before instanceof HTMLElement && before.isConnected) before.focus();
    };
  }, [onClose]);
  const c = action.confirm;
  const target = actionTarget(m.labels);
  const title = c?.title || (target ? `${target} ${action.label}` : action.label);
  const me = useQuery(meQuery()).data?.user?.name;
  return createPortal(
    <div className="fade-in fixed inset-0 z-50 flex items-center justify-center bg-ink/40 p-4">
      <button type="button" tabIndex={-1} aria-label="닫기" className="absolute inset-0 cursor-default" onClick={onClose} />
      <div ref={panel} role="dialog" aria-modal="true" aria-label={title} tabIndex={-1} className="pop-in relative flex w-full max-w-md flex-col gap-3 rounded-xl border border-line bg-surface p-5 shadow-pop outline-none">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <h3 className="text-base font-bold break-all text-ink">{title}</h3>
            <p className="mt-0.5 text-sm text-ink-2">챗봇이 {me ? `${me} 님의` : "내"} 승인으로 실행합니다. 감사 기록과 Slack 스레드에 승인한 사람 이름으로 남습니다.</p>
          </div>
          <button type="button" aria-label="창 닫기" onClick={onClose} className="-mr-2 -mt-1 grid size-8 shrink-0 place-items-center rounded-md text-lg text-ink-3 hover:bg-raised hover:text-ink">
            ×
          </button>
        </div>
        <dl className="grid grid-cols-[64px_minmax(0,1fr)] gap-x-3 gap-y-1.5 rounded-lg border border-line bg-raised/60 px-4 py-3 text-sm">
          {target ? (
            <>
              <dt className="text-ink-3">어디에</dt>
              <dd className="font-semibold break-all text-ink">
                {target} · {action.label}
              </dd>
            </>
          ) : null}
          <dt className="text-ink-3">무엇을</dt>
          <dd className="whitespace-pre-wrap text-ink">{(c?.text || "챗봇이 이 조치를 실행합니다.").replace(/`/g, "")}</dd>
          <dt className="text-ink-3">권한</dt>
          <dd className="text-ink-2">이 채널의 ‘챗봇 조치 승인’ 권한 있음</dd>
        </dl>
        <p className="text-xs text-ink-3">{`‘${m.title}’ 글의 버튼입니다. Slack 에서 누른 것과 같은 규칙(제안 확인, 허용 대상, 승인 정책)으로 처리하고, 다른 사람이 먼저 승인했으면 실행하지 않습니다.`}</p>
        <Failure error={change.error} />
        <div className="flex justify-end gap-2 border-t border-line pt-4">
          <button type="button" className={BUTTON} onClick={onClose}>
            {c ? "취소" : "닫기"}
          </button>
          <button
            type="button"
            disabled={change.isPending}
            className={STYLE[action.style === "danger" ? "danger" : "primary"]}
            onClick={() =>
              change.mutate(async () => {
                await api.channelAct(channel.id, m.id, action.id);
                await client.invalidateQueries({ queryKey: ["channels", channel.id, "messages"] });
                await client.invalidateQueries({ queryKey: ["channels", "proposals"] });
                onClose();
              })
            }
          >
            {change.isPending ? "보내는 중…" : c?.ok || "승인하고 실행"}
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
