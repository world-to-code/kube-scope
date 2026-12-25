import type { ReactNode } from "react";
import { Link, useLocation, useParams, useSearchParams } from "react-router";
import { useQuery } from "@tanstack/react-query";
import { incidentsQuery, rolloutsQuery, storyQuery } from "../../api/queries";
import type { GitCommit, Incident, Rollout, RolloutSync, StoryDeploy } from "../../api/types";
import { Course } from "../../components/Course";
import { ChevronRightIcon, GraphIcon, IncidentIcon, LogsIcon, NamespacesIcon, PullRequestIcon, ReplayIcon } from "../../components/icons";
import { KindBadge } from "../../components/KindBadge";
import { KindGlyph } from "../../components/KindGlyph";
import { EmptyState, ErrorState, SkeletonRows } from "../../components/States";
import { Tag, type TagTone } from "../../components/Tag";
import { TimeText } from "../../components/TimeText";
import { useNow } from "../../lib/clock";
import { durationText, headline } from "../../lib/incidents";
import { namespaceLabel, namespaceParam } from "../../lib/kinds";
import { carrySearch, useUrlState, withView } from "../../lib/params";
import { commitUrl, formatElapsed, replaySearch, rolloutWindow, shortRevision } from "../../lib/replay";
import { changeParts, deployer, entriesOf, resultOf, rolloutMoments, sinceStart, timeOfId, type Result } from "../../lib/rollouts";
import { formatClock, parseTime } from "../../lib/time";

const HOUR = 3_600_000;
const NO_INCIDENTS: Incident[] = [];
const ACTION = "inline-flex h-9 items-center gap-2 rounded-md border border-line-strong bg-surface px-3 text-sm font-bold text-ink hover:border-accent hover:text-accent";
const LINK = "font-semibold text-accent underline-offset-2 hover:underline";
const CARD = "rounded-lg border border-line px-4 py-3.5";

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

const TITLE = "mb-2 text-sm font-bold text-ink-2";
const PRIMARY = "inline-flex h-9 items-center gap-2 rounded-md bg-primary px-3 text-sm font-bold text-primary-ink hover:opacity-90";
const PANEL = "rounded-xl border border-line bg-surface px-5 py-4";
const PANEL_TITLE = "mb-3 text-base font-bold text-ink";

const OUTCOME_TAG: Record<Result["outcome"], { tone: TagTone; label: string }> = {
  trouble: { tone: "error", label: "배포 뒤 장애" },
  done: { tone: "ok", label: "완료" },
  replaced: { tone: "neutral", label: "다음 배포로 바뀜" },
  running: { tone: "accent", label: "진행 중" },
  unknown: { tone: "neutral", label: "완료 기록 없음" },
};

type TabKey = "changes" | "commits" | "course" | "incidents";

/** 표 한 칸: 작은 이름 위, 값 아래 */
function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex min-w-0 flex-col gap-0.5">
      <dt className="text-xs text-ink-3">{label}</dt>
      <dd className="min-w-0 text-sm break-words text-ink">{children}</dd>
    </div>
  );
}

function ChangeTable({ rollout }: { rollout: Rollout }) {
  const changes = rollout.changes ?? [];
  if (changes.length === 0) {
    return (
      <p className={`${PANEL} text-sm text-ink-2`}>
        {rollout.changes ? "이미지와 요청·한도는 그대로입니다. 환경 변수나 어노테이션처럼 값을 저장하지 않는 곳이 바뀌었거나, 재시작만 한 배포입니다." : "앞 버전의 기록이 없어 바뀐 이미지와 한도를 비교하지 못했습니다."}
      </p>
    );
  }
  return (
    <div className="overflow-x-auto rounded-xl border border-line bg-surface">
      <table aria-label="바뀐 이미지와 한도" className="phone-stack w-full min-w-[520px] text-sm">
        <thead className="bg-raised text-xs text-ink-3">
          <tr>
            <th className="px-4 py-2.5 text-left font-semibold">항목</th>
            <th className="px-4 py-2.5 text-left font-semibold">컨테이너</th>
            <th className="px-4 py-2.5 text-left font-semibold">이전</th>
            <th className="px-4 py-2.5 text-left font-semibold">이후</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-line">
          {changes.map((c, i) => {
            const p = changeParts(c);
            const same = p.from === p.to;
            return (
              <tr key={i} title={`${c.from || "없음"} → ${c.to || "없음"}`}>
                <td className="stack-main px-4 py-3 font-bold text-ink">
                  {p.label}
                  {p.name && p.name !== c.container ? <span className="ml-1.5 font-normal text-ink-2">{p.name}</span> : null}
                </td>
                <td className="px-4 py-3 font-mono text-xs text-ink-2">{c.container ?? ""}</td>
                <td data-label="이전" className="px-4 py-3 font-mono text-xs break-all text-ink-2">{p.from}</td>
                <td data-label="이후" className="px-4 py-3 font-mono text-xs break-all">
                  <b className="text-ink">{p.to}</b>
                  {same ? <span className="ml-1.5 font-sans text-ink-3">그대로</span> : null}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

/** 배포 출처: 어느 앱이 어느 저장소·경로·리비전으로 적용했나 */
function OriginCard({ rollout: r, previous }: { rollout: Rollout; previous: Rollout | undefined }) {
  const o = r.origin;
  const how = o ? (o.username ? `${o.username} 가 수동 동기화` : o.automated === null ? "" : o.automated ? "자동 동기화" : "수동 동기화") : "";
  return (
    <section aria-label="배포 출처" className={PANEL}>
      <h3 className={PANEL_TITLE}>배포 출처</h3>
      <dl className="flex flex-col gap-3">
        <Fact label="방식">{o ? `${deployer(o.application).label}${how ? ` · ${how}` : ""}` : "직접 적용 (Argo CD·Flux 기록 없음)"}</Fact>
        {o ? (
          <Fact label="앱">
            <Link to={`/inspect/${encodeURIComponent(o.application.uid)}`} className={LINK}>
              {o.application.name}
            </Link>
          </Fact>
        ) : null}
        {o?.repoURL ? <Fact label="저장소"><span className="font-mono text-xs">{o.repoURL.replace(/^https?:\/\//, "").replace(/\.git$/, "")}</span></Fact> : null}
        {o?.path ? <Fact label="경로"><span className="font-mono text-xs">{o.path}</span></Fact> : null}
        {o ? <Fact label="리비전"><span className="font-mono text-xs">{shortRevision(o.revision)}</span></Fact> : null}
        <Fact label="ReplicaSet">
          <span className="font-mono text-xs">
            {r.replicaSet.name} <span className="font-sans text-ink-3">(새)</span>
            {previous ? (
              <>
                {" · "}
                {previous.replicaSet.name} <span className="font-sans text-ink-3">(예전)</span>
              </>
            ) : null}
          </span>
        </Fact>
      </dl>
    </section>
  );
}

/** 커밋에서 동기화까지 시각 순서 */
function Flow({ deploy }: { deploy: StoryDeploy }) {
  const { commit, change } = deploy;
  const source = commit?.source;
  const steps: { at: string; text: string }[] = [];
  if (source) steps.push({ at: source.at, text: `커밋 ${shortRevision(source.sha)}` });
  for (const p of source?.pulls ?? commit?.pulls ?? []) if (p.mergedAt) steps.push({ at: p.mergedAt, text: `PR #${p.number} 병합` });
  const own = change ?? commit;
  if (own) steps.push({ at: own.at, text: `${source ? "배포 커밋" : "커밋"} ${shortRevision(own.sha)}` });
  steps.push({ at: deploy.deployedAt, text: deployer(deploy.application).sync });
  steps.sort((a, b) => (parseTime(a.at) ?? 0) - (parseTime(b.at) ?? 0));
  return (
    <section aria-label="흐름" className={PANEL}>
      <h3 className={PANEL_TITLE}>흐름</h3>
      <ol className="flex flex-col gap-4">
        {steps.map((s, i) => (
          <li key={i} className="grid grid-cols-[64px_12px_minmax(0,1fr)] items-center gap-3 text-sm">
            <TimeText iso={s.at} relative={false} className="text-right text-xs [&>span]:font-normal [&>span]:text-ink-3" />
            <span aria-hidden className="h-2.5 w-2.5 rounded-full border-2 border-ink-3 bg-surface" />
            <span className="font-bold text-ink">{s.text}</span>
          </li>
        ))}
      </ol>
    </section>
  );
}

/** 걸린 시간: 이 배포와 같은 워크로드의 지난 배포 평균 */
function Durations({ rollout: r, result, all }: { rollout: Rollout; result: Result; all: readonly Rollout[] }) {
  const took = (x: Rollout) => {
    const a = parseTime(x.startedAt);
    const b = parseTime(x.finishedAt);
    return a !== null && b !== null && b > a ? b - a : null;
  };
  const past = all
    .filter((x) => x.workload.uid === r.workload.uid && x.replicaSet.uid !== r.replicaSet.uid && (parseTime(x.startedAt) ?? 0) < (parseTime(r.startedAt) ?? 0))
    .map(took)
    .filter((d): d is number => d !== null)
    .slice(0, 5);
  const mine = took(r);
  const avg = past.length > 0 ? past.reduce((a, b) => a + b, 0) / past.length : null;
  return (
    <section aria-label="걸린 시간" className={PANEL}>
      <h3 className={PANEL_TITLE}>걸린 시간</h3>
      <dl className="grid grid-cols-2 gap-x-6 gap-y-3">
        <Fact label="이 배포">
          <b>{mine !== null ? formatElapsed(mine) : result.outcome === "running" ? "진행 중" : "모름"}</b>
        </Fact>
        <Fact label={past.length > 0 ? `평소 (지난 ${past.length}번)` : "평소"}>{avg !== null ? formatElapsed(avg) : "기록 없음"}</Fact>
        <Fact label="새 Pod">{`${r.pods}개`}</Fact>
      </dl>
    </section>
  );
}

function CommitCard({ commit, label }: { commit: GitCommit; label: string }) {
  return (
    <li className={`${PANEL} flex flex-col gap-2`}>
      <p className="flex items-center justify-between gap-3">
        <Tag tone="neutral">{label}</Tag>
        <TimeText iso={commit.at} relative={false} className="text-xs [&>span]:font-normal [&>span]:text-ink-3" />
      </p>
      <p className="flex min-w-0 flex-wrap items-baseline gap-x-2.5">
        <span className="text-base font-bold break-words text-ink">{commit.title}</span>
        <a href={commit.url} target="_blank" rel="noreferrer" aria-label={`커밋 ${shortRevision(commit.sha)}`} className="font-mono text-xs text-ink-3 hover:text-accent hover:underline">
          {shortRevision(commit.sha)}
        </a>
      </p>
      <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-ink-2">
        <span className="inline-flex items-center gap-1.5">
          <span aria-hidden className="grid h-5 w-5 place-items-center rounded-full bg-primary text-[10px] font-bold text-primary-ink">{(commit.author[0] ?? "?").toUpperCase()}</span>
          {commit.author}
        </span>
        <span className="font-mono">{commit.repo}</span>
        {commit.pulls.map((p) => (
          <a key={p.number} href={p.url} target="_blank" rel="noreferrer" title={p.title} className={`inline-flex items-center gap-1 ${LINK}`}>
            <PullRequestIcon width={13} height={13} />
            {`PR #${p.number}`}
          </a>
        ))}
        {(commit.issues ?? []).map((i) => (
          <a key={i.number} href={i.url} target="_blank" rel="noreferrer" title={i.title} className={LINK}>{`이슈 #${i.number}`}</a>
        ))}
      </p>
    </li>
  );
}

/** 이 배포의 커밋 카드. 원본 커밋을 앞세운다. 커밋을 못 읽었으면 번호만 */
function CommitCards({ deploy }: { deploy: StoryDeploy }) {
  const { commit, change } = deploy;
  const url = commitUrl(deploy.repoURL, deploy.revision);
  const sha = shortRevision(deploy.revision);
  const own = change ?? commit;
  return (
    <div data-testid="rollout-commit" className="flex flex-col gap-3">
      <ul aria-label="커밋" className="flex flex-col gap-3">
        {commit?.source ? <CommitCard commit={commit.source} label="원본 커밋 · 앱 저장소" /> : null}
        {own ? <CommitCard commit={own} label={commit?.source ? "배포 커밋 · 배포 저장소" : "커밋"} /> : null}
        {!own ? (
          <li className={`${PANEL} text-sm text-ink-2`}>
            커밋{" "}
            {url ? (
              <a href={url} target="_blank" rel="noreferrer" aria-label={`커밋 ${sha}`} className={`font-mono ${LINK}`}>
                {sha}
              </a>
            ) : (
              <span className="font-mono font-semibold text-ink">{sha}</span>
            )}
            <span className="mt-1 block text-xs text-ink-3">저장소 연결이 이 저장소를 읽을 수 있으면 제목과 PR 이 보입니다.</span>
          </li>
        ) : null}
      </ul>
    </div>
  );
}

function IncidentCards({ rollout: r, incidents, now }: { rollout: Rollout; incidents: readonly Incident[]; now: number }) {
  const [url] = useUrlState();
  return (
    <ul aria-label="이어진 장애" className="flex flex-col gap-3">
      {incidents.map((i) => {
        const ongoing = i.end === null;
        return (
          <li key={i.id} className={`${PANEL} flex flex-col gap-2.5`}>
            <div className="flex flex-wrap items-start justify-between gap-3">
              <p className="flex min-w-0 flex-wrap items-center gap-x-2.5 gap-y-1">
                <span aria-hidden className={`h-2.5 w-2.5 rounded-full ${i.severe ? "bg-st-error" : "bg-st-degraded"}`} />
                <span className={`text-lg font-bold ${i.severe ? "text-st-error" : "text-st-degraded"}`}>{headline(i)}</span>
                <Tag tone={ongoing ? (i.severe ? "error" : "warn") : "ok"}>{ongoing ? `진행 중 · ${durationText(i, now).replace(" 동안", "")}` : `끝남 · ${durationText(i, now)}`}</Tag>
              </p>
              <Link to={{ pathname: `/incidents/${encodeURIComponent(i.id)}`, search: carrySearch(url) }} aria-label={incidents.length > 1 ? `${headline(i)} 열기` : "장애 열기"} className={PRIMARY}>
                장애 열기
              </Link>
            </div>
            <p className="tnum flex flex-wrap gap-x-5 gap-y-1 text-sm text-ink-2">
              <span>
                배포 시작 <b className="text-ink">{sinceStart(i.start, r.startedAt) || "직후"}</b> 시작
              </span>
              <span>
                나빠진 리소스 <b className="text-ink">{i.memberCount}</b>
              </span>
              {i.restarts > 0 ? (
                <span>
                  재시작 <b className="text-ink">{i.restarts}</b>회
                </span>
              ) : null}
            </p>
          </li>
        );
      })}
    </ul>
  );
}

/** 같은 워크로드의 지난 배포 (최근 5개) */
function PastRollouts({ rollout: r, all, incidents, now }: { rollout: Rollout; all: readonly Rollout[]; incidents: readonly Incident[]; now: number }) {
  const [url] = useUrlState();
  const start = parseTime(r.startedAt) ?? now;
  const past = entriesOf(all.filter((x) => x.workload.uid === r.workload.uid && (parseTime(x.startedAt) ?? 0) < start), []).slice(0, 5);
  return (
    <section aria-label="같은 워크로드의 지난 배포" className={PANEL}>
      <h3 className={PANEL_TITLE}>같은 워크로드의 지난 배포</h3>
      {past.length === 0 ? (
        <p className="text-sm text-ink-3">조회한 구간 안에 지난 배포가 없습니다.</p>
      ) : (
        <ul className="flex flex-col gap-2.5">
          {past.map((e) => {
            const x = e.rollout as Rollout;
            const t = OUTCOME_TAG[resultOf(x, all, incidents, now).outcome];
            return (
              <li key={e.id} className="flex items-center gap-3 text-sm">
                <Link to={{ pathname: `/rollouts/${encodeURIComponent(e.id)}`, search: carrySearch(url) }} className="font-mono text-xs text-ink-2 hover:text-accent hover:underline">
                  {x.origin ? shortRevision(x.origin.revision) : x.replicaSet.name}
                </Link>
                <TimeText iso={x.startedAt} relative={false} dated className="[&>span]:font-normal" />
                <span className="ml-auto">
                  <Tag tone={t.tone}>{t.label}</Tag>
                </span>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

function Detail({ rollout: r, all, now }: { rollout: Rollout; all: readonly Rollout[]; now: number }) {
  const [url] = useUrlState();
  const [sp, setSp] = useSearchParams();
  const namespace = url.namespace;
  const win = rolloutWindow(r, now);
  const around = windowOf(parseTime(r.startedAt) ?? now, now);
  const incidents = useQuery(incidentsQuery({ namespace: namespaceParam(r.workload.namespace), ...around })).data?.items ?? NO_INCIDENTS;
  const story = useQuery(storyQuery({ uid: r.workload.uid, from: win.from, to: win.to }));
  const result = resultOf(r, all, incidents, now);
  const tag = OUTCOME_TAG[result.outcome];
  const pod = story.data?.members.find((m) => m.kind === "Pod" && m.owner === r.replicaSet.uid);
  const graph = { pathname: "/explore", search: carrySearch(url, { namespace: namespace ?? namespaceParam(r.workload.namespace), uid: r.workload.uid, tab: "graph", at: r.startedAt }) };
  const start = parseTime(r.startedAt) ?? now;
  const previous = all.filter((x) => x.workload.uid === r.workload.uid && (parseTime(x.startedAt) ?? 0) < start).sort((a, b) => (parseTime(b.startedAt) ?? 0) - (parseTime(a.startedAt) ?? 0))[0];
  const commits = r.origin ? (r.origin.commit?.source ? 1 : 0) + (r.origin.change ?? r.origin.commit ? 1 : 0) : 0;
  const how = r.origin ? (r.origin.username ? `${r.origin.username} 가 수동 동기화` : r.origin.automated === null ? "" : r.origin.automated ? "자동 동기화" : "수동 동기화") : "";

  const tabs: { key: TabKey; label: string; count: number | null; alert?: boolean }[] = [
    { key: "changes", label: "바뀐 것", count: r.changes?.length ?? null },
    { key: "commits", label: "커밋", count: r.origin ? commits : null },
    { key: "course", label: "경과", count: null },
    { key: "incidents", label: "이어진 장애", count: result.incidents.length, alert: result.incidents.length > 0 },
  ];
  const tab = tabs.find((t) => t.key === sp.get("view"))?.key ?? "changes";
  const go = (key: TabKey) =>
    setSp(
      (prev) => {
        const next = new URLSearchParams(prev);
        if (key === "changes") next.delete("view");
        else next.set("view", key);
        return next;
      },
      { replace: true },
    );
  const first = result.incidents[0];

  return (
    <article aria-label={r.workload.name} className="flex w-full flex-col gap-5 px-4 pt-1 pb-12 sm:px-6">
      <header className="flex flex-col gap-3 lg:flex-row lg:items-start lg:justify-between">
        <div className="flex min-w-0 flex-col gap-2">
          <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
            <h1 className="flex min-w-0 items-center gap-2.5 text-2xl leading-tight font-bold text-ink">
              <KindGlyph kind={r.workload.kind} size={24} className="text-ink-2" />
              <span className="min-w-0 break-words">
                <Link to={{ pathname: `/inspect/${encodeURIComponent(r.workload.uid)}`, search: carrySearch(url) }} title={`${r.workload.name} 자세히 보기`} className="hover:underline">
                  {r.workload.namespace ? `${r.workload.namespace}/` : ""}
                  {r.workload.name}
                </Link>{" "}
                배포
              </span>
            </h1>
            <TimeText iso={r.startedAt} relative={false} className="text-base [&>span]:font-normal [&>span]:text-ink-3" />
            <Tag tone={tag.tone} title={result.outcome === "trouble" && first ? `배포 뒤 장애: ${headline(first)}` : undefined}>
              {tag.label}
            </Tag>
          </div>
          <p className="tnum flex flex-wrap items-center gap-x-4 gap-y-1 text-sm text-ink-2">
            <span className="inline-flex items-center gap-1.5">
              <NamespacesIcon width={14} height={14} className="text-ink-3" />
              {namespaceLabel(r.workload.namespace)}
            </span>
            <span className="inline-flex items-baseline gap-1">
              <TimeText iso={r.startedAt} relative={false} className="[&>span]:font-normal" /> 시작
              {result.outcome === "done" || (result.outcome === "trouble" && result.text !== "끝나지 않음") ? ` · ${result.text} 만에 완료` : result.outcome === "trouble" ? " · 배포가 끝나지 않음" : result.outcome === "running" ? " · 진행 중" : ""}
            </span>
            <span>
              새 Pod <b className="text-ink">{r.pods}</b>개 · ReplicaSet <span className="font-mono text-xs">{r.replicaSet.name}</span>
            </span>
            {r.origin ? <span>{`${deployer(r.origin.application).label} ${r.origin.application.name}${how ? ` · ${how}` : ""}`}</span> : null}
          </p>
          {result.outcome === "unknown" ? <p className="text-sm text-ink-2">Deployment 가 다시 안정된 기록이 없습니다. 실패했다는 뜻은 아닙니다.</p> : null}
        </div>
        <div className="flex shrink-0 flex-wrap gap-2">
          <Link to={{ pathname: `/replay/${encodeURIComponent(r.workload.uid)}`, search: replaySearch({ namespace, from: win.from, to: win.to }) }} className={PRIMARY} title="Pod 가 바뀌는 과정을 순서대로 다시 봅니다">
            <ReplayIcon width={16} height={16} />
            재연으로 보기
          </Link>
          {pod ? (
            <Link to={{ pathname: `/inspect/${encodeURIComponent(pod.uid)}`, search: withView(carrySearch(url), "logs") }} className={ACTION} title={`${pod.name} 의 로그`}>
              <LogsIcon width={16} height={16} />새 Pod 로그
            </Link>
          ) : null}
          <Link to={graph} className={ACTION} title="배포가 시작된 순간의 관계 그래프를 봅니다">
            <GraphIcon width={16} height={16} />
            시작 순간의 그래프
          </Link>
        </div>
      </header>

      {first ? (
        <section aria-label="배포 뒤 장애" className="flex flex-wrap items-center gap-x-4 gap-y-1.5 rounded-xl border border-st-error/40 bg-st-error-soft/60 px-5 py-3 text-sm">
          <IncidentIcon width={18} height={18} className="shrink-0 text-st-error" />
          <b className="text-ink">{`${sinceStart(first.start, r.startedAt) || "직후"} 장애`}</b>
          <span className="min-w-0 text-ink-2">
            {`${first.root.namespace ? `${first.root.namespace}/` : ""}${first.root.name} ${headline(first)}`}
            {first.end === null ? ` · 진행 중 ${durationText(first, now).replace(" 동안", "")}` : ""}
            {result.incidents.length > 1 ? ` 외 ${result.incidents.length - 1}건` : ""}
          </span>
          <span className="ml-auto text-xs text-ink-3">시간 순서로 이은 것이라 원인이라는 뜻은 아닙니다</span>
          <Link to={{ pathname: `/incidents/${encodeURIComponent(first.id)}`, search: carrySearch(url) }} className={LINK}>
            장애 보기
          </Link>
        </section>
      ) : null}

      <div>
        <div role="tablist" aria-label="배포 상세" className="mb-4 flex gap-1 overflow-x-auto border-b border-line [scrollbar-width:none]">
          {tabs.map((t) => (
            <button key={t.key} type="button" role="tab" aria-selected={tab === t.key} onClick={() => go(t.key)} className={`-mb-px inline-flex h-11 shrink-0 items-center gap-2 border-b-2 px-3 text-sm font-semibold ${tab === t.key ? "border-ink font-bold text-ink" : "border-transparent text-ink-2 hover:text-ink"}`}>
              {t.label}
              {t.count === null || (t.count === 0 && !t.alert && t.key !== "changes") ? null : (
                <span className={`tnum rounded-full px-1.5 text-xs font-bold ${t.alert ? "bg-st-error-soft text-st-error" : "bg-raised text-ink-2"}`}>{t.count}</span>
              )}
            </button>
          ))}
        </div>
        <div role="tabpanel" aria-label={tabs.find((t) => t.key === tab)?.label}>
          {tab === "changes" ? (
            <div className="grid grid-cols-[minmax(0,1fr)] gap-4 lg:grid-cols-[minmax(0,1fr)_400px]">
              <section aria-label="바뀐 것" className="flex min-w-0 flex-col gap-2">
                <h3 className="text-base font-bold text-ink">{r.changes && r.changes.length > 0 ? `값 변경 ${r.changes.length}` : "값 변경"}</h3>
                <ChangeTable rollout={r} />
              </section>
              <OriginCard rollout={r} previous={previous} />
            </div>
          ) : tab === "commits" ? (
            <div className="grid grid-cols-[minmax(0,1fr)] gap-4 lg:grid-cols-[minmax(0,1fr)_400px]">
              {r.origin ? <CommitCards deploy={r.origin} /> : <p className={`${PANEL} text-sm text-ink-2`}>Argo CD·Flux 가 적용한 배포가 아니라 커밋을 알 수 없습니다.</p>}
              {r.origin ? <Flow deploy={r.origin} /> : null}
            </div>
          ) : tab === "course" ? (
            <div className="grid grid-cols-[minmax(0,1fr)] gap-4 lg:grid-cols-[minmax(0,1fr)_400px]">
              <section aria-label="경과" className={PANEL}>
                {story.isPending ? <SkeletonRows rows={3} height={44} /> : <Course moments={rolloutMoments(r, result, story.data)} ongoing={result.outcome === "running" ? "진행 중" : null} tone="accent" />}
                {story.isError ? <p className="text-sm text-ink-3">Pod 의 기록을 읽지 못해 시작과 끝만 보입니다.</p> : null}
              </section>
              <Durations rollout={r} result={result} all={all} />
            </div>
          ) : (
            <div className="grid grid-cols-[minmax(0,1fr)] gap-4 lg:grid-cols-[minmax(0,1fr)_400px]">
              {result.incidents.length > 0 ? <IncidentCards rollout={r} incidents={result.incidents} now={now} /> : <p className={`${PANEL} text-sm text-ink-2`}>이 배포 뒤 한 시간 안에 시작한 장애가 없습니다.</p>}
              <div className="flex flex-col gap-4">
                <section aria-label="이어 붙이는 기준" className={PANEL}>
                  <h3 className={PANEL_TITLE}>이어 붙이는 기준</h3>
                  <p className="text-sm leading-relaxed text-ink-2">같은 워크로드에서 배포 시작 뒤 1시간 안, 다음 배포 전에 시작한 장애를 잇습니다. 시간 순서로 이은 것이라 원인이라는 뜻은 아닙니다. 원인인지는 장애의 원인 판단을 함께 봅니다.</p>
                </section>
                <PastRollouts rollout={r} all={all} incidents={incidents} now={now} />
              </div>
            </div>
          )}
        </div>
      </div>
    </article>
  );
}

const CHANGE_TEXT = { Created: "생성", Updated: "변경" } as const;

/** 새 ReplicaSet 없이 끝난 Argo CD 동기화나 Flux 적용 하나 */
function SyncDetail({ sync }: { sync: RolloutSync }) {
  const [url] = useUrlState();
  return (
    <article aria-label={sync.application.name} className="flex w-full flex-col gap-6 px-4 pt-5 pb-12 sm:px-6">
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
  const back = new URLSearchParams(location.search);
  back.delete("view");
  const list = { pathname: "/rollouts", search: back.toString() };
  return (
    <div className="flex h-full min-h-0 flex-col bg-surface">
      <nav aria-label="위치" className="flex h-11 shrink-0 items-center gap-1.5 px-4 text-sm sm:px-6">
        <Link to={list} aria-label="배포 목록" className="font-semibold text-link hover:underline">
          배포 기록
        </Link>
        {entry ? (
          <>
            <ChevronRightIcon width={14} height={14} className="text-ink-3" />
            <span className="min-w-0 truncate text-ink-2">
              {entry.rollout
                ? `${entry.rollout.workload.namespace ? `${entry.rollout.workload.namespace}/` : ""}${entry.rollout.workload.name}`
                : (entry.sync?.application.name ?? "")}
              {` · ${formatClock(parseTime(entry.at) ?? now, now)}`}
            </span>
          </>
        ) : null}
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
