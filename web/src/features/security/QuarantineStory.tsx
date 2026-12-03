import { Link } from "react-router";
import { useQuery } from "@tanstack/react-query";
import { api } from "../../api/client";
import type { Quarantine } from "../../api/types";
import { ErrorState, SkeletonRows } from "../../components/States";
import { namespaceParam } from "../../lib/kinds";
import { carrySearch, useUrlState } from "../../lib/params";
import { formatClock, formatFull, parseTime, toIso } from "../../lib/time";
import { buildTimeline, summarize, type Tone } from "./quarantineTimeline";

const DOT: Record<Tone, string> = {
  attempt: "bg-st-degraded",
  blocked: "bg-st-error",
  alert: "bg-st-degraded",
  jail: "bg-st-error ring-4 ring-st-error-soft",
  pod: "bg-ink-3",
  bot: "bg-accent",
  done: "bg-st-healthy",
};

const LABEL: Record<Tone, string> = {
  attempt: "실행",
  blocked: "차단",
  alert: "알림",
  jail: "격리",
  pod: "파드",
  bot: "챗봇",
  done: "마무리",
};

const SECURITY_NOTE: Record<string, string> = {
  not_configured: "실행 시도(명령줄)는 Tetragon 이벤트가 쌓이는 Loki 를 설정해야 보입니다 (LOKI_URL, TETRAGON_LOKI_SELECTOR).",
  forbidden: "실행한 명령줄은 로그와 같이 다룹니다. 이 파드의 ‘로그 보기’ 권한이 있어야 보입니다.",
  unavailable: "Loki 에서 Tetragon 이벤트를 읽지 못했습니다. 잠시 후 다시 열어 보세요.",
};

/** 격리 하나의 경과: 무엇을 실행하려 했고, Tetragon 이 어떻게 막았고, 알림·격리·교체·챗봇 조사가 언제 있었는지. */
export function QuarantineStoryPanel({ q }: { q: Quarantine }) {
  const [url] = useUrlState();
  const story = useQuery({ queryKey: ["security", "quarantine", "story", q.pod.uid], queryFn: ({ signal }) => api.quarantineStory(q.pod.uid, signal), retry: false });
  const at = parseTime(q.quarantinedAt) ?? parseTime(q.stateAt) ?? 0;
  const end = Math.max(parseTime(q.stateAt) ?? at, at) + 30 * 60_000;
  const range = { from: toIso(at - 2 * 3_600_000), to: toIso(Math.min(end, at + 7 * 24 * 3_600_000)) };
  const messages = useQuery({
    queryKey: ["channels", "about", q.pod.namespace, q.pod.name, range.from],
    queryFn: ({ signal }) => api.podMessages({ namespace: q.pod.namespace, pod: q.pod.name, ...range }, signal),
    retry: false,
  });
  if (story.isPending) return <SkeletonRows rows={4} height={40} />;
  if (!story.data) return <ErrorState error={story.error} onRetry={() => void story.refetch()} />;
  const msgs = messages.data?.items ?? [];
  const entries = buildTimeline(story.data, msgs);
  const clock = (ms: number) => formatClock(ms, at);
  const sum = summarize(story.data, msgs, clock);
  const sec = story.data.security;
  return (
    <section aria-label="사건 경과" className="flex flex-col gap-3 border-t border-line px-4 py-3">
      {sum ? <p className="text-sm font-semibold text-ink">{sum}</p> : null}
      {sec.state !== "ok" ? <p className="rounded-md bg-raised px-3 py-2 text-xs text-ink-2">{SECURITY_NOTE[sec.state]}</p> : null}
      {sec.state === "ok" && sec.events.length === 0 ? (
        <p className="rounded-md bg-raised px-3 py-2 text-xs text-ink-2">{`격리 전 2시간~격리 뒤 30분에 이 파드의 Tetragon 이벤트가 없습니다. Loki 의 보존 기간이 지났거나, Tetragon 이 아닌 다른 탐지로 격리했을 수 있습니다.`}</p>
      ) : null}
      {sec.truncated ? <p className="text-xs text-st-degraded">이벤트가 많아 앞부분만 읽었습니다.</p> : null}
      {messages.isError ? <p className="text-xs text-ink-3">알림·챗봇 글을 불러오지 못했습니다 (채널 권한이 없을 수 있습니다).</p> : null}
      <ol className="relative flex flex-col gap-3 border-l-2 border-line pl-5">
        {entries.map((e) => (
          <li key={e.key} className="relative">
            <span className={`absolute top-1.5 -left-[27px] h-3 w-3 rounded-full ${DOT[e.tone]}`} aria-hidden />
            <p className="flex flex-wrap items-baseline gap-x-2 text-sm">
              <span className="tnum text-xs text-ink-3" title={formatFull(e.at)}>
                {clock(e.at)}
                {e.until ? ` ~ ${clock(e.until)}` : ""}
              </span>
              <span className="rounded bg-raised px-1.5 text-xs font-bold text-ink-2">{LABEL[e.tone]}</span>
              <span className="font-semibold text-ink">{e.title}</span>
            </p>
            {e.code ? <pre className="mt-1 overflow-x-auto rounded-md bg-sunken px-2.5 py-1.5 font-mono text-xs whitespace-pre-wrap break-all text-ink">{e.code}</pre> : null}
            {e.detail ? <p className="mt-1 text-xs whitespace-pre-wrap break-words text-ink-2">{e.detail}</p> : null}
            {e.link ? (
              <Link to={e.link.to} className="mt-1 inline-block text-xs font-semibold text-accent hover:underline">
                {e.link.label}
              </Link>
            ) : null}
            {e.ref ? (
              <Link to={{ pathname: "/explore", search: carrySearch(url, { namespace: namespaceParam(e.ref.namespace), uid: e.ref.uid }) }} className="mt-1 inline-block text-xs font-semibold text-accent hover:underline">
                새 파드 보기
              </Link>
            ) : null}
          </li>
        ))}
      </ol>
    </section>
  );
}
