import { Link, useLocation, useParams } from "react-router";
import { useQuery } from "@tanstack/react-query";
import { incidentsQuery, rolloutsQuery, storyQuery } from "../../api/queries";
import type { GitCommit, Incident, Rollout, RolloutSync, StoryDeploy } from "../../api/types";
import { Course } from "../../components/Course";
import { ChevronLeftIcon, FileIcon, ReplayIcon, RewindIcon } from "../../components/icons";
import { KindBadge } from "../../components/KindBadge";
import { EmptyState, ErrorState, SkeletonRows } from "../../components/States";
import { TimeText } from "../../components/TimeText";
import { useNow } from "../../lib/clock";
import { headline } from "../../lib/incidents";
import { namespaceLabel, namespaceParam } from "../../lib/kinds";
import { carrySearch, useUrlState, withView } from "../../lib/params";
import { commitUrl, replaySearch, rolloutWindow, shortRevision } from "../../lib/replay";
import { changeParts, deployer, entriesOf, resultOf, rolloutMoments, sinceStart, timeOfId, type Result } from "../../lib/rollouts";
import { parseTime } from "../../lib/time";

const HOUR = 3_600_000;
const NO_INCIDENTS: Incident[] = [];
const ACTION = "inline-flex h-9 items-center gap-2 rounded-md border border-line-strong bg-surface px-3 text-sm font-bold text-ink hover:border-accent hover:text-accent";
const LINK = "font-semibold text-accent underline-offset-2 hover:underline";
const CARD = "rounded-lg border border-line px-4 py-3.5";

const OUTCOME: Record<Result["outcome"], { title: (r: Result) => string; tone: string }> = {
  done: { title: (r) => `${r.text} 만에 완료`, tone: "text-ink" },
  trouble: { title: (r) => `배포 뒤 장애: ${r.incidents[0] ? headline(r.incidents[0]) : ""}`, tone: "text-st-degraded" },
  running: { title: () => "배포 진행 중", tone: "text-accent" },
  replaced: { title: () => "끝나기 전에 다음 배포로 바뀜", tone: "text-ink" },
  unknown: { title: () => "완료 기록 없음", tone: "text-ink" },
};

function CommitLine({ commit, note }: { commit: GitCommit; note?: string }) {
  return (
    <li className="flex flex-col gap-0.5">
      <span className="text-sm font-semibold break-words text-ink">{commit.title}</span>
      <span className="flex flex-wrap gap-x-2 text-xs text-ink-3">
        {note ? <span>{note}</span> : null}
        <a href={commit.url} target="_blank" rel="noreferrer" aria-label={`커밋 ${shortRevision(commit.sha)}`} className={`font-mono ${LINK}`}>
          {shortRevision(commit.sha)}
        </a>
        <span>{commit.repo}</span>
        <span>{commit.author}</span>
        {commit.pulls.map((p) => (
          <a key={p.number} href={p.url} target="_blank" rel="noreferrer" title={p.title} className={LINK}>{`PR #${p.number}`}</a>
        ))}
        {(commit.issues ?? []).map((i) => (
          <a key={i.number} href={i.url} target="_blank" rel="noreferrer" title={i.title} className={LINK}>{`이슈 #${i.number}`}</a>
        ))}
      </span>
    </li>
  );
}

/** 이 배포의 커밋. 앱 저장소의 원본 커밋을 앞세우고, 어느 Argo CD 앱이나 Flux 리소스가 어떻게 적용했는지 덧붙인다. */
function Commits({ deploy }: { deploy: StoryDeploy }) {
  const { commit, change } = deploy;
  const url = commitUrl(deploy.repoURL, deploy.revision);
  const sha = shortRevision(deploy.revision);
  const how = deploy.username ? `${deploy.username} 가 수동 동기화` : deploy.automated === null ? "" : deploy.automated ? "자동 동기화" : "수동 동기화";
  return (
    <div data-testid="rollout-commit" className="flex flex-col gap-3">
      <ul aria-label="커밋" className="flex flex-col gap-3">
        {commit?.source ? <CommitLine commit={commit.source} /> : null}
        {change ? <CommitLine commit={change} note={commit?.source ? "배포 저장소" : undefined} /> : commit ? <CommitLine commit={commit} note={commit.source ? "배포 저장소" : undefined} /> : null}
        {!commit && !change ? (
          <li className="text-sm text-ink-2">
            커밋{" "}
            {url ? (
              <a href={url} target="_blank" rel="noreferrer" aria-label={`커밋 ${sha}`} className={`font-mono ${LINK}`}>
                {sha}
              </a>
            ) : (
              <span className="font-mono font-semibold text-ink">{sha}</span>
            )}
          </li>
        ) : null}
      </ul>
      <p className="text-xs text-ink-3">
        {deployer(deploy.application).label}{" "}
        <Link to={`/inspect/${encodeURIComponent(deploy.application.uid)}`} className={LINK}>
          {deploy.application.name}
        </Link>
        {how ? ` · ${how}` : ""}
      </p>
    </div>
  );
}

function SpecChanges({ rollout }: { rollout: Rollout }) {
  const changes = rollout.changes ?? [];
  if (changes.length === 0) {
    return (
      <p className="text-sm text-ink-2">
        {rollout.changes ? "이미지와 요청·한도는 그대로입니다. 환경 변수나 어노테이션처럼 값을 저장하지 않는 곳이 바뀌었거나, 재시작만 한 배포입니다." : "앞 버전의 기록이 없어 바뀐 이미지와 한도를 비교하지 못했습니다."}
      </p>
    );
  }
  return (
    <ul aria-label="바뀐 이미지와 한도" className="flex flex-col gap-2">
      {changes.map((c, i) => {
        const p = changeParts(c);
        return (
          <li key={i} className="grid gap-x-4 sm:grid-cols-[160px_minmax(0,1fr)]" title={`${c.from || "없음"} → ${c.to || "없음"}`}>
            <span className="text-sm text-ink-2">
              {p.label}
              {p.name ? <span className="text-ink-3">{` ${p.name}`}</span> : null}
            </span>
            <span className="text-sm break-all text-ink-2">
              {p.from} → <b className="text-ink">{p.to}</b>
            </span>
          </li>
        );
      })}
    </ul>
  );
}

const TITLE = "mb-2 text-sm font-bold text-ink-2";

function Detail({ rollout: r, all, now }: { rollout: Rollout; all: readonly Rollout[]; now: number }) {
  const [url] = useUrlState();
  const namespace = url.namespace;
  const win = rolloutWindow(r, now);
  const around = windowOf(parseTime(r.startedAt) ?? now, now);
  const incidents = useQuery(incidentsQuery({ namespace: namespaceParam(r.workload.namespace), ...around })).data?.items ?? NO_INCIDENTS;
  const story = useQuery(storyQuery({ uid: r.workload.uid, from: win.from, to: win.to }));
  const result = resultOf(r, all, incidents, now);
  const { title, tone } = OUTCOME[result.outcome];
  const pod = story.data?.members.find((m) => m.kind === "Pod" && m.owner === r.replicaSet.uid);
  const graph = { pathname: "/explore", search: carrySearch(url, { namespace: namespace ?? namespaceParam(r.workload.namespace), uid: r.workload.uid, tab: "graph", at: r.startedAt }) };

  return (
    <article aria-label={r.workload.name} className="mx-auto flex w-full max-w-[960px] flex-col gap-6 px-4 pt-5 pb-12 sm:px-6">
      <header className="flex flex-col gap-2">
        <p className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
          <Link to={{ pathname: `/inspect/${encodeURIComponent(r.workload.uid)}`, search: carrySearch(url) }} title={`${r.workload.name} 자세히 보기`} className="min-w-0 truncate text-base font-bold text-ink hover:text-accent hover:underline">
            {r.workload.name}
          </Link>
          <KindBadge kind={r.workload.kind} className="h-5! w-auto! px-1.5!" />
          <span className="text-sm text-ink-3">{namespaceLabel(r.workload.namespace)}</span>
        </p>
        <h2 className={`text-xl leading-snug font-bold text-balance ${result.status === "error" ? "text-st-error" : tone}`}>{title(result)}</h2>
        <p className="tnum flex flex-wrap items-baseline gap-x-2 gap-y-1 text-sm text-ink-2">
          <span className="inline-flex items-baseline gap-1">
            <TimeText iso={r.startedAt} /> 시작
          </span>
          {r.pods > 0 ? <span className="before:mr-2 before:content-['·']">{`새 Pod ${r.pods}개`}</span> : null}
          {result.outcome === "trouble" ? <span className="before:mr-2 before:content-['·']">{result.text === "끝나지 않음" ? "배포가 끝나지 않음" : `${result.text} 만에 완료`}</span> : null}
        </p>
        {result.outcome === "unknown" ? <p className="text-sm text-ink-2">Deployment 가 다시 안정된 기록이 없습니다. 실패했다는 뜻은 아닙니다.</p> : null}
        <div className="mt-2 flex flex-wrap gap-2">
          <Link to={{ pathname: `/replay/${encodeURIComponent(r.workload.uid)}`, search: replaySearch({ namespace, from: win.from, to: win.to }) }} className={ACTION} title="Pod 가 바뀌는 과정을 순서대로 다시 봅니다">
            <ReplayIcon width={16} height={16} />
            재연으로 보기
          </Link>
          {pod ? (
            <Link to={{ pathname: `/inspect/${encodeURIComponent(pod.uid)}`, search: withView(carrySearch(url), "logs") }} className={ACTION} title={`${pod.name} 의 로그`}>
              <FileIcon width={16} height={16} />새 Pod 로그
            </Link>
          ) : null}
          <Link to={graph} className={ACTION} title="배포가 시작된 순간의 관계 그래프를 봅니다">
            <RewindIcon width={16} height={16} />
            시작 순간의 그래프
          </Link>
        </div>
      </header>

      {result.incidents.length > 0 ? (
        <section aria-label="이어진 장애" className="flex flex-col gap-2 rounded-lg border border-line bg-raised px-4 py-3">
          {result.incidents.map((i) => (
            <span key={i.id} className="flex min-w-0 flex-wrap items-baseline gap-x-3 gap-y-1 text-sm">
              <span className="text-ink-2">{`배포 시작 ${sinceStart(i.start, r.startedAt) || "직후"} 장애 시작`}</span>
              <Link to={{ pathname: `/incidents/${encodeURIComponent(i.id)}`, search: carrySearch(url) }} className={`min-w-0 truncate ${LINK}`}>
                {result.incidents.length > 1 ? headline(i) : "장애 상세 보기"}
              </Link>
            </span>
          ))}
          <span className="text-xs text-ink-3">시간 순서로 이은 것이라 원인이라는 뜻은 아닙니다.</span>
        </section>
      ) : null}

      <section aria-label="바뀐 것">
        <h3 className={TITLE}>바뀐 것</h3>
        <div className={`flex flex-col divide-y divide-line ${CARD} [&>*]:py-3 [&>*:first-child]:pt-0 [&>*:last-child]:pb-0`}>
          <SpecChanges rollout={r} />
          {r.origin ? <Commits deploy={r.origin} /> : null}
        </div>
      </section>

      <section>
        <h3 className={TITLE}>경과</h3>
        {story.isPending ? <SkeletonRows rows={3} height={44} /> : <Course moments={rolloutMoments(r, result, story.data)} ongoing={result.outcome === "running" ? "진행 중" : null} tone="accent" />}
        {story.isError ? <p className="text-sm text-ink-3">Pod 의 기록을 읽지 못해 시작과 끝만 보입니다.</p> : null}
      </section>
    </article>
  );
}

const CHANGE_TEXT = { Created: "생성", Updated: "변경" } as const;

/** 새 ReplicaSet 없이 끝난 Argo CD 동기화나 Flux 적용 하나 */
function SyncDetail({ sync }: { sync: RolloutSync }) {
  const [url] = useUrlState();
  return (
    <article aria-label={sync.application.name} className="mx-auto flex w-full max-w-[960px] flex-col gap-6 px-4 pt-5 pb-12 sm:px-6">
      <header className="flex flex-col gap-2">
        <p className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
          <span className="min-w-0 truncate text-base font-bold text-ink">{sync.application.name}</span>
          <KindBadge kind={sync.application.kind || "Application"} className="h-5! w-auto! px-1.5!" />
        </p>
        <h2 className="text-xl leading-snug font-bold text-ink">{`리소스 ${sync.changed.length}개를 바꾼 ${deployer(sync.application).sync}`}</h2>
        <p className="tnum text-sm text-ink-2">
          <TimeText iso={sync.deployedAt} /> 완료 · 새 ReplicaSet 을 만들지 않은 배포
        </p>
      </header>
      <section aria-label="바뀐 것">
        <h3 className={TITLE}>바뀐 것</h3>
        <ul aria-label="바뀐 리소스" className="flex flex-col divide-y divide-line rounded-lg border border-line">
          {sync.changed.map((c) => (
            <li key={c.uid} className="flex min-w-0 items-center gap-3 px-4 py-2.5">
              <KindBadge kind={c.kind} />
              <Link to={{ pathname: `/inspect/${encodeURIComponent(c.uid)}`, search: carrySearch(url) }} className="min-w-0 truncate text-sm font-semibold text-ink hover:text-accent hover:underline">
                {c.name}
              </Link>
              <span className="truncate text-xs text-ink-3">{namespaceLabel(c.namespace)}</span>
              <span className="ml-auto shrink-0 text-sm text-ink-2">{CHANGE_TEXT[c.change] ?? c.change}</span>
            </li>
          ))}
        </ul>
      </section>
      <section>
        <h3 className={TITLE}>커밋</h3>
        <div className={CARD}>
          <Commits deploy={sync} />
        </div>
      </section>
    </article>
  );
}

/** 배포를 가운데 둔 두 시간. 아직 한 시간이 안 지났으면 "지금까지" 로 둔다 (갱신을 따른다). */
function windowOf(start: number, now: number): { spanMs: number; at: string | null } {
  return { spanMs: 2 * HOUR, at: start + HOUR < now ? new Date(start + HOUR).toISOString() : null };
}

export default function RolloutPage() {
  const { id = "" } = useParams();
  const location = useLocation();
  const now = useNow();
  const at = timeOfId(id);
  const query = useQuery({ ...rolloutsQuery({ namespace: null, ...windowOf(at ?? now, now) }), enabled: at !== null });
  const items = query.data?.items ?? [];
  const entry = entriesOf(items, query.data?.syncs ?? []).find((e) => e.id === id);
  const list = { pathname: "/rollouts", search: location.search };
  return (
    <div className="flex h-full min-h-0 flex-col bg-surface">
      <nav aria-label="위치" className="flex h-11 shrink-0 items-center border-b border-line px-3 sm:px-5">
        <Link to={list} className="inline-flex h-8 items-center gap-1 rounded-md pr-2 text-sm font-semibold text-ink-2 hover:text-accent">
          <ChevronLeftIcon width={16} height={16} />
          배포 목록
        </Link>
      </nav>
      <div className="min-h-0 flex-1 overflow-y-auto">
        {entry?.rollout ? (
          <Detail key={id} rollout={entry.rollout} all={items} now={now} />
        ) : entry?.sync ? (
          <SyncDetail sync={entry.sync} />
        ) : query.isError ? (
          <ErrorState error={query.error} onRetry={() => void query.refetch()} />
        ) : at !== null && (query.isPending || query.isPlaceholderData) ? (
          <SkeletonRows rows={6} height={56} />
        ) : (
          <EmptyState
            title="이 배포를 찾지 못했습니다"
            hint="기록 보관 기간이 지났거나, 볼 권한이 없는 네임스페이스일 수 있습니다."
            action={
              <Link to={list} className={ACTION}>
                배포 목록 보기
              </Link>
            }
          />
        )}
      </div>
    </div>
  );
}
