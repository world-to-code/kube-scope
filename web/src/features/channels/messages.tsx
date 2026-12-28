import { useEffect, useState, type ReactNode } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "react-router";
import { api } from "../../api/client";
import { accessMeQuery } from "../../api/queries";
import type { Channel, ChannelMessage, ChannelRoute } from "../../api/types";
import { BellIcon, BotIcon, ChevronRightIcon, ShieldIcon } from "../../components/icons";
import { SlackInline, SlackText } from "../../components/SlackText";
import { fixIdOf, hhmm, jailOf, PICKUP_MS, endedBy, tone, when, type Jailed } from "../../lib/chat";
import { alertTarget, findLink, incidentsLink } from "../../lib/recordLinks";
import { cardHead, replyHead, type repeatOf } from "../../lib/slackText";
import { formatFull, formatRelative, parseTime } from "../../lib/time";
import { useChange } from "../../lib/useChange";
import { BUTTON, FIELD, Failure } from "../access/parts";
import { BotBody } from "./BotBody";
import { ActionBar } from "./ChannelActions";

/** 알림이 가리키는 파드가 격리됐으면 보이는 표시. 보안 화면의 격리 보기로 간다. */
export function Jail({ m, jailed }: { m: ChannelMessage; jailed: Jailed }) {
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
      <ShieldIcon width={12} height={12} aria-hidden />
      {label}
    </Link>
  );
}

/** 런타임 이상 판단 알림(RuntimeSession*)과 그 조사 결과에서: 왜 그렇게 판단했는지(신호)와 실행한 명령을 보안 화면에서 본다. */
export function Judged({ m }: { m: ChannelMessage }) {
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
      className="inline-flex items-center gap-1 rounded-full bg-raised px-2 py-px text-xs font-bold text-link hover:underline"
    >
      판단 근거 보기
    </Link>
  );
}

export function AlertCard({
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
  const labels = Object.entries(m.labels ?? {})
    .filter(([k]) => k !== "ended_by")
    .sort(([a], [b]) => a.localeCompare(b));
  const ns = m.labels?.namespace;
  const about = alertTarget(m.labels);
  const where = [ns, m.labels?.pod ?? m.labels?.deployment ?? m.labels?.service]
    .filter(Boolean)
    .join("/");
  return (
    <article
      className="rounded-md border border-line bg-surface"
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
          <span className="min-w-[60%] flex-1 font-semibold break-words text-ink sm:min-w-0">
            {m.title}
          </span>
          {where ? (
            <span className="text-xs break-all text-ink-3">{where}</span>
          ) : null}
          <span className="tnum text-xs text-ink-3" title={formatFull(at)}>
            {hhmm(at)}
            {m.status === "resolved" && m.endsAt
              ? ` · ${ended} ${formatRelative(parseTime(m.endsAt) ?? now, now)}`
              : ""}
          </span>
        </button>
        <span className="flex shrink-0 gap-2 px-3.5 empty:px-1.5">
          <Jail m={m} jailed={jailed} />
          <Judged m={m} />
        </span>
      </div>
      {open ? (
        <div className="unfold flex flex-col gap-2.5 border-t border-line px-3.5 py-3 text-sm">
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
            {m.status === "resolved" && endedBy(m) ? ` · ${endedBy(m)}` : ""}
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

export function Question({ m }: { m: ChannelMessage }) {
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
      <p className="max-w-full rounded-2xl rounded-tr-sm bg-accent-soft px-4 py-2.5 text-base leading-[1.7] whitespace-pre-wrap break-words text-ink">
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
export function ScopeConfirm({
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
              className="h-8 rounded-md bg-primary px-3 font-bold text-primary-ink hover:opacity-90 disabled:opacity-50"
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
export function Waiting({ text, since }: { text: string; since: number | null }) {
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
    <div className="flex items-center gap-3" role="status">
      <span className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-accent-soft text-accent">
        <BotIcon width={18} height={18} />
      </span>
      <p
        className={`flex items-center gap-2 text-base ${busy ? "text-ink-2" : "text-st-degraded"}`}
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

/** 챗봇의 글 하나: 질문의 답이나 알림. 말풍선 없이 본문을 넓게 읽는다. */
export function BotMessage({ m, quote, channel, now, jailed, onReply }: { m: ChannelMessage; quote?: ChannelMessage | undefined; channel: Channel; now: number; jailed: Jailed; onReply?: (() => void) | undefined }) {
  const at = parseTime(m.createdAt) ?? 0;
  const answer = m.kind === "answer";
  const head = answer ? null : m.parent ? replyHead(m.title, m.body ?? "") : cardHead(m.title, m.body ?? "");
  // 답은 한 줄짜리라도 본문을 보인다
  const full = head ? head.rest : m.body || m.title;
  const body = useReveal(full, m.updatedAt);
  const long = full.split("\n").length > 40 || full.length > 2400;
  const [open, setOpen] = useState(false);
  return (
    <article aria-label={head?.headline || "챗봇 글"} className="flex items-start gap-3">
      <span className="mt-0.5 inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-accent-soft text-accent">
        <BotIcon width={18} height={18} />
      </span>
      <div className="flex min-w-0 flex-1 flex-col gap-2">
        <MessageHead label={head?.label ?? ""} at={at} m={m} jailed={jailed} />
        {quote ? <p className="truncate border-l-2 border-line-strong pl-2.5 text-sm text-ink-3">{`${quote.authorName || "질문"}: ${quote.title}`}</p> : null}
        {head?.headline ? (
          <h3 className="text-base leading-snug font-bold text-ink">
            <SlackInline text={head.headline} />
          </h3>
        ) : null}
        {body ? <BotBody text={body} className={long && !open ? "max-h-[640px] overflow-hidden [mask-image:linear-gradient(to_bottom,black_85%,transparent)]" : ""} /> : null}
        {long ? (
          <button type="button" onClick={() => setOpen(!open)} className="self-start text-sm font-bold text-accent hover:underline">
            {open ? "접기" : "전체 보기"}
          </button>
        ) : null}
        {answer && m.labels?.tools ? (
          <p className="text-xs text-ink-3">
            {"조회: "}
            <span className="font-mono">{m.labels.tools.split(",").join(" · ")}</span>
          </p>
        ) : null}
        <MessageTail m={m} channel={channel} now={now} />
        {onReply ? (
          <button type="button" onClick={onReply} className="self-start text-sm font-bold text-ink-3 hover:text-ink">
            이어서 묻기
          </button>
        ) : null}
      </div>
    </article>
  );
}

/** 채널 기록의 알림 줄: 왼쪽에 보낸 곳 아이콘(Alertmanager 종, 보안 관제 방패)을 두어 챗봇 글과 같은 줄에 선다 */
export function SpokenAlert({ m, children }: { m: ChannelMessage; children: ReactNode }) {
  const Icon = m.source === "siem" ? ShieldIcon : BellIcon;
  return (
    <div className="flex items-start gap-3">
      <span title={speakerOf(m)} className="mt-1 inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-raised text-ink-2">
        <Icon width={16} height={16} />
      </span>
      <div className="min-w-0 flex-1">{children}</div>
    </div>
  );
}

/** 글을 쓴 쪽: 알림은 보낸 곳, 질문은 사람, 나머지는 챗봇 */
function speakerOf(m: ChannelMessage): string {
  if (m.kind === "question") return m.authorName || "질문";
  if (m.source === "alertmanager") return "Alertmanager";
  if (m.source === "siem") return "보안 관제";
  return "챗봇";
}

/** 글의 첫 줄: 쓴 쪽 · 단계(조사, 수정안 등), 시각, 격리와 판단 근거로 가는 길 */
function MessageHead({ label, at, m, jailed }: { label: string; at: number; m: ChannelMessage; jailed: Jailed }) {
  const speaker = speakerOf(m);
  return (
    <p className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs text-ink-3">
      <span className="text-sm text-ink">
        <b className="font-bold">{speaker}</b>
        {label && label !== speaker ? <span className="font-semibold text-ink-2">{` · ${label}`}</span> : null}
      </span>
      <time dateTime={m.createdAt} className="tnum" title={formatFull(at)}>
        {hhmm(at)}
      </time>
      <Jail m={m} jailed={jailed} />
      <Judged m={m} />
    </p>
  );
}

/** 글의 끝: 승인 버튼, 수정안으로 가는 길, 링크 */
function MessageTail({ m, channel, now }: { m: ChannelMessage; channel: Channel; now: number }) {
  const fix = m.kind === "bot" ? fixIdOf(m) : null;
  return (
    <>
      {m.actions?.length ? <ActionBar channel={channel} m={m} now={now} /> : null}
      {fix || m.links.length > 0 ? (
        <p className="flex flex-wrap gap-x-4 gap-y-1 text-sm">
          {fix ? (
            <Link to={`/fixes/${fix}`} className="inline-flex items-center gap-1 font-bold text-accent hover:underline">
              수정안 화면에서 보기
              <ChevronRightIcon width={13} height={13} />
            </Link>
          ) : null}
          {m.links.map((l) => (
            <a key={l.url} href={l.url} target="_blank" rel="noreferrer noopener" className="text-accent underline underline-offset-2">
              {l.label || "링크"}
            </a>
          ))}
        </p>
      ) : null}
    </>
  );
}

/** 스레드 안의 글 하나 */
export function ThreadMessage({ m, channel, now, jailed, marked, answered = false, headline = true }: { m: ChannelMessage; channel: Channel; now: number; jailed: Jailed; /** 찾아온 글 */ marked: boolean; answered?: boolean; headline?: boolean }) {
  const head = m.parent ? replyHead(m.title, m.body ?? "") : cardHead(m.title, m.body ?? "");
  const body = useReveal(head.rest, m.updatedAt);
  return (
    <article id={`reply-${m.id}`} aria-label={head.headline || "챗봇 글"} aria-current={marked ? "true" : undefined} className={`flex flex-col gap-2.5 px-5 py-5 ${marked ? "bg-accent-soft/50" : ""}`}>
      <MessageHead label={m.parent ? head.label : "알림"} at={parseTime(m.createdAt) ?? 0} m={m} jailed={jailed} />
      {headline && head.headline ? (
        <h3 className="text-lg leading-snug font-bold text-ink">
          <SlackInline text={head.headline} />
        </h3>
      ) : null}
      {body ? <BotBody text={body} answered={answered} /> : null}
      <MessageTail m={m} channel={channel} now={now} />
    </article>
  );
}

/** 같은 상황이 이어져 다시 조사하지 않았다는 글: 카드 대신 한 줄. 눌러야 그때의 결론과 원문을 본다. */
export function RepeatLine({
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
        <div className="unfold ml-3 rounded-lg border border-line bg-surface px-3 py-2 text-sm">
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
        className={FIELD.replace("w-full", "w-auto")}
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

