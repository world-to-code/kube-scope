import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "react-router";
import { api } from "../../api/client";
import {
  channelHooksQuery,
  channelMessagesQuery,
  channelsQuery,
  quarantineQuery,
} from "../../api/queries";
import type { Channel, ChannelMessage } from "../../api/types";
import { ChevronRightIcon, CloseIcon, SendIcon } from "../../components/icons";
import { ErrorState, SkeletonRows } from "../../components/States";
import { dayLabel, groupIncidents, isPlaceholder, waitingFor, when, type Jailed } from "../../lib/chat";
import { useNow } from "../../lib/clock";
import { repeatOf } from "../../lib/slackText";
import { parseTime } from "../../lib/time";
import { useChange } from "../../lib/useChange";
import { channelRights } from "../../lib/access";
import { BUTTON, Failure } from "../access/parts";
import { BotNotice } from "./BotNotice";
import { IncidentCard, ThreadPanel } from "./Incident";
import { AlertCard, BotMessage, Question, RepeatLine, ScopeConfirm, SpokenAlert, Waiting } from "./messages";

const ASK_MAX = 1000;
/** 맨 아래에서 이만큼 안이면 "맨 아래를 보는 중" 으로 본다 (새 글이 오면 따라 내려간다). */
const STICK_PX = 80;

const SEEK_PAGES = 10; // 찾는 글이 나올 때까지 더 읽는 이전 기록 쪽수
/** target: 이 글을 찾아 보여 준다 (수정안 화면에서 올 때). 불러온 범위에 없으면 이전 기록을 몇 쪽까지 더 읽는다. */
export function ChannelChat({ channel, target = 0 }: { channel: Channel; target?: number }) {
  const now = useNow();
  const client = useQueryClient();
  const firing = useQuery(channelMessagesQuery(channel.id, true));
  const recent = useQuery(channelMessagesQuery(channel.id));
  const [older, setOlder] = useState<ChannelMessage[]>([]);
  const [next, setNext] = useState<number | null>(null);
  const [loading, setLoading] = useState(false);
  const [olderError, setOlderError] = useState(false);
  const [pages, setPages] = useState(0); // 더 읽은 이전 기록 쪽수
  const [reply, setReply] = useState<ChannelMessage | null>(null);
  const [atBottom, setAtBottom] = useState(true);
  const [seen, setSeen] = useState(0); // 맨 아래에서 마지막으로 본 글
  const scroller = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  const keep = useRef<number | null>(null); // 이전 글을 불러올 때 보던 자리
  const all = useQuery(channelsQuery());
  // 격리된 파드: 알림의 namespace·pod 라벨이 가리키는 파드가 격리됐으면 카드에 표시하고 보안 화면으로 잇는다 (볼 수 있는 파드만)
  const quarantine = useQuery(quarantineQuery(null, null));
  const jailed = useMemo(
    () =>
      new Map(
        (quarantine.data?.items ?? []).map(
          (q) => [`${q.pod.namespace}/${q.pod.name}`, q] as const,
        ),
      ),
    [quarantine.data],
  );
  const targets =
    channel.id === "unsorted"
      ? (all.data?.items ?? []).filter(
          (c) => channelRights(c).edit && c.id !== "unsorted" && c.routes !== null,
        )
      : [];
  const latest = recent.data?.items[0]?.id ?? 0;

  // 본 것까지 읽음으로 적는다 (앞으로만 간다)
  useEffect(() => {
    if (latest > 0 && channel.unread > 0) {
      void api
        .channelRead(channel.id, latest)
        .then(() =>
          client.invalidateQueries({ queryKey: ["channels"], exact: true }),
        )
        // 읽음 표시는 다음 글이 올 때 다시 적는다 (실패해도 대화는 그대로 본다)
        .catch(() => undefined);
    }
  }, [latest, channel.id, channel.unread, client]);

  // 오래된 것이 위, 새 것이 아래 (채팅처럼)
  const timeline = useMemo(() => {
    const seen = new Set<number>();
    return [...(recent.data?.items ?? []), ...older]
      .filter((m) => !seen.has(m.id) && seen.add(m.id) && !isPlaceholder(m))
      .sort((a, b) => a.id - b.id);
  }, [recent.data, older]);
  const waits = useMemo(() => waitingFor(timeline, now), [timeline, now]);
  // 스레드의 첫 질문 (답이 무엇에 대한 것인지, 이어서 묻기의 대상)
  const questions = useMemo(
    () =>
      new Map(
        timeline
          .filter(
            (m) =>
              m.kind === "question" &&
              (m.thread || String(m.id)) === String(m.id),
          )
          .map((m) => [String(m.id), m]),
      ),
    [timeline],
  );
  const last = timeline[timeline.length - 1]?.id ?? 0;
  const { rest: shown, incidents } = useMemo(() => groupIncidents(timeline), [timeline]);
  // 처음 읽은 마지막 글. 그 뒤에 온 글만 떠오른다.
  const [born, setBorn] = useState<number | null>(null);
  if (born === null && recent.data) setBorn(latest);
  const [picked, setPicked] = useState(0); // 스레드를 연 카드
  const [aimed, setAimed] = useState(0); // 주소의 글을 이미 연 것 (닫은 뒤 다시 열지 않게)
  const thread = incidents.get(picked);

  // 처음과, 맨 아래를 보고 있을 때 새 글이 오면 맨 아래로. 이전 글을 불러왔으면 보던 자리를 지킨다.
  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el) return;
    if (keep.current !== null) {
      el.scrollTop = el.scrollHeight - keep.current;
      keep.current = null;
      return;
    }
    if (stick.current) el.scrollTop = el.scrollHeight;
  }, [last, waits.size]);

  const toBottom = () => {
    const el = scroller.current;
    if (el) el.scrollTop = el.scrollHeight;
    stick.current = true;
    setAtBottom(true);
    setSeen(last);
  };
  const more = next ?? recent.data?.next ?? 0;
  const readOlder = () =>
    api
      .channelMessages(channel.id, more, false)
      .then((page) => {
        keep.current = scroller.current
          ? scroller.current.scrollHeight - scroller.current.scrollTop
          : null;
        setOlder((v) => [...v, ...page.items]);
        setNext(page.next);
        setPages((n) => n + 1);
      })
      .catch(() => setOlderError(true));
  const loadOlder = () => {
    setLoading(true);
    setOlderError(false);
    void readOlder().finally(() => setLoading(false));
  };

  const hit = target ? timeline.find((m) => m.id === target) : undefined;
  const holder = hit ? [...incidents.values()].find((i) => i.card.id === hit.id || [...i.replies, ...i.alerts, ...i.repeats].some((m) => m.id === hit.id)) : undefined;
  const spot = holder?.card.id ?? hit?.id ?? 0;
  if (holder && hit && aimed !== hit.id) {
    setAimed(hit.id);
    setPicked(holder.card.id);
  }
  const seek = target > 0 && !hit && more > 0 && pages < SEEK_PAGES && !olderError;
  useEffect(() => {
    if (seek) void readOlder();
    // 한 쪽을 읽어 more 가 바뀔 때마다 다시 본다
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [seek, more]);
  useEffect(() => {
    if (!spot) return;
    stick.current = false;
    document.getElementById(`msg-${spot}`)?.scrollIntoView({ block: "center" });
  }, [spot]);

  const below = !atBottom && last > seen; // 맨 아래가 아닐 때 새 글이 왔다

  if (recent.isPending)
    return (
      <div className="p-6">
        <SkeletonRows rows={6} />
      </div>
    );
  if (recent.error)
    return (
      <div className="p-6">
        <ErrorState
          error={recent.error}
          onRetry={() => void recent.refetch()}
        />
      </div>
    );
  const active = (firing.data?.items ?? []).filter(
    (m) => m.kind === "alert" && m.status === "firing",
  );

  const close = () => setPicked(0);
  return (
    <div className="@container relative flex min-h-0 flex-1 bg-surface">
      <div className="relative flex min-h-0 min-w-0 flex-1 flex-col">
      <FiringBar items={active} now={now} targets={targets} jailed={jailed} />
      <div
        ref={scroller}
        className="min-h-0 flex-1 overflow-y-auto"
        onScroll={(e) => {
          const el = e.currentTarget;
          stick.current =
            el.scrollHeight - el.scrollTop - el.clientHeight < STICK_PX;
          setAtBottom(stick.current);
          if (stick.current) setSeen(last);
        }}
      >
        <div className="mx-auto flex max-w-[800px] flex-col gap-6 px-4 py-5 sm:px-6">
          {more > 0 ? (
            <div className="flex justify-center pb-2">
              <button
                type="button"
                disabled={loading || seek}
                className={BUTTON}
                onClick={loadOlder}
              >
                {loading || seek ? "불러오는 중…" : olderError ? "이전 기록을 읽지 못했습니다 · 다시 시도" : "이전 기록 더 보기"}
              </button>
            </div>
          ) : null}
          {target > 0 && !hit && !seek && !loading ? (
            <p role="status" className="rounded-md border border-line bg-surface px-3 py-2 text-center text-sm text-ink-2">
              찾는 글이 오래되었거나 지워져 이 채널의 최근 글을 보여 줍니다.
            </p>
          ) : null}
          {timeline.length === 0 ? (
            <div className="flex flex-col items-center gap-2 py-16 text-center">
              <p className="font-bold text-ink">아직 들어온 글이 없습니다</p>
              <EmptyCause channel={channel} />
              <p className="max-w-md text-sm text-ink-3">
                {channelRights(channel).any && channel.id !== "unsorted"
                  ? "설정에서 연결 조건이나 받는 토큰을 정하면 알림이 여기에 쌓입니다."
                  : "알림과 챗봇의 글이 여기에 시간순으로 쌓입니다."}
                {channel.canAsk
                  ? " 아래 입력창에서 챗봇에게 물어볼 수도 있습니다."
                  : ""}
              </p>
            </div>
          ) : null}
          {shown.map((m, i) => {
            const prev = i > 0 ? shown[i - 1] : undefined;
            const d = dayLabel(when(m), now);
            const sep = !prev || dayLabel(when(prev), now) !== d;
            const q =
              m.kind === "answer" ? questions.get(m.thread ?? "") : undefined;
            // 답이 바로 앞의 질문(같은 스레드)에 붙어 있지 않으면 무엇에 대한 답인지 보인다
            const quote =
              q &&
              !(
                prev &&
                (prev.thread || String(prev.id)) === m.thread &&
                (prev.kind === "question" || prev.kind === "answer")
              )
                ? q
                : undefined;
            return (
              <div
                key={m.id}
                id={`msg-${m.id}`}
                aria-current={m.id === spot ? "true" : undefined}
                className={`flex flex-col gap-4 ${born !== null && m.id > born ? "rise-in" : ""} ${m.id === spot && !holder ? "rounded-lg outline-2 outline-offset-4 outline-accent" : ""}`}
              >
                {sep ? (
                  <div
                    className="my-2 flex items-center gap-3 text-xs font-semibold text-ink-3"
                    role="separator"
                  >
                    <span className="h-px flex-1 bg-line" />
                    {d}
                    <span className="h-px flex-1 bg-line" />
                  </div>
                ) : null}
                {m.kind === "alert" ? (
                  <SpokenAlert m={m}>
                    <AlertCard
                      m={m}
                      now={now}
                      targets={targets}
                      jailed={jailed}
                    />
                  </SpokenAlert>
                ) : m.kind === "question" ? (
                  <>
                    <Question m={m} />
                    {m.status === "confirm" ? (
                      <ScopeConfirm m={m} channel={channel} now={now} />
                    ) : waits.has(m.id) ? (
                      <Waiting
                        text={waits.get(m.id) ?? ""}
                        since={parseTime(m.createdAt)}
                      />
                    ) : null}
                  </>
                ) : incidents.has(m.id) ? (
                  <IncidentCard incident={incidents.get(m.id) ?? { card: m, replies: [], alerts: [], repeats: [] }} jailed={jailed} open={picked === m.id} onOpen={() => setPicked(picked === m.id ? 0 : m.id)} />
                ) : repeatOf(m.body ?? "") && !m.actions?.length ? (
                  <Repeat m={m} />
                ) : (
                  <BotMessage m={m} quote={quote} channel={channel} now={now} jailed={jailed} onReply={channel.canAsk && m.kind === "answer" && q ? () => setReply(q) : undefined} />
                )}
              </div>
            );
          })}
        </div>
      </div>
      {below ? (
        <button
          type="button"
          onClick={toBottom}
          className="absolute bottom-28 left-1/2 z-10 -translate-x-1/2 rounded-full border border-line-strong bg-surface px-3 py-1.5 text-sm font-bold text-ink shadow-md hover:bg-raised"
        >
          새 글 ↓
        </button>
      ) : null}
      {channel.canAsk ? (
        <Composer
          channel={channel}
          reply={reply}
          onClearReply={() => setReply(null)}
          onSent={() => {
            setReply(null);
            stick.current = true;
            toBottom();
          }}
        />
      ) : (
        <p className="shrink-0 border-t border-line bg-surface px-4 py-3 text-center text-sm text-ink-3">
          챗봇에게 묻기는 이 채널의 ‘채널에서 챗봇에게 묻기’ 권한이 있어야
          합니다.
        </p>
      )}
      </div>
      {thread ? (
        // 채널 칸이 좁으면 스레드가 목록을 덮고, 넓으면 옆에 선다
        <div className="slide-in absolute inset-0 z-20 border-line-strong @min-[960px]:static @min-[960px]:w-[560px] @min-[960px]:shrink-0 @min-[960px]:border-l">
          <ThreadPanel key={thread.card.id} incident={thread} channel={channel} now={now} targets={targets} jailed={jailed} target={holder === thread ? (hit?.id ?? 0) : 0} onClose={close} />
        </div>
      ) : null}
    </div>
  );
}

/** 묶을 사건이 아직 보이지 않는 "같은 상황" 글 */
function Repeat({ m }: { m: ChannelMessage }) {
  const r = repeatOf(m.body ?? "");
  return r ? <RepeatLine m={m} r={r} at={when(m)} nested /> : null;
}

/** 위에 붙는 발생 중인 알림 요약. 누르면 펼쳐서 자세히 본다. */
function FiringBar({
  items,
  now,
  targets,
  jailed,
}: {
  items: ChannelMessage[];
  now: number;
  targets: Channel[];
  jailed: Jailed;
}) {
  const [open, setOpen] = useState(false);
  if (items.length === 0) return null;
  return (
    <section
      aria-label="발생 중인 알림"
      className="shrink-0 border-b border-line bg-st-error-soft/40"
    >
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        className="mx-auto flex w-full max-w-[800px] items-center gap-2 px-4 py-2 text-left text-sm sm:px-6"
      >
        <ChevronRightIcon width={14} height={14} className={`shrink-0 transition-transform ${open ? "rotate-90" : ""}`} />
        <span className="font-bold text-st-error">{`발생 중 ${items.length}`}</span>
        <span className="min-w-0 flex-1 truncate text-ink-2">
          {items.map((m) => m.title).join(" · ")}
        </span>
      </button>
      {open ? (
        <div className="unfold mx-auto flex max-h-[40vh] max-w-[800px] flex-col gap-2 overflow-y-auto px-4 pb-3 sm:px-6">
          {items.map((m) => (
            <AlertCard
              key={m.id}
              m={m}
              now={now}
              targets={targets}
              jailed={jailed}
            />
          ))}
        </div>
      ) : null}
    </section>
  );
}

/** 화면 아래에 붙은 입력창. Enter 로 보내고 Shift+Enter 로 줄을 바꾼다 (한글 조합 중에는 보내지 않는다). */
function Composer({
  channel,
  reply,
  onClearReply,
  onSent,
}: {
  channel: Channel;
  reply: ChannelMessage | null;
  onClearReply: () => void;
  onSent: () => void;
}) {
  const [text, setText] = useState("");
  const change = useChange();
  const client = useQueryClient();
  const box = useRef<HTMLTextAreaElement>(null);
  // 글이 늘면 입력창도 커진다 (최대 200px, 그 뒤로는 스크롤)
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 200)}px`;
  }, [text]);
  useEffect(() => {
    if (reply) box.current?.focus();
  }, [reply]);
  const send = () => {
    const t = text.trim();
    if (!t || change.isPending) return;
    change.mutate(async () => {
      await api.channelAsk(
        channel.id,
        t,
        reply ? reply.thread || String(reply.id) : "",
      );
      setText("");
      await client.invalidateQueries({
        queryKey: ["channels", channel.id, "messages"],
      });
      onSent();
    });
  };
  return (
    <div className="shrink-0 border-t border-line bg-surface px-4 pt-3 pb-3 sm:px-6">
      <BotNotice what="질문" className="mx-auto mb-2 max-w-[800px]" />
      <form
        className="mx-auto flex max-w-[800px] flex-col gap-1.5"
        onSubmit={(e) => {
          e.preventDefault();
          send();
        }}
      >
        {reply ? (
          <div className="flex items-center gap-2 rounded-md bg-raised px-3 py-1.5 text-xs text-ink-2">
            <span className="min-w-0 flex-1 truncate">{`이어서 묻기: ${reply.title}`}</span>
            <button
              type="button"
              aria-label="이어서 묻기 취소"
              onClick={onClearReply}
              className="text-ink-3 hover:text-ink"
            >
              <CloseIcon width={14} height={14} />
            </button>
          </div>
        ) : null}
        <div className="flex items-end gap-2 rounded-2xl border border-line-strong bg-surface px-3 py-2 shadow-sm focus-within:border-accent">
          <textarea
            ref={box}
            aria-label="챗봇에게 물어보기"
            value={text}
            rows={1}
            maxLength={ASK_MAX}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (
                e.key === "Enter" &&
                !e.shiftKey &&
                !e.nativeEvent.isComposing
              ) {
                e.preventDefault();
                send();
              }
            }}
            title="Enter 보내기, Shift+Enter 줄바꿈"
            placeholder={
              reply
                ? "앞의 답에 이어서 물어보세요"
                : "챗봇에게 물어보세요 (예: cart 가 왜 다시 시작해?)"
            }
            className="max-h-[200px] min-h-[24px] flex-1 resize-none bg-transparent py-1 text-base text-ink outline-none placeholder:text-ink-3"
          />
          <button
            type="submit"
            aria-label="보내기"
            disabled={!text.trim() || change.isPending}
            className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-primary text-primary-ink hover:opacity-90 disabled:opacity-40"
          >
            <SendIcon width={16} height={16} />
          </button>
        </div>
        <p className="text-center text-xs text-ink-3">
          {`답만 합니다. 조치는 글의 승인 버튼으로 합니다. 질문은 감사 기록에 남습니다.${text.length > ASK_MAX * 0.8 ? ` ${text.length}/${ASK_MAX}` : ""}`}
        </p>
        <Failure error={change.error} />
      </form>
    </div>
  );
}

/** 빈 채널에서 관리자에게: 연결 조건도 이 채널의 받는 토큰도 없으면 글이 들어올 길이 없다고 알린다. */
function EmptyCause({ channel }: { channel: Channel }) {
  const check = channelRights(channel).edit && channelRights(channel).hook && channel.id !== "unsorted" && channel.routes?.length === 0;
  const hooks = useQuery({ ...channelHooksQuery(channel.id), enabled: check });
  if (!check || !hooks.data || hooks.data.items.length > 0) return null;
  return (
    <p role="status" className="max-w-md rounded-lg border border-st-degraded/40 bg-st-degraded-soft px-3 py-2 text-sm text-ink">
      이 채널에는 연결 조건도 받는 토큰도 없어 글이 들어올 길이 없습니다.{" "}
      <Link to={`/channels/${encodeURIComponent(channel.id)}?tab=settings`} className="font-bold text-accent hover:underline">
        설정 열기
      </Link>
    </p>
  );
}
