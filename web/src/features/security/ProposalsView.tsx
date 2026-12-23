import { Link } from "react-router";
import { useQuery } from "@tanstack/react-query";
import { channelsQuery, proposalsQuery } from "../../api/queries";
import type { Channel, Proposal } from "../../api/types";
import { EmptyState, ErrorState, SkeletonRows } from "../../components/States";
import { useNow } from "../../lib/clock";
import { formatFull, formatRelative, parseTime } from "../../lib/time";
import { CheckIcon } from "../../components/icons";
import { ActionBar } from "../channels/ChannelActions";
import { ORDER, stageOf, type Stage } from "./proposalStage";

/** 챗봇이 낸 제안(정책 제안 등)을 한곳에: 어디까지 왔는지, 근거(카드 본문), 승인·무시 버튼, 적용된 오브젝트. */
export function ProposalsView() {
  const now = useNow();
  const query = useQuery(proposalsQuery());
  const channels = new Map((useQuery(channelsQuery()).data?.items ?? []).map((c) => [c.id, c] as const));
  if (query.isPending) return <SkeletonRows rows={4} height={64} />;
  if (!query.data) return <ErrorState error={query.error} onRetry={() => void query.refetch()} />;
  const items = [...query.data.items].sort((a, b) => ORDER[stageOf(a).key] - ORDER[stageOf(b).key]);
  if (items.length === 0)
    return (
      <EmptyState
        title="제안이 없습니다"
        hint="최근 90일 동안 볼 수 있는 채널에 챗봇이 올린 제안(라벨 proposal)이 없습니다. 정책 제안 학습을 돌리면 카드가 채널과 여기에 함께 보입니다."
      />
    );
  return (
    <section aria-label="제안" className="flex max-w-[1160px] flex-col gap-3 p-5">
      <p className="text-xs text-ink-3">
        챗봇이 채널에 올린 정책 제안입니다. 승인한 정책이 클러스터에 생기면 적용됨으로 바뀝니다.
      </p>
      <ul className="flex flex-col gap-3">
        {items.map((p) => (
          <ProposalCard key={p.proposal} p={p} channel={channels.get(p.channel)} now={now} />
        ))}
      </ul>
    </section>
  );
}

/** 모든 제안을 같은 네 단계로: 관찰 → 제안 → 검토(PR) → 적용. 무시·처리됨은 막대를 보이지 않는다. */
const STEPS = ["관찰", "제안", "검토", "적용"] as const;
const AT: Partial<Record<Stage["key"], number>> = { waiting: 1, pr: 2, applied: 3 };

function Steps({ stage }: { stage: Stage["key"] }) {
  const at = AT[stage];
  if (at === undefined) return null;
  return (
    <ol aria-label="단계" className="mt-2 flex flex-wrap items-center gap-1.5">
      {STEPS.map((s, i) => {
        const done = i < at || (stage === "applied" && i === at);
        const now = i === at && stage !== "applied";
        return (
          <li
            key={s}
            aria-current={now ? "step" : undefined}
            className={`inline-flex h-7 items-center gap-1 rounded-md border px-2.5 text-xs font-semibold ${now ? "border-ink bg-ink text-surface" : done ? "border-line-strong bg-surface text-ink-2" : "border-line bg-surface text-ink-3"}`}
          >
            {done ? <CheckIcon width={12} height={12} /> : null}
            {s}
          </li>
        );
      })}
    </ol>
  );
}

function ProposalCard({ p, channel, now }: { p: Proposal; channel: Channel | undefined; now: number }) {
  const stage = stageOf(p);
  const at = parseTime(p.updatedAt) ?? now;
  return (
    <li aria-label={`제안 ${p.proposal}`} className="rounded-lg border border-line bg-surface p-4">
      <div className="flex flex-wrap items-center gap-2">
        <span className={`rounded-full px-2 py-0.5 text-xs font-bold ${stage.tone}`}>{stage.text}</span>
        <p className="min-w-0 flex-1 font-bold break-words text-ink">{p.title}</p>
        <span className="tnum text-xs text-ink-3" title={formatFull(at)}>
          {formatRelative(at, now)}
        </span>
      </div>
      <Steps stage={stage.key} />
      <p className="mt-1 text-xs text-ink-3">
        제안 <code className="font-mono">{p.proposal}</code> · 채널{" "}
        <Link to={`/channels/${encodeURIComponent(p.channel)}`} className="font-bold text-accent hover:underline">
          {p.channelName || p.channel}
        </Link>
      </p>
      {p.body ? (
        <details className="mt-2">
          <summary className="cursor-pointer text-sm font-semibold text-ink-2">근거와 시뮬레이션</summary>
          <p className="mt-1 whitespace-pre-wrap break-words text-sm text-ink">{p.body}</p>
        </details>
      ) : null}
      {p.applied.length > 0 ? (
        <ul aria-label="적용된 오브젝트" className="mt-2 flex flex-col gap-0.5 text-sm">
          {p.applied.map((o) => (
            <li key={`${o.group}/${o.resource}/${o.namespace ?? ""}/${o.name}`}>
              {o.uid ? (
                <Link to={`/inspect/${encodeURIComponent(o.uid)}`} className="font-mono text-accent hover:underline">
                  {o.name}
                </Link>
              ) : (
                <span className="font-mono">{o.name}</span>
              )}
              <span className="ml-2 text-xs text-ink-3">{`${o.resource}.${o.group}${o.namespace ? ` · ${o.namespace}` : ""}`}</span>
            </li>
          ))}
        </ul>
      ) : null}
      {channel && (p.actions?.length ?? 0) > 0 ? (
        <div className="mt-3">
          <ActionBar channel={channel} m={p} now={now} />
        </div>
      ) : null}
      {p.links.length > 0 ? (
        <div className="mt-2 flex flex-wrap gap-x-3 gap-y-1">
          {p.links.map((l) => (
            <a key={l.url} href={l.url} target="_blank" rel="noreferrer noopener" className="text-sm text-accent underline">
              {l.label || "링크"}
            </a>
          ))}
        </div>
      ) : null}
    </li>
  );
}
