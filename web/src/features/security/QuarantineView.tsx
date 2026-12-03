import { useState } from "react";
import { Link } from "react-router";
import { useQuery } from "@tanstack/react-query";
import { quarantineQuery } from "../../api/queries";
import type { Quarantine } from "../../api/types";
import { KindBadge } from "../../components/KindBadge";
import { EmptyState, ErrorState, SkeletonRows } from "../../components/States";
import { namespaceLabel, namespaceParam } from "../../lib/kinds";
import { carrySearch, useUrlState, type UrlState } from "../../lib/params";
import { aroundWindow, canReplay, replaySearch } from "../../lib/replay";
import { useNow } from "../../lib/clock";
import { QuarantineStoryPanel } from "./QuarantineStory";
import { formatFull, formatRelative, parseTime, toIso } from "../../lib/time";

const STATE: Record<Quarantine["state"], { label: string; tone: string; hint: string }> = {
  held: { label: "격리 중", tone: "bg-st-error-soft text-st-error", hint: "모든 통신이 막힌 채 남아 있습니다. 조사가 끝나면 챗봇 카드의 ‘격리 파드 삭제’ 버튼으로 지웁니다." },
  gone: { label: "지워짐", tone: "bg-raised text-ink-2", hint: "격리된 채 지워졌습니다." },
  released: { label: "풀림", tone: "bg-raised text-st-healthy", hint: "격리 라벨이 빠졌습니다. 누가 풀었는지는 감사 기록과 Slack 스레드에서 확인하세요." },
};

/**
 * 격리된 파드: kube-chatops 가 보안 탐지(Tetragon 이벤트 → 이상 탐지)로 격리한 파드를 근거·시각·지금 상태와 함께 보인다.
 * 읽기만 한다. 격리하거나 풀거나 지우는 것은 챗봇의 승인 버튼으로 한다.
 */
export function QuarantineView() {
  const [url] = useUrlState();
  const query = useQuery(quarantineQuery(url.namespace, url.at));
  if (query.isPending) return <SkeletonRows rows={4} height={96} />;
  if (!query.data) return <ErrorState error={query.error} onRetry={() => void query.refetch()} />;
  const items = query.data.items;
  const held = items.filter((q) => q.state === "held").length;
  return (
    <div className="flex flex-col">
      <p className="border-b border-line px-5 py-3 text-sm text-ink-2">
        챗봇이 보안 탐지로 격리한 파드입니다 (최근 7일{url.at ? ", 고른 시점까지" : ""}). 격리하면 원래 라벨을 모두 떼어 서비스와 컨트롤러에서 빠지고, 네트워크 정책이 모든 통신을 막습니다. 여기서는 보기만 합니다.
        {held > 0 ? <strong className="ml-1 text-st-error">{`지금 격리 중 ${held}개.`}</strong> : null}
      </p>
      {items.length === 0 ? (
        <EmptyState title="격리된 파드가 없습니다" hint="최근 7일 동안 볼 수 있는 네임스페이스에서 격리된 파드가 없습니다." />
      ) : (
        <ul aria-label="격리된 파드" className="flex max-w-[1500px] flex-col gap-3 p-4 sm:px-5">
          {items.map((q, i) => (
            <QuarantineCard key={q.pod.uid} q={q} url={url} first={i === 0} />
          ))}
        </ul>
      )}
    </div>
  );
}

function QuarantineCard({ q, url, first }: { q: Quarantine; url: UrlState; first: boolean }) {
  const live = useNow();
  const [open, setOpen] = useState(first || q.state === "held");
  const now = url.atMs ?? live;
  const at = parseTime(q.quarantinedAt) ?? parseTime(q.stateAt);
  const st = STATE[q.state];
  const until = parseTime(q.stateAt);
  // 그때의 파드: 격리 시각 바로 뒤 (지워졌으면 지금은 없다)
  const podAt = q.state === "held" && !url.at ? null : at === null ? url.at : toIso(Math.min(now, at + 60_000));
  const replay = q.workload && canReplay(q.workload.kind) && at !== null ? aroundWindow(at, live, 15 * 60_000) : null;
  const about = (
    <dl className={`grid grid-cols-[72px_minmax(0,1fr)] gap-x-3 gap-y-1 text-sm ${open ? "" : "px-4 py-2"}`}>
      <dt className="text-ink-3">근거</dt>
      <dd className="break-words whitespace-pre-wrap text-ink">{q.reason || "기록 없음"}</dd>
      <dt className="text-ink-3">원래 앱</dt>
      <dd className="text-ink">
        {q.workload ? (
          <Link
            to={{ pathname: "/explore", search: carrySearch(url, { namespace: namespaceParam(q.workload.namespace), uid: q.workload.uid }) }}
            className="font-semibold hover:text-accent hover:underline"
          >
            {`${q.workload.kind} ${q.workload.name}`}
          </Link>
        ) : (
          q.app || "알 수 없음"
        )}
        {q.workload && q.app && q.app !== q.workload.name ? <span className="text-ink-3">{` (${q.app})`}</span> : null}
      </dd>
      <dt className="text-ink-3">지금</dt>
      <dd className="text-ink-2">
        {q.state === "held"
          ? `${q.phase || "상태 모름"}${q.node ? ` · 노드 ${q.node}` : ""} · 마지막 관측 ${until !== null ? formatRelative(until, now) : "-"}`
          : `${st.hint}${until !== null ? ` (${formatFull(until)})` : ""}`}
      </dd>
    </dl>
  );
  return (
    <li className={`rounded-lg border border-l-4 border-line bg-surface ${q.state === "held" ? "border-l-st-error" : "border-l-line-strong"}`}>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 px-4 py-3">
        <span className={`rounded px-1.5 py-px text-xs font-bold ${st.tone}`} title={st.hint}>
          {st.label}
        </span>
        <KindBadge kind="Pod" />
        <Link
          to={{ pathname: "/explore", search: carrySearch(url, { namespace: namespaceParam(q.pod.namespace), uid: q.pod.uid, at: podAt }) }}
          className="min-w-0 truncate text-sm font-bold break-all text-ink hover:text-accent hover:underline"
          title="탐색기에서 이 파드 보기"
        >
          {q.pod.name}
        </Link>
        <span className="text-sm text-ink-2">{namespaceLabel(q.pod.namespace)}</span>
        {at !== null ? (
          <span className="ml-auto text-xs text-ink-3" title={formatFull(at)}>
            {`격리 ${formatFull(at)} · ${formatRelative(at, now)}`}
          </span>
        ) : null}
      </div>
      {open ? <QuarantineStoryPanel q={q} about={about} /> : <div className="border-t border-line">{about}</div>}
      <div className="flex flex-wrap gap-x-4 gap-y-1 border-t border-line px-4 py-2 text-sm">
        <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} className="font-semibold text-ink hover:underline">
          {open ? "경과 접기" : "사건 경과 보기"}
        </button>
        {replay && q.workload ? (
          <Link
            to={{ pathname: `/replay/${encodeURIComponent(q.workload.uid)}`, search: replaySearch({ namespace: url.namespace, from: replay.from, to: replay.to, t: at !== null ? toIso(at) : null }) }}
            className="font-semibold text-accent hover:underline"
          >
            워크로드 재연 (격리 앞뒤 15분)
          </Link>
        ) : null}
        <Link to={{ pathname: "/explore", search: carrySearch(url, { namespace: namespaceParam(q.pod.namespace), uid: q.pod.uid, at: podAt }) }} className="font-semibold text-accent hover:underline">
          {podAt ? "격리 직후의 파드" : "파드 자세히"}
        </Link>
      </div>
    </li>
  );
}
