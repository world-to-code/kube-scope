import { useEffect, useRef } from "react";
import type { Channel, ChannelMessage } from "../../api/types";
import { ChevronRightIcon, CloseIcon } from "../../components/icons";
import { SlackInline } from "../../components/SlackText";
import { hhmm, jailOf, tone, when, type Incident, type Jailed } from "../../lib/chat";
import { botBlocks, cardHead, repeatOf, replyHead } from "../../lib/slackText";
import { formatFull, parseTime } from "../../lib/time";
import { AlertCard, Jail, Judged, RepeatLine, ThreadMessage } from "./messages";

/** 사건의 상태: Alertmanager 알림이 있으면 그것을 따르고, 없으면 카드의 심각도를 쓴다. */
function state(i: Incident, jailed: Jailed) {
  const alert = i.alerts.find((a) => a.status === "firing") ?? i.alerts[i.alerts.length - 1];
  const t = tone(alert ?? i.card, jailOf(alert ?? i.card, jailed)?.state === "held");
  return { ...t, text: alert?.status === "firing" ? `${t.text} · 발생 중` : t.text };
}

const titleOf = (card: ChannelMessage) => cardHead(card.title, card.body ?? "").headline || card.title;

/** 카드에서 한 줄로 보일 내용 */
function labelOf(m: ChannelMessage, name: string): string {
  for (const b of botBlocks(m.body ?? "")) if (b.t === "label" && b.label === name) return b.v;
  return "";
}

/** 머리가 있는 마지막 답글: 지금 어디까지 왔는지 */
function latestOf(replies: readonly ChannelMessage[]) {
  for (const m of [...replies].reverse()) {
    const h = replyHead(m.title, m.body ?? "");
    if (h.headline) return { label: h.label, text: h.headline, at: parseTime(m.createdAt) ?? 0 };
  }
  return null;
}

/** 채널에 놓이는 사건 하나: 상태, 제목, 영향, 마지막 진행. 누르면 스레드가 열린다. */
export function IncidentCard({ incident: i, jailed, open, onOpen }: { incident: Incident; jailed: Jailed; open: boolean; onOpen: () => void }) {
  const { card, replies, repeats } = i;
  const t = state(i, jailed);
  const at = when(card);
  const impact = labelOf(card, "영향");
  const latest = latestOf(replies);
  const pending = [card, ...replies].some((m) => (m.actions?.length ?? 0) > 0);
  const where = [card.labels?.namespace, card.labels?.deployment ?? card.labels?.service ?? card.labels?.pod].filter(Boolean).join("/");
  return (
    <article aria-label={titleOf(card)} className={`overflow-hidden rounded-xl border bg-surface ${open ? "border-accent ring-1 ring-accent" : "border-line-strong hover:border-ink-3"}`}>
      <button type="button" aria-expanded={open} aria-label={`${titleOf(card)} 스레드 열기`} onClick={onOpen} className="flex w-full flex-col gap-2.5 px-4 py-3.5 text-left hover:bg-raised/60">
        <span className="flex w-full flex-wrap items-center gap-x-2.5 gap-y-1">
          <span title={t.hint} className={`rounded px-2 py-0.5 text-xs font-bold ${t.badge}`}>
            {t.text}
          </span>
          {pending ? <span className="rounded bg-accent-soft px-2 py-0.5 text-xs font-bold text-accent">승인 기다림</span> : null}
          <time dateTime={card.createdAt} title={formatFull(at)} className="tnum ml-auto text-[13px] text-ink-3">
            {hhmm(at)}
          </time>
        </span>
        <span className="text-base leading-snug font-bold text-ink">
          <SlackInline text={titleOf(card)} />
        </span>
        <span className="grid w-full grid-cols-[max-content_minmax(0,1fr)] gap-x-3 gap-y-1 text-[15px] leading-relaxed text-ink">
          {impact ? (
            <>
              <span className="text-ink-3">영향</span>
              <span>
                <SlackInline text={impact} />
              </span>
            </>
          ) : null}
          {latest ? (
            <>
              <span className="text-ink-3">{latest.label || "진행"}</span>
              <span>
                <SlackInline text={latest.text} />
                <span className="tnum ml-2 text-[13px] text-ink-3">{hhmm(latest.at)}</span>
              </span>
            </>
          ) : null}
        </span>
        <span className="flex w-full flex-wrap items-center gap-x-3 text-[13px] text-ink-3">
          {where ? <span className="min-w-0 truncate">{where}</span> : null}
          {repeats.length > 0 ? <span>{`같은 상황 ${repeats.length}번 더`}</span> : null}
          <span className="ml-auto inline-flex items-center gap-1 font-bold text-accent">
            {replies.length > 0 ? `답글 ${replies.length}개` : "자세히"}
            <ChevronRightIcon width={13} height={13} />
          </span>
        </span>
      </button>
      {jailOf(card, jailed) || (card.labels?.alertname ?? "").startsWith("RuntimeSession") ? (
        <p className="flex flex-wrap gap-2 px-4 pb-3">
          <Jail m={card} jailed={jailed} />
          <Judged m={card} />
        </p>
      ) : null}
    </article>
  );
}

/** 사건 하나를 처음부터 끝까지 읽는 자리: 알림, 조사 결과, 세부, 수정안 진행. */
export function ThreadPanel({ incident: i, channel, now, targets, jailed, target, onClose }: { incident: Incident; channel: Channel; now: number; targets: Channel[]; jailed: Jailed; /** 찾아온 글 */ target: number; onClose: () => void }) {
  const t = state(i, jailed);
  const box = useRef<HTMLElement>(null);
  useEffect(() => {
    if (target) document.getElementById(`reply-${target}`)?.scrollIntoView({ block: "start" });
  }, [target]);
  return (
    <section
      ref={box}
      aria-label="스레드"
      onKeyDown={(e) => {
        // 확인 창은 문서 끝에 그려지지만 React 에서는 이 안이라 사건이 올라온다
        if (e.key === "Escape" && box.current?.contains(e.target as Node)) onClose();
      }}
      className="flex h-full min-h-0 flex-col bg-surface"
    >
      <header className="flex shrink-0 items-start gap-3 border-b border-line px-5 py-3">
        <div className="flex min-w-0 flex-1 flex-col items-start gap-1.5">
          <span title={t.hint} className={`rounded px-2 py-0.5 text-xs font-bold ${t.badge}`}>
            {t.text}
          </span>
          <h2 className="text-lg leading-snug font-bold text-ink">
            <SlackInline text={titleOf(i.card)} />
          </h2>
        </div>
        <button type="button" onClick={onClose} aria-label="스레드 닫기" title="닫기" className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-md text-ink-2 hover:bg-raised hover:text-ink">
          <CloseIcon width={16} height={16} />
        </button>
      </header>
      <div className="min-h-0 flex-1 divide-y divide-line overflow-y-auto">
        <div>
          <ThreadMessage m={i.card} channel={channel} now={now} jailed={jailed} marked={i.card.id === target} answered={i.replies.length > 0} headline={false} />
          {i.alerts.length > 0 ? (
            <div className="flex flex-col gap-2 px-5 pb-5">
              {i.alerts.map((a) => (
                <AlertCard key={a.id} m={a} now={now} targets={targets} jailed={jailed} />
              ))}
            </div>
          ) : null}
        </div>
        {i.replies.map((r) => (
          <ThreadMessage key={r.id} m={r} channel={channel} now={now} jailed={jailed} marked={r.id === target} />
        ))}
        {i.repeats.length > 0 ? (
          <div className="flex flex-col gap-2 px-5 py-5">
            {i.repeats.map((r) => {
              const text = repeatOf(r.body ?? "");
              return text ? <RepeatLine key={r.id} m={r} r={text} at={parseTime(r.createdAt) ?? 0} nested /> : null;
            })}
          </div>
        ) : null}
      </div>
    </section>
  );
}
