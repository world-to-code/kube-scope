import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "react-router";
import { api } from "../../api/client";
import {
  accessMeQuery,
  channelHooksQuery,
  channelMessagesQuery,
  channelsQuery,
  quarantineQuery,
} from "../../api/queries";
import type {
  Channel,
  ChannelMessage,
  ChannelRoute,
  Quarantine,
} from "../../api/types";
import {
  BotIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  CloseIcon,
  SendIcon,
} from "../../components/icons";
import { ErrorState, SkeletonRows } from "../../components/States";
import { useNow } from "../../lib/clock";
import { alertTarget, findLink, incidentsLink } from "../../lib/recordLinks";
import { formatFull, formatRelative, parseTime } from "../../lib/time";
import { useChange } from "../../lib/useChange";
import { BUTTON, FIELD, Failure } from "../access/parts";
import { ActionBar } from "./ChannelActions";
import { SlackText } from "../../components/SlackText";
import { BotBody } from "./BotBody";
import { BotNotice } from "./BotNotice";
import { cardHead, plainOf, repeatOf } from "../../lib/slackText";

/** 챗봇이 가져가지 않은 질문을 "받지 못함" 으로 보는 시간. 서버(askPickup)와 같다. */
const PICKUP_MS = 10 * 60_000;
/** 가져간 뒤 답이 이보다 늦으면 "늦어짐" 으로 본다 (조사는 몇 분 걸린다). */
const ANSWER_MS = 15 * 60_000;
const ASK_MAX = 1000;
/** 맨 아래에서 이만큼 안이면 "맨 아래를 보는 중" 으로 본다 (새 글이 오면 따라 내려간다). */
const STICK_PX = 80;

const sized = (w: string) => FIELD.replace("w-full", w);
const hhmm = (t: number) =>
  new Date(t).toLocaleTimeString("ko-KR", {
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });

function dayLabel(t: number, now: number): string {
  const d = new Date(t);
  const key = (x: Date) => `${x.getFullYear()}-${x.getMonth()}-${x.getDate()}`;
  if (key(d) === key(new Date(now))) return "오늘";
  if (key(d) === key(new Date(now - 86_400_000))) return "어제";
  return d.toLocaleDateString("ko-KR", {
    year:
      d.getFullYear() === new Date(now).getFullYear() ? undefined : "numeric",
    month: "long",
    day: "numeric",
    weekday: "short",
  });
}

/** 타임라인에서 글의 시각. 알림은 시작 시각, 나머지는 받은 때. */
const SEEK_PAGES = 10; // 찾는 글이 나올 때까지 더 읽는 이전 기록 쪽수
const when = (m: ChannelMessage) =>
  parseTime(m.kind === "alert" ? (m.startsAt ?? m.createdAt) : m.createdAt) ??
  0;

const SEVERITY_TEXT: Record<string, string> = {
  info: "정보",
  none: "정보",
  low: "낮음",
  error: "오류",
  page: "긴급",
};

/**
 * 알림의 상태 표시: 글자, 배지 색, 왼쪽 띠 색.
 * Alertmanager 의 resolved 는 알림 조건이 멈췄다는 뜻(예: 5분 안 반복 시도가 그침)이지 사건이 끝났다는 뜻이 아니다.
 * 그 알림으로 격리된 파드가 아직 격리 중이면 조사가 남은 것이라 '해소됨'(초록) 대신 '알림 멈춤'으로 보인다.
 */
function tone(
  m: ChannelMessage,
  open = false,
): { text: string; badge: string; bar: string; hint?: string } {
  if (m.status === "resolved" && open)
    return {
      text: "알림 멈춤",
      badge: "bg-st-degraded-soft text-st-degraded",
      bar: "border-l-st-degraded",
      hint: "알림 조건은 멈췄지만 파드가 아직 격리 중입니다. 조사를 마치고 격리 파드를 지우면 끝납니다.",
    };
  if (m.status === "resolved")
    return {
      text: "해소됨",
      badge: "bg-st-healthy-soft text-st-healthy",
      bar: "border-l-st-healthy",
      hint: "알림 조건이 더는 맞지 않습니다.",
    };
  if (m.severity === "critical")
    return {
      text: "심각",
      badge: "bg-st-error-soft text-st-error",
      bar: "border-l-st-error",
    };
  if (m.severity === "warning")
    return {
      text: "경고",
      badge: "bg-st-degraded-soft text-st-degraded",
      bar: "border-l-st-degraded",
    };
  return {
    text: SEVERITY_TEXT[m.severity ?? ""] ?? (m.severity || "발생 중"),
    badge: "bg-st-unknown-soft text-st-unknown",
    bar: "border-l-st-unknown",
  };
}

// 챗봇(n8n)은 답 전에 "확인하고 있습니다." 같은 자리표시 글을 먼저 올리고, 답이 나오면 같은 글을 고친다.
// 아직 고쳐지지 않은 자리표시는 글로 보이지 않고, 질문 아래의 기다림 표시로 대신한다.
const PLACEHOLDER = /^(확인|조사)하고 있습니다/;
const isPlaceholder = (m: ChannelMessage) =>
  m.kind === "answer" &&
  m.createdAt === m.updatedAt &&
  PLACEHOLDER.test(m.body || m.title);

/** 스레드의 마지막 질문이 답을 기다리는 중이면 그 질문 ID 와 안내 글. */
function waitingFor(items: ChannelMessage[], now: number): Map<number, string> {
  const last = new Map<string, ChannelMessage>();
  const answered = new Map<string, number>();
  for (const m of items) {
    const t = m.thread || String(m.id);
    if (m.kind === "question" && (last.get(t)?.id ?? 0) < m.id) last.set(t, m);
    if (m.kind === "answer")
      answered.set(t, Math.max(answered.get(t) ?? 0, m.id));
  }
  const out = new Map<number, string>();
  for (const [t, q] of last) {
    if ((answered.get(t) ?? 0) > q.id) continue;
    const age = now - (parseTime(q.createdAt) ?? now);
    if (q.status === "asked" && age > PICKUP_MS)
      out.set(
        q.id,
        "챗봇이 이 질문을 받지 못했습니다. 챗봇 연결을 관리자에게 확인해 주세요.",
      );
    else if (age > ANSWER_MS)
      out.set(
        q.id,
        "답이 늦어지고 있습니다. 챗봇 쪽에서 실패했을 수 있습니다.",
      );
    else
      out.set(
        q.id,
        q.status === "taken"
          ? "답을 준비하고 있습니다"
          : "챗봇에게 보내는 중입니다",
      );
  }
  return out;
}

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
          (c) => c.canManage && c.id !== "unsorted" && c.routes !== null,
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
  // 챗봇 글의 스레드 답글은 위 글 아래에 모은다. 위 글이 아직 불러온 범위에 없으면 따로 보인다.
  const { shown, replies } = useMemo(() => {
    const cards = new Set(
      timeline
        .filter((m) => m.kind === "bot" && !m.parent && m.fingerprint)
        .map((m) => m.fingerprint ?? ""),
    );
    const replies = new Map<string, ChannelMessage[]>();
    for (const m of timeline) {
      if (m.parent && cards.has(m.parent))
        replies.set(m.parent, [...(replies.get(m.parent) ?? []), m]);
    }
    return {
      shown: timeline.filter((m) => !(m.parent && cards.has(m.parent))),
      replies,
    };
  }, [timeline]);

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
  // 답글이면 접혀 있을 수 있으므로 위 글로 간다
  const spot = hit
    ? (shown.find((m) => m.id === hit.id || (hit.parent && m.fingerprint === hit.parent && !m.parent))?.id ?? 0)
    : 0;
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

  return (
    <div className="relative flex min-h-0 flex-1 flex-col">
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
        <div className="mx-auto flex max-w-[880px] flex-col gap-2 px-4 py-4 sm:px-6">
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
                {channel.canManage && channel.id !== "unsorted"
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
                className={`flex flex-col gap-2 ${m.id === spot ? "rounded-lg outline-2 outline-offset-4 outline-accent" : ""}`}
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
                  <AlertCard
                    m={m}
                    now={now}
                    targets={targets}
                    jailed={jailed}
                  />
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
                ) : (
                  <BotMessage
                    m={m}
                    quote={quote}
                    channel={channel}
                    now={now}
                    jailed={jailed}
                    replies={
                      m.fingerprint ? replies.get(m.fingerprint) : undefined
                    }
                    onReply={
                      channel.canAsk && m.kind === "answer" && q
                        ? () => setReply(q)
                        : undefined
                    }
                  />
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
  );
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
        className="mx-auto flex w-full max-w-[880px] items-center gap-2 px-4 py-2 text-left text-sm sm:px-6"
      >
        {open ? (
          <ChevronDownIcon width={14} height={14} />
        ) : (
          <ChevronRightIcon width={14} height={14} />
        )}
        <span className="font-bold text-st-error">{`발생 중 ${items.length}`}</span>
        <span className="min-w-0 flex-1 truncate text-ink-2">
          {items.map((m) => m.title).join(" · ")}
        </span>
      </button>
      {open ? (
        <div className="mx-auto flex max-h-[40vh] max-w-[880px] flex-col gap-2 overflow-y-auto px-4 pb-3 sm:px-6">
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

type Jailed = ReadonlyMap<string, Quarantine>;

/** 알림이 가리키는 파드의 격리. */
function jailOf(m: ChannelMessage, jailed: Jailed): Quarantine | undefined {
  const ns = m.labels?.namespace;
  const pod = m.labels?.pod;
  return ns && pod ? jailed.get(`${ns}/${pod}`) : undefined;
}

/** 알림이 가리키는 파드가 격리됐으면 보이는 표시. 보안 화면의 격리 보기로 간다. */
function Jail({ m, jailed }: { m: ChannelMessage; jailed: Jailed }) {
  const q = jailOf(m, jailed);
  if (!q) return null;
  const label =
    q.state === "held"
      ? "격리 중"
      : q.state === "gone"
        ? "격리 후 지워짐"
        : "격리 풀림";
  return (
    <Link
      to={`/security?view=quarantine&namespace=${encodeURIComponent(q.pod.namespace)}`}
      onClick={(e) => e.stopPropagation()}
      title={`${q.pod.name}: 격리 근거·시각·지금 상태 보기`}
      className={`inline-flex items-center gap-1 rounded-full px-2 py-px text-xs font-bold hover:underline ${q.state === "held" ? "bg-st-error-soft text-st-error" : "bg-raised text-ink-2"}`}
    >
      {`🔒 ${label}`}
    </Link>
  );
}

/** 런타임 이상 판단 알림(RuntimeSession*)과 그 조사 결과에서: 왜 그렇게 판단했는지(신호)와 실행한 명령을 보안 화면에서 본다. */
function Judged({ m }: { m: ChannelMessage }) {
  const name = m.labels?.alertname ?? "";
  if (!name.startsWith("RuntimeSession")) return null;
  const sp = new URLSearchParams({ view: "runtime" });
  if (m.labels?.namespace) sp.set("namespace", m.labels.namespace);
  if (m.labels?.pod) sp.set("pod", m.labels.pod);
  return (
    <Link
      to={`/security?${sp.toString()}`}
      onClick={(e) => e.stopPropagation()}
      title="판단 이유(신호와 점수)와 실행한 명령 보기"
      className="inline-flex items-center gap-1 rounded-full bg-raised px-2 py-px text-xs font-bold text-accent hover:underline"
    >
      판단 근거 보기
    </Link>
  );
}

function AlertCard({
  m,
  now,
  targets,
  jailed,
}: {
  m: ChannelMessage;
  now: number;
  targets: Channel[];
  jailed: Jailed;
}) {
  const [open, setOpen] = useState(false);
  const held = jailOf(m, jailed)?.state === "held";
  const t = tone(m, held);
  const ended = held ? "알림 멈춤" : "해소";
  const at = when(m);
  const labels = Object.entries(m.labels ?? {}).sort(([a], [b]) =>
    a.localeCompare(b),
  );
  const ns = m.labels?.namespace;
  const about = alertTarget(m.labels);
  const where = [ns, m.labels?.pod ?? m.labels?.deployment ?? m.labels?.service]
    .filter(Boolean)
    .join("/");
  return (
    <article
      className={`rounded-md border border-l-4 border-line bg-surface ${t.bar}`}
    >
      <div className="flex items-center hover:bg-raised">
        <button
          type="button"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
          className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2.5 gap-y-1 py-2 pl-3.5 text-left"
        >
          <span
            title={t.hint}
            className={`rounded-full px-2 py-px text-xs font-bold ${t.badge}`}
          >
            {t.text}
          </span>
          <span className="min-w-0 flex-1 font-semibold break-all text-ink">
            {m.title}
          </span>
          {where ? (
            <span className="font-mono text-xs text-ink-3">{where}</span>
          ) : null}
          <span className="tnum text-xs text-ink-3" title={formatFull(at)}>
            {hhmm(at)}
            {m.status === "resolved" && m.endsAt
              ? ` · ${ended} ${formatRelative(parseTime(m.endsAt) ?? now, now)}`
              : ""}
          </span>
        </button>
        <span className="shrink-0 px-3.5">
          <Jail m={m} jailed={jailed} />
          <Judged m={m} />
        </span>
      </div>
      {open ? (
        <div className="flex flex-col gap-2.5 border-t border-line px-3.5 py-3 text-sm">
          {m.body ? (
            <SlackText text={m.body ?? ""} className="text-ink" />
          ) : null}
          <p className="text-ink-2">
            {`시작 ${formatFull(at)}`}
            {m.status === "resolved" && m.endsAt
              ? ` · ${ended} ${formatFull(parseTime(m.endsAt) ?? now)}`
              : m.status === "firing"
                ? " · 아직 해소되지 않음"
                : ""}
            {held
              ? " · 파드는 아직 격리 중 (조사가 끝나면 격리 파드 삭제)"
              : ""}
          </p>
          {labels.length > 0 ? (
            <dl className="flex flex-wrap gap-1.5" aria-label="라벨">
              {labels.map(([k, v]) => (
                <div
                  key={k}
                  className="rounded border border-line bg-raised px-2 py-0.5 font-mono text-xs"
                >
                  <dt className="inline text-ink-3">{k}=</dt>
                  <dd className="inline break-all text-ink">{v}</dd>
                </div>
              ))}
            </dl>
          ) : null}
          <div className="flex flex-wrap gap-2">
            {m.links.map((l) => (
              <a
                key={l.url}
                href={l.url}
                target="_blank"
                rel="noreferrer noopener"
                className={BUTTON}
              >
                {l.label || "링크"}
              </a>
            ))}
            {about ? (
              <>
                <Link to={findLink(about)} className={BUTTON}>
                  {`${about.name} 보기`}
                </Link>
                <Link to={incidentsLink(about)} className={BUTTON}>
                  장애 기록
                </Link>
              </>
            ) : ns ? (
              <Link
                to={`/resources/workloads?namespace=${encodeURIComponent(ns)}`}
                className={BUTTON}
              >
                {`${ns} 워크로드 보기`}
              </Link>
            ) : null}
          </div>
          {m.labels?.alertname && targets.length > 0 ? (
            <RouteTo alertname={m.labels.alertname} targets={targets} />
          ) : null}
          <p className="text-xs text-ink-3">{`Alertmanager · 받은 때 ${formatFull(parseTime(m.createdAt) ?? now)}${m.updatedAt !== m.createdAt ? ` · 마지막 갱신 ${formatFull(parseTime(m.updatedAt) ?? now)}` : ""}`}</p>
        </div>
      ) : null}
    </article>
  );
}

function Question({ m }: { m: ChannelMessage }) {
  const at = parseTime(m.createdAt) ?? 0;
  return (
    <div className="flex flex-col items-end gap-1 pl-10 sm:pl-24">
      <p className="text-xs text-ink-3">
        <span className="font-bold text-ink-2">
          {m.authorName || "알 수 없는 사용자"}
        </span>
        <span className="tnum ml-2" title={formatFull(at)}>
          {hhmm(at)}
        </span>
      </p>
      <p className="max-w-full rounded-2xl rounded-tr-sm bg-accent px-3.5 py-2 text-sm whitespace-pre-wrap break-words text-accent-ink">
        {m.body || m.title}
      </p>
      {m.labels?.about_uid ? <AboutChip labels={m.labels} /> : null}
    </div>
  );
}

/**
 * 채널 밖 네임스페이스가 나온 질문: 이 채널은 정한 네임스페이스만 보므로, 내 권한으로 넓힐지 묻는다.
 * 묻는 사람만 고른다. 고를 때까지 챗봇에 넘기지 않는다.
 */
function ScopeConfirm({
  m,
  channel,
  now,
}: {
  m: ChannelMessage;
  channel: Channel;
  now: number;
}) {
  const me = useQuery(accessMeQuery());
  const change = useChange();
  const client = useQueryClient();
  const outside = (m.labels?.outside ?? "").split(",").filter(Boolean);
  const inside = [
    ...new Set(
      (channel.routes ?? []).flatMap((r) =>
        r.matchers
          .filter((x) => x.label === "namespace" && x.op === "=")
          .map((x) => x.value),
      ),
    ),
  ];
  const expired = now - (parseTime(m.createdAt) ?? now) > PICKUP_MS;
  const mine = me.data?.id === m.author;
  const pick = (wide: boolean) =>
    change.mutate(async () => {
      await api.channelQuestionScope(channel.id, m.id, wide);
      await client.invalidateQueries({ queryKey: ["channels"] });
    });
  return (
    <div
      role="group"
      aria-label="조회 범위 확인"
      className="ml-10 flex max-w-[640px] flex-col gap-2 self-end rounded-xl border border-st-degraded bg-surface px-3.5 py-3 text-sm sm:ml-24"
    >
      <p className="text-ink">
        {inside.length ? (
          <>
            이 채널은 <b>{inside.join(", ")}</b> 만 봅니다.{" "}
          </>
        ) : (
          "이 채널은 정한 네임스페이스만 봅니다. "
        )}
        질문에 나온 <b>{outside.join(", ")}</b> 는 채널 밖이라, 답하려면 묻는
        사람의 권한으로 봐야 합니다.
      </p>
      {expired ? (
        <p className="text-ink-3">
          고르지 않아 넘기지 않았습니다. 다시 물어 주세요.
        </p>
      ) : mine ? (
        <>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              disabled={change.isPending}
              onClick={() => pick(true)}
              className="h-8 rounded-md bg-accent px-3 font-bold text-accent-ink hover:opacity-90 disabled:opacity-50"
            >
              내 권한으로 묻기
            </button>
            <button
              type="button"
              disabled={change.isPending}
              onClick={() => pick(false)}
              className="h-8 rounded-md border border-line-strong bg-surface px-3 font-bold text-ink hover:bg-raised disabled:opacity-50"
            >
              채널 안에서만 묻기
            </button>
          </div>
          <p className="text-xs text-ink-3">
            내 권한으로 물으면 이 질문 하나만 챗봇이 내 권한으로 조회하고, 감사
            기록에 남습니다.
          </p>
          <Failure error={change.error} />
        </>
      ) : (
        <p className="text-ink-3">묻는 사람이 고르기를 기다리고 있습니다.</p>
      )}
    </div>
  );
}

/** 질문할 때 보고 있던 리소스로 돌아가는 링크 (볼 권한은 탐색기가 다시 확인한다). */
function AboutChip({ labels }: { labels: Record<string, string> }) {
  const at = parseTime(labels.about_at);
  const sp = new URLSearchParams({ uid: labels.about_uid ?? "" });
  if (labels.about_namespace) sp.set("namespace", labels.about_namespace);
  if (labels.about_at) sp.set("at", labels.about_at);
  return (
    <Link
      to={{ pathname: "/explore", search: `?${sp.toString()}` }}
      title="질문할 때 보고 있던 리소스로 갑니다"
      className="inline-flex max-w-full items-center gap-1.5 rounded-full border border-line px-2.5 py-0.5 text-xs text-ink-2 hover:border-accent hover:text-accent"
    >
      <span className="font-semibold">{labels.about_kind}</span>
      <span className="truncate">{`${labels.about_namespace ? `${labels.about_namespace}/` : ""}${labels.about_name ?? ""}`}</span>
      <span className="shrink-0 text-ink-3">
        {at === null ? "· 지금" : `· ${formatFull(at)} 시점`}
      </span>
    </Link>
  );
}

/** 답을 기다리는 동안: 움직이는 점과 지난 초. 빈 칸으로 멈춰 보이지 않게 한다. */
function Waiting({ text, since }: { text: string; since: number | null }) {
  const busy = text.endsWith("있습니다") || text.endsWith("중입니다");
  const [tick, setTick] = useState(() => Date.now());
  useEffect(() => {
    if (!busy) return;
    const id = window.setInterval(() => setTick(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [busy]);
  const secs =
    since === null ? null : Math.max(0, Math.round((tick - since) / 1000));
  return (
    <div className="flex items-center gap-2.5 pr-10 sm:pr-24" role="status">
      <Avatar top={false} />
      <p
        className={`flex items-center gap-2 rounded-2xl rounded-tl-sm border border-line px-3.5 py-2 text-sm ${busy ? "text-ink-2" : "text-st-degraded"}`}
      >
        {busy ? (
          <span className="inline-flex gap-1" aria-hidden="true">
            {[0, 150, 300].map((d) => (
              <span
                key={d}
                className="h-1.5 w-1.5 rounded-full bg-accent motion-safe:animate-bounce"
                style={{ animationDelay: `${d}ms` }}
              />
            ))}
          </span>
        ) : null}
        {text}
        {busy && secs !== null && secs < 600 ? (
          <span className="tnum text-xs text-ink-3">{`${secs}초`}</span>
        ) : null}
      </p>
    </div>
  );
}

/** 막 도착한 답은 한 번에 뜨지 않고 1초 남짓 동안 앞에서부터 나타난다. 움직임 줄이기 설정이면 바로 다 보인다. */
function useReveal(text: string, updatedAt: string): string {
  // 시작 시각을 기준으로 시간에 비례해 드러낸다. requestAnimationFrame 은 창이 가려지면 멈춰 답이 빈 채로 남았다 (12-04 운영에서 확인).
  // 타이머는 가려진 창에서도 (느리게라도) 돌고, REVEAL_MS 가 지나면 한 번에 전체를 보인다.
  const [start] = useState(() => {
    const fresh = Date.now() - (parseTime(updatedAt) ?? 0) < 20_000;
    const reduce =
      typeof window.matchMedia !== "function" ||
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    return fresh && !reduce ? Date.now() : null;
  });
  const [n, setN] = useState(start === null ? Infinity : 0);
  useEffect(() => {
    if (start === null || n >= text.length) return;
    const id = window.setTimeout(() => {
      const p = (Date.now() - start) / REVEAL_MS;
      setN(p >= 1 ? Infinity : Math.max(n + 1, Math.floor(text.length * p)));
    }, 30);
    return () => window.clearTimeout(id);
  }, [n, start, text.length]);
  return n >= text.length ? text : text.slice(0, n);
}

/** 새 답을 드러내는 데 걸리는 시간 */
const REVEAL_MS = 1200;

const Avatar = ({ top = true }: { top?: boolean }) => (
  <span
    className={`${top ? "mt-5" : ""} inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-accent-soft text-accent`}
  >
    <BotIcon width={16} height={16} />
  </span>
);

/** 챗봇의 글: 질문의 답, 또는 알림 조사 결과·조치 같은 챗봇 알림. 긴 글은 접어 둔다. */
/** 챗봇 글의 스레드 답글 (Slack 스레드와 같은 내용). 누를 버튼이 있으면 처음부터 펼친다. */
function Thread({
  items,
  channel,
  now,
  jailed,
}: {
  items: ChannelMessage[];
  channel: Channel;
  now: number;
  jailed: Jailed;
}) {
  const pending = items.some((r) => (r.actions?.length ?? 0) > 0);
  const [open, setOpen] = useState(pending);
  const latest = items[items.length - 1];
  const latestAt = parseTime(latest?.createdAt ?? "") ?? 0;
  const preview = plainOf(
    (latest?.body || latest?.title || "").split("\n").find((l) => l.trim()) ??
      "",
  );
  return (
    <div className="flex flex-col gap-2">
      <button
        type="button"
        aria-expanded={open}
        aria-label={open ? "스레드 접기" : `스레드 답글 ${items.length}개`}
        onClick={() => setOpen(!open)}
        className={`flex max-w-full items-center gap-2 self-start rounded-lg border px-2.5 py-1.5 text-left text-xs ${open ? "border-transparent text-ink-3 hover:text-ink" : "border-line bg-surface hover:border-accent"}`}
      >
        {open ? (
          <ChevronDownIcon width={13} height={13} />
        ) : (
          <ChevronRightIcon width={13} height={13} />
        )}
        <span className="shrink-0 font-bold text-accent">
          {open ? "스레드 접기" : `답글 ${items.length}개`}
        </span>
        {!open && preview ? (
          <>
            <span className="min-w-0 truncate text-ink-2">{preview}</span>
            <span className="tnum shrink-0 text-ink-3">{`마지막 ${hhmm(latestAt)}`}</span>
          </>
        ) : null}
      </button>
      {open ? (
        <div
          className="flex flex-col gap-2 border-l-2 border-line pl-3"
          role="list"
          aria-label="스레드 답글"
        >
          {items.map((r) => (
            <div key={r.id} role="listitem">
              <BotMessage
                m={r}
                channel={channel}
                now={now}
                jailed={jailed}
                nested
              />
            </div>
          ))}
        </div>
      ) : null}
    </div>
  );
}

function BotMessage({
  m,
  quote,
  channel,
  now,
  jailed,
  onReply,
  replies,
  nested = false,
}: {
  m: ChannelMessage;
  quote?: ChannelMessage;
  channel: Channel;
  now: number;
  jailed: Jailed;
  onReply?: () => void;
  replies?: ChannelMessage[] | undefined;
  nested?: boolean;
}) {
  const at = parseTime(m.createdAt) ?? 0;
  // 스레드 답글은 Slack 스레드의 글처럼 제목 없이 본문만 보인다
  const notice = m.kind !== "answer" && !m.parent;
  // 답은 한 줄짜리라도 본문을 보인다
  const raw = m.body || (notice ? "" : m.title);
  // 알림의 제목이 본문 첫 줄을 자른 것이면 제목을 버리고 본문 첫 줄을 머리로 (같은 글을 두 번 보이지 않는다)
  const head = notice ? cardHead(m.title, m.body ?? "") : null;
  const full = head ? head.rest : raw;
  const body = useReveal(full, m.updatedAt);
  const long = full.split("\n").length > 18 || full.length > 1100;
  const [open, setOpen] = useState(false);
  const fix = m.kind === "bot" ? fixIdOf(m) : null;
  const repeat = notice ? repeatOf(m.body ?? "") : null;
  if (repeat && !m.actions?.length && !replies?.length)
    return <RepeatLine m={m} r={repeat} at={at} nested={nested} />;
  return (
    <div
      className={`flex items-start gap-2.5 ${nested ? "" : "pr-10 sm:pr-24"}`}
    >
      {nested ? null : <Avatar />}
      <div className="flex min-w-0 flex-col gap-1">
        <p className="text-xs text-ink-3">
          <span className="font-bold text-ink-2">챗봇</span>
          {notice ? (
            <span className="ml-2 rounded-full bg-accent-soft px-1.5 py-px font-bold text-accent">
              {head?.label || "알림"}
            </span>
          ) : null}
          {m.parent && !nested ? (
            <span className="ml-2 rounded-full bg-raised px-1.5 py-px font-bold text-ink-2">
              스레드 답글
            </span>
          ) : null}
          <span className="tnum ml-2" title={formatFull(at)}>
            {hhmm(at)}
          </span>
          <span className="ml-2">
            <Jail m={m} jailed={jailed} />
            <Judged m={m} />
          </span>
        </p>
        {quote ? (
          <p className="truncate border-l-2 border-line-strong pl-2 text-xs text-ink-3">{`↳ ${quote.authorName || "질문"}: ${quote.title}`}</p>
        ) : null}
        <div className="rounded-2xl rounded-tl-sm border border-line bg-surface px-3.5 py-2 text-sm">
          {head?.headline ? (
            <SlackText text={head.headline} className="font-bold text-ink" />
          ) : null}
          {body ? (
            <BotBody
              text={body}
              answered={!!replies?.length}
              className={`text-ink ${long && !open ? "max-h-96 overflow-hidden [mask-image:linear-gradient(to_bottom,black_75%,transparent)]" : ""} ${head?.headline ? "mt-1" : ""}`}
            />
          ) : null}
          {long ? (
            <button
              type="button"
              onClick={() => setOpen(!open)}
              className="mt-1 text-xs font-bold text-accent hover:underline"
            >
              {open ? "접기" : "전체 보기"}
            </button>
          ) : null}
          {m.actions?.length ? (
            <div className="mt-2">
              <ActionBar channel={channel} m={m} now={now} />
            </div>
          ) : null}
          {fix ? (
            <Link
              to={`/fixes/${fix}`}
              className="mt-2 inline-flex items-center gap-1 text-sm font-bold text-accent hover:underline"
            >
              수정안 화면에서 보기 (바뀌는 줄, 기록)
              <ChevronRightIcon width={13} height={13} />
            </Link>
          ) : null}
          {m.links.length > 0 ? (
            <div className="mt-2 flex flex-wrap gap-x-3 gap-y-1">
              {m.links.map((l) => (
                <a
                  key={l.url}
                  href={l.url}
                  target="_blank"
                  rel="noreferrer noopener"
                  className="text-sm text-accent underline"
                >
                  {l.label || "링크"}
                </a>
              ))}
            </div>
          ) : null}
        </div>
        {onReply ? (
          <div>
            <button
              type="button"
              onClick={onReply}
              className="text-xs font-bold text-ink-3 hover:text-ink"
            >
              이어서 묻기
            </button>
          </div>
        ) : null}
        {replies?.length ? (
          <Thread items={replies} channel={channel} now={now} jailed={jailed} />
        ) : null}
      </div>
    </div>
  );
}

/** 같은 상황이 이어져 다시 조사하지 않았다는 글: 카드 대신 한 줄. 눌러야 그때의 결론과 원문을 본다. */
function RepeatLine({
  m,
  r,
  at,
  nested,
}: {
  m: ChannelMessage;
  r: NonNullable<ReturnType<typeof repeatOf>>;
  at: number;
  nested: boolean;
}) {
  const [open, setOpen] = useState(false);
  return (
    <div className={`flex flex-col gap-1 ${nested ? "" : "pl-9"}`}>
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        className="flex max-w-full items-center gap-2 self-start rounded-full border border-line px-3 py-1 text-left text-xs text-ink-2 hover:border-line-strong"
      >
        <span className="tnum text-ink-3">{hhmm(at)}</span>
        <span className="font-semibold text-ink">같은 상황 계속</span>
        {r.alert ? (
          <code className="rounded bg-raised px-1 font-mono">{r.alert}</code>
        ) : null}
        {r.incident ? <span>{`사건 #${r.incident}`}</span> : null}
        {r.first ? (
          <span className="text-ink-3">{`첫 조사 ${r.first}`}</span>
        ) : null}
        <span className="text-ink-3">· 다시 조사하지 않음</span>
      </button>
      {open ? (
        <div className="ml-3 rounded-lg border border-line bg-surface px-3 py-2 text-sm">
          {r.verdict ? (
            <p className="text-ink">
              <span className="font-semibold">그때의 결론</span> {r.verdict}
            </p>
          ) : null}
          <SlackText text={m.body ?? ""} className="mt-1 text-xs text-ink-3" />
        </div>
      ) : null}
    </div>
  );
}

/** 챗봇의 수정안 진행 글이면 그 수정안 id. 버튼 값(act_fix_*)이나 꼬리의 "수정안 `id`" 에서 찾는다 (버튼은 끝나면 빠진다). */
function fixIdOf(m: ChannelMessage): string | null {
  const a = m.actions?.find(
    (x) => x.id.startsWith("act_fix_") && /^[0-9a-f]{12}$/.test(x.value),
  );
  if (a) return a.value;
  const hit = /수정안 `?([0-9a-f]{12})`?/.exec(m.body ?? "");
  return hit?.[1] ?? null;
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
    <div className="shrink-0 border-t border-line bg-bg px-4 pt-3 pb-3 sm:px-6">
      <BotNotice what="질문" className="mx-auto mb-2 max-w-[880px]" />
      <form
        className="mx-auto flex max-w-[880px] flex-col gap-1.5"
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
            placeholder={
              reply
                ? "앞의 답에 이어서 물어보세요"
                : `${channel.name}에 대해 챗봇에게 물어보세요 (예: demo-app 이 왜 재시작해?)`
            }
            className="max-h-[200px] min-h-[24px] flex-1 resize-none bg-transparent py-1 text-sm text-ink outline-none placeholder:text-ink-3"
          />
          <button
            type="submit"
            aria-label="보내기"
            disabled={!text.trim() || change.isPending}
            className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-accent text-accent-ink hover:opacity-90 disabled:opacity-40"
          >
            <SendIcon width={16} height={16} />
          </button>
        </div>
        <p className="text-center text-xs text-ink-3">
          {`질문에는 답만 합니다 (조치는 챗봇 글의 승인 버튼으로) · 질문은 감사 기록에 남습니다 · Enter 보내기, Shift+Enter 줄바꿈${text.length > ASK_MAX * 0.8 ? ` · ${text.length}/${ASK_MAX}` : ""}`}
        </p>
        <Failure error={change.error} />
      </form>
    </div>
  );
}

/** 기타 알림에서: 이 알림 이름(alertname)을 고른 채널의 연결 조건에 더한다. 이미 받은 글은 옮기지 않는다. */
function RouteTo({
  alertname,
  targets,
}: {
  alertname: string;
  targets: Channel[];
}) {
  const [to, setTo] = useState(targets[0]?.id ?? "");
  const [done, setDone] = useState("");
  const change = useChange();
  const client = useQueryClient();
  const target = targets.find((c) => c.id === to);
  const has = (c: Channel) =>
    (c.routes ?? []).some(
      (r) =>
        (r.source === "any" || r.source === "alertmanager") &&
        r.matchers.length === 1 &&
        r.matchers[0]?.label === "alertname" &&
        r.matchers[0].op === "=" &&
        r.matchers[0].value === alertname,
    );
  return (
    <div className="flex flex-wrap items-center gap-2 rounded-md border border-line bg-raised p-2.5">
      <span className="text-sm text-ink-2">
        앞으로 <code className="font-mono text-xs">alertname={alertname}</code>{" "}
        알림을
      </span>
      <select
        aria-label="보낼 채널"
        value={to}
        onChange={(e) => setTo(e.target.value)}
        className={sized("w-auto")}
      >
        {targets.map((c) => (
          <option key={c.id} value={c.id}>
            {c.name}
          </option>
        ))}
      </select>
      <button
        type="button"
        className={BUTTON}
        disabled={!target || has(target) || change.isPending}
        onClick={() => {
          if (!target) return;
          setDone("");
          change.mutate(async () => {
            const routes: ChannelRoute[] = [
              ...(target.routes ?? []),
              {
                source: "any",
                matchers: [{ label: "alertname", op: "=", value: alertname }],
              },
            ];
            await api.updateChannel(target.id, {
              name: target.name,
              description: target.description,
              routes,
            });
            await client.invalidateQueries({ queryKey: ["channels"] });
            setDone(target.name);
          });
        }}
      >
        {target && has(target) ? "이미 이 채널로 갑니다" : "채널로 보내기"}
      </button>
      {done ? (
        <span
          role="status"
          className="text-sm text-st-healthy"
        >{`${done} 채널의 연결 조건에 더했습니다. 새로 오는 알림부터 그 채널로 갑니다.`}</span>
      ) : null}
      <Failure error={change.error} />
    </div>
  );
}

/** 빈 채널에서 관리자에게: 연결 조건도 이 채널의 받는 토큰도 없으면 글이 들어올 길이 없다고 알린다. */
function EmptyCause({ channel }: { channel: Channel }) {
  const check = channel.canManage && channel.id !== "unsorted" && channel.routes?.length === 0;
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
