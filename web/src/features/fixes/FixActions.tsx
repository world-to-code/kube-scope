import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "../../api/client";
import { channelsQuery } from "../../api/queries";
import type { Channel, ChannelAction, Fix } from "../../api/types";
import { formatRelative, parseTime } from "../../lib/time";
import { useChange } from "../../lib/useChange";
import { BUTTON, DANGER, Failure, PRIMARY } from "../access/parts";
import { useBot } from "../channels/useBot";
import { ActionBar } from "../channels/ChannelActions";
import { HUMAN_TURN, nextStep } from "./fixFlow";
import { REWRITE_ACTION } from "./talk";

/** 챗봇이 이보다 늦게 가져가면 실행하지 않는다 (서버 actPickup 과 같다). */
const PICKUP_MS = 2 * 60_000;

/** 버튼 모양: 챗봇이 정한 primary·danger, 없으면 버리기 같은 것은 테두리만 붉게 */
function look(a: ChannelAction): string {
  if (a.style === "primary") return PRIMARY;
  if (a.style === "danger") return DANGER;
  return /discard|reject/.test(a.id) ? `${BUTTON} text-st-error` : BUTTON;
}

/** 버튼과 그 둘레가 함께 쓰는 값: 누를 수 있나, 누가 눌러 처리 중인가 */
function useFixAct(fix: Fix, channel: Channel | undefined, now: number) {
  const actions = fix.actions ?? [];
  const a = fix.acting;
  const age = a ? now - (parseTime(a.at) ?? now) : 0;
  const lost = a?.status === "asked" && age > PICKUP_MS;
  const busy = !!a && !lost;
  const can = !!channel?.canAct;
  // 채널 목록을 읽는 중이거나 읽지 못했으면 권한이 없다고 말하지 않는다
  const list = useQuery(channelsQuery());
  const bot = useBot();
  const buttons = actions.filter((x) => x.id !== REWRITE_ACTION); // 댓글로 다시 쓰기는 논의 칸에서 댓글을 골라 누른다
  const label = (id: string) => actions.find((x) => x.id === id)?.label ?? id;
  const pr = fix.state === "pr_open" && fix.repo && fix.pr ? `https://github.com/${fix.repo}/pull/${fix.pr}` : null;
  return { actions, a, lost, busy, can, list, bot, buttons, label, pr };
}

/**
 * 머리 오른쪽의 버튼. Slack 진행 글의 것과 같고, 누르면 확인 창을 거쳐 챗봇에게 넘긴다.
 * 처리하는 동안은 잠근다. 챗봇이 새 상태를 보내면 버튼이 바뀐다.
 */
export function FixButtons({ fix, channel, now }: { fix: Fix; channel?: Channel; now: number }) {
  const [asking, setAsking] = useState<ChannelAction | null>(null);
  const { busy, can, buttons, pr } = useFixAct(fix, channel, now);
  if (buttons.length === 0 && !pr) return null;
  return (
    <div role="group" aria-label="수정안 버튼" className="flex shrink-0 flex-wrap gap-2 max-sm:w-full">
      {buttons.map((x) => (
        <button
          key={x.id}
          type="button"
          disabled={!can || busy}
          title={can ? undefined : "이 수정안이 보이는 채널의 ‘챗봇 조치 승인’ 권한이 있어야 누를 수 있습니다"}
          onClick={() => setAsking(x)}
          className={look(x)}
        >
          {x.label}
        </button>
      ))}
      {pr ? (
        <a href={pr} target="_blank" rel="noreferrer" className={`${buttons.length > 0 ? BUTTON : PRIMARY} inline-flex items-center`}>
          GitHub 에서 PR 보기
        </a>
      ) : null}
      {asking ? <ConfirmFix fix={fix} action={asking} onClose={() => setAsking(null)} /> : null}
    </div>
  );
}

/** 지금 할 일: 누구 차례인지, 다음 걸음, 버튼을 누를 수 있는지. 단계 막대 옆에 둔다. */
export function FixTurn({ fix, channel, now }: { fix: Fix; channel?: Channel; now: number }) {
  const { actions, a, lost, can, list, bot, buttons, label } = useFixAct(fix, channel, now);
  const turn = HUMAN_TURN.has(fix.state);
  // 옛 챗봇은 수정안에 버튼을 싣지 않는다: 진행 글이 채널에 있으면 그 글의 버튼을 쓴다
  const legacy = actions.length === 0 && channel && fix.message?.actions?.length ? <ActionBar channel={channel} m={fix.message} now={now} /> : null;
  return (
    <section aria-label="할 일" className="flex min-w-0 flex-col gap-1">
      <h3 className={`text-sm font-bold ${fix.terminal ? "text-ink-2" : turn ? "text-st-degraded" : "text-ink-2"}`}>{fix.terminal ? "결과" : turn ? "사람이 정할 차례" : "지금"}</h3>
      <p className="text-sm text-ink-2">{nextStep(fix)}</p>
      {fix.error ? <p className="text-sm text-st-error">{fix.error}</p> : null}
      {buttons.length > 0 ? (
        a ? (
          <p role="status" className={`text-xs ${lost ? "text-st-degraded" : "text-ink-2"}`}>
            {lost
              ? `${a.by || "누군가"} 님이 누른 ‘${label(a.action)}’ 을 챗봇이 2분 안에 받지 못해 실행하지 않았습니다. 다시 누를 수 있습니다.`
              : a.status === "taken"
                ? `${a.by || "누군가"} 님이 ‘${label(a.action)}’ 을 눌렀습니다 (${formatRelative(parseTime(a.at) ?? now, now)}) · 챗봇이 처리하고 있습니다.`
                : `${a.by || "누군가"} 님이 ‘${label(a.action)}’ 을 눌렀습니다 · 챗봇에게 보내는 중…`}
          </p>
        ) : !can && list.isPending ? (
          <p className="text-xs text-ink-3">버튼을 누를 수 있는지 확인하고 있습니다…</p>
        ) : !can && list.isError ? (
          <p className="text-xs text-st-degraded">채널 목록을 읽지 못해 버튼을 누를 수 있는지 확인하지 못했습니다. 새로고침해 보세요.</p>
        ) : can && bot && !bot.online ? (
          <p className="text-xs text-st-degraded">챗봇이 응답하지 않아 지금 누르면 처리되지 않을 수 있습니다.</p>
        ) : !can && fix.invited && !fix.channel ? (
          <p className="text-xs text-ink-3">초대받은 수정안입니다. 보고 댓글을 달 수 있고, 결정은 채널의 ‘챗봇 조치 승인’ 권한이 있는 사람이 합니다.</p>
        ) : !can ? (
          <p className="text-xs text-ink-3">
            버튼은 {fix.channelName ? `‘${fix.channelName}’ 채널의` : "이 채널의"} ‘챗봇 조치 승인’ 권한이 있어야 누를 수 있습니다. Slack 진행 글에서도 같은 버튼을 누를 수 있습니다.
          </p>
        ) : null
      ) : (
        legacy
      )}
    </section>
  );
}

export function ConfirmFix({ fix, action, onClose, run }: { fix: Fix; action: ChannelAction; onClose: () => void; /** 버튼 대신 보낼 것 (고른 댓글과 함께 다시 쓰기) */ run?: () => Promise<void> }) {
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
  const title = c?.title || action.label;
  return createPortal(
    <div className="fade-in fixed inset-0 z-50 flex items-center justify-center bg-ink/40 p-4">
      <button type="button" tabIndex={-1} aria-label="닫기" className="absolute inset-0 cursor-default" onClick={onClose} />
      <div ref={panel} role="dialog" aria-modal="true" aria-label={title} tabIndex={-1} className="pop-in relative flex w-full max-w-md flex-col gap-3 rounded-xl border border-line bg-surface p-5 shadow-pop outline-none">
        <div className="flex items-start justify-between gap-3">
          <h3 className="text-base font-bold break-all text-ink">{title}</h3>
          <button type="button" aria-label="창 닫기" onClick={onClose} className="-mr-2 -mt-1 grid size-8 shrink-0 place-items-center rounded-md text-lg text-ink-3 hover:bg-raised hover:text-ink">
            ×
          </button>
        </div>
        <p className="text-sm font-semibold text-ink-2">{fix.title || `수정안 ${fix.id.slice(0, 8)}`}</p>
        <p className="text-sm whitespace-pre-wrap text-ink">{(c?.text || "챗봇이 이 조치를 실행합니다.").replace(/`/g, "")}</p>
        <ul className="list-disc pl-5 text-xs text-ink-2">
          <li>챗봇이 Slack 진행 글에서 누른 것과 같은 규칙으로 처리합니다. 누른 순간 상태가 바뀌었으면 실행하지 않습니다.</li>
          <li>누른 사람으로 감사 기록과 수정안 기록에 남습니다.</li>
        </ul>
        <Failure error={change.error} />
        <div className="flex justify-end gap-2 border-t border-line pt-4">
          <button type="button" className={BUTTON} onClick={onClose}>
            취소
          </button>
          <button
            type="button"
            disabled={change.isPending}
            className={action.style === "danger" || /discard|reject/.test(action.id) ? DANGER : PRIMARY}
            onClick={() =>
              change.mutate(async () => {
                await (run ? run() : api.fixAct(fix.id, action.id));
                await client.invalidateQueries({ queryKey: ["channels", "fix", fix.id] });
                await client.invalidateQueries({ queryKey: ["channels", "fixes"] });
                onClose();
              })
            }
          >
            {change.isPending ? "보내는 중…" : c?.ok || action.label}
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
