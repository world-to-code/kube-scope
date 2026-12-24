import { Fragment, useMemo, useRef, useState, type ReactNode } from "react";
import { Link, useLocation, useParams, useSearchParams } from "react-router";
import { useQuery } from "@tanstack/react-query";
import {
  channelsQuery,
  fixesQuery,
  fixQuery,
  fixReviewQuery,
  fixTalkQuery,
} from "../../api/queries";
import type { ChannelMessage, Fix } from "../../api/types";
import { ChevronRightIcon, PullRequestIcon, SearchIcon } from "../../components/icons";
import { KindGlyph } from "../../components/KindGlyph";
import { Tag } from "../../components/Tag";
import { KindBadge } from "../../components/KindBadge";
import { EmptyState, ErrorState, SkeletonRows } from "../../components/States";
import { useNow } from "../../lib/clock";
import {
  CLUSTER_NAMESPACE_PARAM,
  isKind,
  namespaceLabel,
} from "../../lib/kinds";
import { useUrlState } from "../../lib/params";
import { channelLink, findLink, incidentsLink } from "../../lib/recordLinks";
import { useSearchText } from "../../lib/useSearchText";
import { formatFull, formatRelative, parseTime } from "../../lib/time";
import { FixButtons, FixTurn } from "./FixActions";
import { FixChain, FixRetroBox } from "./FixRetro";
import {
  filesBadge,
  splitLabel,
  HUMAN_TURN,
  progressOf,
  STAGES,
  type Progress,
} from "./fixFlow";
import { FixSteps, FixSummary } from "./FixStory";
import { GitHubViewer } from "./GitHubViewer";
import { StateBadge } from "./StateBadge";
import { Conversation, Files } from "./FixReview";
import { DiffLines } from "./DiffLines";
import { Discussion, DraftTalk, Members } from "./FixTalk";
import { threadsOf, useSeeTalk } from "./talk";

const KIND_TEXT: Record<string, string> = { config: "설정", code: "코드" };

/** 대상 종류: 아는 종류면 배지, 모르는 종류(CRD 등)는 글자로 */
function TargetKind({ kind }: { kind: string }) {
  return isKind(kind) ? (
    <KindBadge kind={kind} />
  ) : (
    <span className="shrink-0 rounded bg-raised px-1.5 text-xs font-semibold text-ink-2">
      {kind}
    </span>
  );
}

function by(f: Fix): string {
  if (!f.createdBy) return "만든 사람 기록 없음";
  return f.createdVia === "kubescope"
    ? `${f.createdBy} (KubeScope 에서)`
    : f.createdBy;
}

/** 경로는 "/" 뒤에서 줄을 바꾼다 (단어 중간에서 끊지 않는다) */
function slashBreaks(path: string) {
  return path.split("/").map((part, i, all) => (
    <Fragment key={i}>
      {part}
      {i < all.length - 1 ? (
        <>
          /<wbr />
        </>
      ) : null}
    </Fragment>
  ));
}

function prURL(f: Fix): string | null {
  return f.repo && f.pr ? `https://github.com/${f.repo}/pull/${f.pr}` : null;
}

// 넓으면 표, 좁으면 한 건을 여러 줄로 쌓는다 (옆으로 밀지 않게).
const COLS = "lg:grid-cols-[minmax(0,1.6fr)_200px_minmax(0,1fr)_160px_84px_56px] lg:gap-4";

/** 단계 막대: 지나온 단계는 채우고, 멈춘 단계는 붉게. 모르는 상태면 그리지 않는다. */
export function StageBar({
  progress,
  compact = false,
}: {
  progress: Progress;
  compact?: boolean;
}) {
  if (!progress) return null;
  const { at, stopped, done } = progress;
  const name = STAGES[at]?.label ?? "";
  return (
    <span
      role="img"
      aria-label={
        stopped
          ? `${name} 단계에서 멈춤`
          : done
            ? "모든 단계를 마침"
            : `${STAGES.length}단계 중 ${at + 1}단계 ${name}`
      }
      className={`flex items-center ${compact ? "w-[120px] gap-1" : "w-full gap-0.5"}`}
    >
      {STAGES.map((st, i) => {
        const cls =
          i < at || done
            ? "bg-st-healthy"
            : i === at
              ? stopped
                ? "bg-st-error"
                : "bg-accent"
              : "bg-line";
        return (
          <span key={st.key} className={`${compact ? "h-[3px]" : "h-1"} flex-1 rounded-full ${cls}`} />
        );
      })}
    </span>
  );
}

/** 만든 사람: 사람은 머리글자, 기록이 없으면 회색 점 */
function Avatar({ fix }: { fix: Fix }) {
  const name = fix.createdBy?.trim() ?? "";
  return (
    <span aria-hidden className={`inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-[11px] font-bold ${name ? "bg-primary text-primary-ink" : "bg-raised text-ink-3"}`}>
      {name ? Array.from(name)[0]?.toUpperCase() : "·"}
    </span>
  );
}

function Stat({ label, value, tone = "text-ink", sub }: { label: string; value: number; tone?: string; sub: string }) {
  return (
    <div className="flex min-w-0 flex-col gap-1 rounded-lg border border-line bg-surface px-5 py-4">
      <span className="text-xs font-semibold text-ink-2">{label}</span>
      <span className={`tnum text-2xl font-bold ${value > 0 ? tone : "text-ink"}`}>{value}</span>
      <span className="line-clamp-2 text-xs text-ink-3" title={sub}>{sub}</span>
    </div>
  );
}

/** "준비됨 1 · PR 올림 1" 처럼 상태별로 센다 */
function byState(fs: readonly Fix[]): string {
  const n = new Map<string, number>();
  for (const f of fs) {
    const k = splitLabel(f.label || f.state)[0];
    n.set(k, (n.get(k) ?? 0) + 1);
  }
  return [...n].map(([k, v]) => `${k} ${v}`).join(" · ") || "없음";
}

function Row({ fix, now }: { fix: Fix; now: number }) {
  const { search } = useLocation(); // 상세에서 돌아올 때 보던 목록 그대로
  const at = parseTime(fix.updatedAt) ?? now;
  const t = fix.targets[0];
  const turn = HUMAN_TURN.has(fix.state) && !fix.acting;
  return (
    <li className="border-b border-line last:border-b-0">
      <div
        className={`group relative flex flex-wrap items-center gap-x-3 gap-y-2 px-5 py-3 hover:bg-raised lg:grid lg:min-h-[64px] lg:py-2.5 ${COLS}`}
      >
        <span className="flex min-w-0 flex-col gap-1 max-lg:w-full">
          <span className="flex min-w-0 items-center gap-2">
            <Link
              to={{ pathname: `/fixes/${encodeURIComponent(fix.id)}`, search }}
              className="truncate text-sm font-bold text-ink after:absolute after:inset-0 focus-visible:outline-offset-2"
              title={fix.title}
            >
              {fix.title || `수정안 ${fix.id.slice(0, 8)}`}
            </Link>
            {turn ? <Tag tone="warn">내 차례</Tag> : null}
            {fix.acting ? <Tag tone="accent">처리 중</Tag> : null}
            {fix.news ? <span className="tnum shrink-0 rounded-full bg-accent-soft px-2 py-0.5 text-xs font-bold text-accent">{`새 글 ${fix.news}`}</span> : null}
            {fix.invited ? <span className="shrink-0 text-xs font-semibold text-accent">초대받음</span> : null}
          </span>
          <span className="truncate text-xs text-ink-3">
            {KIND_TEXT[fix.kind] ?? fix.kind} 수정안
            {fix.incident ? ` · 챗봇 사건 #${fix.incident}` : ""}
            {fix.channelName ? ` · ${fix.channelName}` : ""}
          </span>
        </span>
        <span className="flex min-w-0 flex-col items-start gap-1.5">
          <StateBadge fix={fix} fit />
          <StageBar progress={progressOf(fix)} compact />
        </span>
        <span className="flex min-w-0 items-center gap-2 text-sm text-ink-2">
          {t ? (
            <>
              {isKind(t.kind) ? <KindGlyph kind={t.kind} size={15} className="shrink-0 text-ink-3" /> : <TargetKind kind={t.kind} />}
              <span className="truncate text-ink" title={`${t.kind} ${t.namespace}/${t.name}`}>
                {t.namespace ? `${namespaceLabel(t.namespace)}/` : ""}
                {t.name}
                {fix.targets.length > 1 ? ` 외 ${fix.targets.length - 1}` : ""}
              </span>
            </>
          ) : (
            <span className="text-ink-3">대상 기록 없음</span>
          )}
        </span>
        <span className="flex min-w-0 items-center gap-2 text-sm text-ink-2">
          <Avatar fix={fix} />
          <span className="flex min-w-0 flex-col">
            <span className="truncate" title={by(fix)}>{fix.createdBy || "만든 사람 기록 없음"}</span>
            {fix.createdBy && fix.createdVia === "kubescope" ? <span className="text-xs text-ink-3">KubeScope 에서</span> : null}
          </span>
        </span>
        <span className="tnum text-sm text-ink-2" title={formatFull(at)}>
          {formatRelative(at, now)}
        </span>
        <span
          className={`tnum text-right text-sm font-bold ${fix.pr ? "text-link" : "text-ink-3 max-lg:hidden"}`}
        >
          {fix.pr ? `#${fix.pr}` : "—"}
        </span>
      </div>
    </li>
  );
}

// 목록 보기: 사람 차례(정할 것) · 진행 중 · 끝남 · 전체
const VIEWS = [
  {
    key: "turn",
    label: "내 차례",
    pick: (f: Fix) => HUMAN_TURN.has(f.state) && !f.terminal,
  },
  { key: "open", label: "진행 중", pick: (f: Fix) => !f.terminal },
  { key: "done", label: "끝남", pick: (f: Fix) => f.terminal },
  { key: "all", label: "전체", pick: () => true },
] as const;
type View = (typeof VIEWS)[number]["key"];

function viewOf(sp: URLSearchParams): View {
  const v = sp.get("view");
  if (VIEWS.some((x) => x.key === v)) return v as View;
  return sp.get("all") === "1" ? "all" : "open";
}

function matches(f: Fix, q: string): boolean {
  if (!q) return true;
  const hay = [
    f.title,
    f.id,
    f.repo,
    f.path,
    f.label,
    f.channelName,
    ...f.targets.map((t) => `${t.kind} ${t.namespace}/${t.name}`),
  ]
    .join(" ")
    .toLowerCase();
  return q
    .toLowerCase()
    .split(/\s+/)
    .every((w) => hay.includes(w));
}

function FixList() {
  const [url] = useUrlState();
  const [sp, setSp] = useSearchParams();
  const [text, setText] = useSearchText();
  const now = useNow();
  const view = viewOf(sp);
  const namespace =
    url.namespace && url.namespace !== CLUSTER_NAMESPACE_PARAM
      ? url.namespace
      : "";
  const query = useQuery(fixesQuery(false, namespace));
  const all = useMemo(() => query.data?.items ?? [], [query.data]);
  const counts = useMemo(
    () =>
      Object.fromEntries(
        VIEWS.map((v) => [v.key, all.filter(v.pick).length]),
      ) as Record<View, number>,
    [all],
  );
  const pick = (VIEWS.find((v) => v.key === view) ?? VIEWS[1]).pick;
  const turnList = all.filter(VIEWS[0].pick);
  const moving = all.filter((f) => !f.terminal && !(HUMAN_TURN.has(f.state) && !f.acting) && f.state !== "failed" && f.state !== "stopped");
  const stuck = all.filter((f) => f.state === "failed" || f.state === "stopped");
  const monthStart = new Date(now).setDate(1);
  const month = (state: string) => all.filter((f) => f.state === state && (parseTime(f.updatedAt) ?? 0) >= new Date(monthStart).setHours(0, 0, 0, 0));
  const items = all.filter((f) => pick(f) && matches(f, text.trim()));
  const setView = (v: View) =>
    setSp(
      (prev) => {
        const next = new URLSearchParams(prev);
        next.delete("all");
        if (v === "open") next.delete("view");
        else next.set("view", v);
        return next;
      },
      { replace: true },
    );

  return (
    <div className="h-full min-h-0 overflow-y-auto bg-canvas">
      <div className="flex flex-col gap-4 px-5 py-5 lg:px-6">
        {query.data && all.length > 0 ? (
          <div className="grid grid-cols-2 gap-3 xl:grid-cols-4">
            <Stat label="내 차례" value={turnList.length} tone="text-st-degraded" sub={byState(turnList)} />
            <Stat label="진행 중" value={moving.length} tone="text-accent" sub={byState(moving)} />
            <Stat label="이번 달 나아짐" value={month("verified").length} tone="text-st-healthy" sub={`되돌림 ${month("reverted").length} · 나아지지 않음 ${month("not_improved").length}`} />
            <Stat
              label="실패·멈춤"
              value={stuck.length}
              tone="text-st-error"
              sub={stuck[0] ? `${stuck[0].targets[0] ? `${namespaceLabel(stuck[0].targets[0].namespace)}/${stuck[0].targets[0].name}` : stuck[0].title} · ${formatRelative(parseTime(stuck[0].updatedAt) ?? now, now)}` : "없음"}
            />
          </div>
        ) : null}
        <div className="flex flex-wrap items-center gap-2">
          <div role="group" aria-label="보기" className="flex flex-wrap gap-1.5">
            {VIEWS.map((o) => (
              <button
                key={o.key}
                type="button"
                aria-pressed={view === o.key}
                onClick={() => setView(o.key)}
                className={`inline-flex h-8 shrink-0 items-center gap-1.5 rounded-full border px-3 text-sm font-semibold ${view === o.key ? "border-ink bg-ink text-surface" : "border-line text-ink-2 hover:border-line-strong hover:bg-raised"}`}
              >
                {o.label}{" "}
                {query.data ? <span className="tnum text-xs opacity-80">{counts[o.key]}</span> : null}
              </button>
            ))}
          </div>
          <div className="relative ml-auto w-full sm:w-72">
            <SearchIcon width={15} height={15} className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2 text-ink-3" />
            <input
              type="search"
              aria-label="수정안 찾기"
              placeholder="제목, 대상, 저장소로 찾기"
              maxLength={80}
              value={text}
              onChange={(e) => setText(e.target.value)}
              className="h-9 w-full rounded-md border border-line-strong bg-surface pr-2 pl-8 text-sm text-ink placeholder:text-ink-3"
            />
          </div>
        </div>
      {query.isPending ? (
        <SkeletonRows rows={6} height={60} />
      ) : query.isError && !query.data ? (
        <ErrorState error={query.error} onRetry={() => void query.refetch()} />
      ) : items.length === 0 ? (
        text.trim() ? (
          <EmptyState
            title="찾는 수정안이 없습니다"
            hint="다른 낱말로 찾거나 보기를 ‘전체’ 로 넓혀 보세요."
          />
        ) : (
          <EmptyState
            title={
              view === "turn"
                ? "정할 수정안이 없습니다"
                : view === "open"
                  ? "진행 중인 수정안이 없습니다"
                  : view === "done"
                    ? "끝난 수정안이 없습니다"
                    : "보이는 수정안이 없습니다"
            }
            hint={
              <>
                채널의 조사 결과 카드에서 <strong>수정안 만들기</strong>를
                누르면 챗봇이 고칠 곳을 찾아 여기에 올립니다. 수정안은 그 Slack
                스레드의 글이 들어간 채널을 볼 수 있어야 보이고, 30일 동안
                바뀌지 않으면 지웁니다.
              </>
            }
            action={
              view !== "all" && counts.all > 0 ? (
                <button
                  type="button"
                  onClick={() => setView("all")}
                  className="inline-flex h-9 items-center rounded-md border border-line-strong bg-surface px-3 text-sm font-bold hover:bg-raised"
                >
                  전체 보기
                </button>
              ) : undefined
            }
          />
        )
      ) : (
        <div className="overflow-hidden rounded-lg border border-line bg-surface">
          <div className="overflow-x-auto">
          <div className="lg:min-w-[980px]">
            <div
              className={`hidden items-center px-5 lg:grid ${COLS} h-10 border-b border-line bg-raised text-xs font-semibold text-ink-2`}
            >
              <span>수정안</span>
              <span>상태</span>
              <span>대상</span>
              <span>만든 사람</span>
              <span>바뀐 때</span>
              <span className="text-right">PR</span>
            </div>
            <ul aria-label="수정안 목록">
              {items.map((f) => (
                <Row key={f.id} fix={f} now={now} />
              ))}
            </ul>
          </div>
          </div>
          {view !== "done" && view !== "all" ? (
            <p className="flex flex-wrap items-center gap-x-2 border-t border-line px-5 py-3 text-xs text-ink-3">
              끝난 수정안은 30일 뒤 사라집니다.
              {counts.done > 0 ? (
                <button type="button" onClick={() => setView("done")} className="font-bold text-link hover:underline">
                  끝난 것 보기
                </button>
              ) : null}
            </p>
          ) : null}
        </div>
      )}
      </div>
    </div>
  );
}

type Tab = "summary" | "files" | "checks" | "log";

/** 단계 표시: 이름과 막대. 지금 단계는 굵게, 멈춘 단계는 붉게. */
function Stages({ progress }: { progress: Progress }) {
  if (!progress) return null;
  const { at, stopped, done } = progress;
  return (
    <ol aria-label="진행 단계" className="grid grid-cols-6 gap-1.5">
      {STAGES.map((st, i) => {
        const passed = i < at || done;
        const here = i === at && !done;
        const bar = passed
          ? "bg-st-healthy"
          : here
            ? stopped
              ? "bg-st-error"
              : "bg-accent"
            : "bg-line";
        const text = here
          ? stopped
            ? "font-bold text-st-error"
            : "font-bold text-ink"
          : passed
            ? "text-ink-2"
            : "text-ink-3";
        return (
          <li
            key={st.key}
            aria-current={here ? "step" : undefined}
            className="flex min-w-0 flex-col gap-1"
          >
            <span className={`h-1.5 rounded-full ${bar}`} />
            <span className={`truncate text-xs ${text}`}>
              {st.label}
              {here && stopped ? " · 멈춤" : ""}
            </span>
          </li>
        );
      })}
    </ol>
  );
}

/** 조사: 보고서 카드(첫 글)와 그 아래 상세 조사. 챗봇이 Slack 스레드에 단 글 그대로 (긴 글은 접어 둔다). */
function Investigation({
  items,
  channel,
  channelName,
  now,
}: {
  items: ChannelMessage[];
  channel?: string;
  channelName?: string;
  now: number;
}) {
  const [card, ...replies] = items;
  if (!card)
    return (
      <p className="text-sm text-ink-3">
        이 수정안의 조사 글을 볼 수 없습니다. 조사 보고서가 KubeScope 채널에
        오지 않았거나, 진행 글만 있는 채널입니다.
      </p>
    );
  return (
    <div className="flex flex-col gap-3">
      <InvestigationPost m={card} now={now} head />
      {replies.length ? (
        <ol
          aria-label="상세 조사"
          className="flex flex-col gap-3 border-l-2 border-line pl-4"
        >
          {replies.map((m) => (
            <li key={m.id}>
              <InvestigationPost m={m} now={now} />
            </li>
          ))}
        </ol>
      ) : null}
      {channel ? (
        <Link
          to={channelLink(channel, card.id)}
          className="inline-flex items-center gap-1 self-start text-sm font-bold text-accent hover:underline"
        >
          {channelName || "채널"} 에서 스레드 전체 보기
          <ChevronRightIcon width={13} height={13} />
        </Link>
      ) : null}
    </div>
  );
}

function InvestigationPost({
  m,
  now,
  head = false,
}: {
  m: ChannelMessage;
  now: number;
  head?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const at = parseTime(m.createdAt) ?? now;
  const text = m.body || (head ? "" : m.title);
  const long = text.split("\n").length > 12 || text.length > 900;
  return (
    <article className="flex flex-col gap-1 rounded-lg border border-line bg-surface px-3.5 py-2.5 text-sm">
      <p className="text-xs text-ink-3">
        <span className="font-bold text-ink-2">
          {head ? "조사 보고서" : "상세 조사"}
        </span>
        <span className="tnum ml-2" title={formatFull(at)}>
          {formatRelative(at, now)}
        </span>
      </p>
      {head && m.title ? (
        <h3 className="font-bold break-words text-ink">{m.title}</h3>
      ) : null}
      {text && text !== m.title ? (
        <p
          className={`whitespace-pre-wrap break-words text-ink ${long && !open ? "line-clamp-12" : ""}`}
        >
          {text}
        </p>
      ) : null}
      {long ? (
        <button
          type="button"
          onClick={() => setOpen(!open)}
          className="self-start text-xs font-bold text-accent hover:underline"
        >
          {open ? "접기" : "전체 보기"}
        </button>
      ) : null}
    </article>
  );
}

const REVIEW_REASON: Record<string, string> = {
  not_linked:
    "GitHub App 을 연결하지 않아 PR 의 바뀐 줄과 리뷰를 읽지 못했습니다. 아래는 챗봇이 만든 초안입니다.",
  unreadable:
    "연결한 GitHub App 이 이 저장소를 읽지 못해 PR 의 바뀐 줄과 리뷰를 가져오지 못했습니다. 아래는 챗봇이 만든 초안입니다.",
};

/** 옆 칸의 한 묶음 */
const SIDE_CARD = "rounded-xl border border-line bg-surface px-5 py-4";

function Side({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section aria-label={title} className={`flex flex-col gap-3 ${SIDE_CARD}`}>
      <h3 className="text-base font-bold text-ink">{title}</h3>
      {children}
    </section>
  );
}

function SideFact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex min-w-0 flex-col gap-0.5">
      <dt className="text-xs text-ink-3">{label}</dt>
      <dd className="min-w-0 text-sm text-ink [overflow-wrap:anywhere]">{children}</dd>
    </div>
  );
}

function FixDetail({ id }: { id: string }) {
  const now = useNow();
  const query = useQuery(fixQuery(id));
  const channels = useQuery(channelsQuery());
  const [params, setParams] = useSearchParams();
  const tabsRef = useRef<HTMLDivElement>(null);
  const [focus, setFocus] = useState<string>();
  const listParams = new URLSearchParams(params);
  listParams.delete("tab");
  const listSearch = listParams.size ? `?${listParams}` : "";
  const f = query.data;
  const first: Tab = "summary";
  const asked = params.get("tab");
  const tab: Tab = asked === "log" || asked === "checks" || asked === "files" ? asked : first;
  const reviewQuery = useQuery({
    ...fixReviewQuery(id),
    enabled: Boolean(f?.pr && f.repo),
  });
  // 옛 서버에는 없다: 읽지 못하면 초안만 보인다
  const talk = useQuery({ ...fixTalkQuery(id), enabled: Boolean(f) }).data;
  useSeeTalk(f, talk, tab === "files");
  const back = (
    <nav aria-label="위치" className="flex items-center gap-1.5 text-sm">
      <Link to={{ pathname: "/fixes", search: listSearch }} aria-label="수정안 목록" className="font-semibold text-link hover:underline">
        수정안
      </Link>
      {f ? (
        <>
          <ChevronRightIcon width={14} height={14} className="text-ink-3" />
          <span className="font-mono text-ink-2">{f.pr ? `#${f.pr}` : f.id.slice(0, 8)}</span>
        </>
      ) : null}
    </nav>
  );
  if (query.isPending) return <SkeletonRows rows={6} height={48} />;
  if (query.isError || !f)
    return (
      <div className="flex flex-col gap-3 p-5">
        {back}
        <ErrorState
          title="수정안을 볼 수 없습니다"
          error={query.error}
          onRetry={() => void query.refetch()}
        />
      </div>
    );
  const channel = channels.data?.items.find((c) => c.id === f.channel);
  const created = parseTime(f.createdAt) ?? now;
  const updated = parseTime(f.updatedAt) ?? now;
  const pr = prURL(f);
  const review = reviewQuery.data?.review ?? null;
  const reviewNote = f.pr
    ? reviewQuery.isPending
      ? "GitHub 에서 PR 을 읽는 중입니다…"
      : reviewQuery.isError
        ? "GitHub 에서 PR 을 읽지 못했습니다. 아래는 챗봇이 만든 초안입니다."
        : reviewQuery.data?.reason
          ? REVIEW_REASON[reviewQuery.data.reason]
          : undefined
    : undefined;
  const go = (t: Tab) =>
    setParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        if (t === first) next.delete("tab");
        else next.set("tab", t);
        return next;
      },
      { replace: true },
    );
  const tabs: { key: Tab; label: string; extra?: string }[] = [
    { key: "summary", label: "요약" },
    { key: "files", label: "바뀐 파일", extra: filesBadge(f, review) },
    { key: "checks", label: "조사와 검사", extra: f.investigation?.length ? String(f.investigation.length) : undefined },
    { key: "log", label: "기록 · 댓글", extra: talk?.comments.length ? String(talk.comments.length) : undefined },
  ];
  const threads = threadsOf(talk);
  const draft = talk && (f.diff || threads.length || talk.open) ? (
    <DraftTalk fix={f} talk={talk} now={now} />
  ) : f.diff ? (
    <DiffLines diff={f.diff} path={f.path} />
  ) : null;
  const openChecks = () => {
    go("checks");
    tabsRef.current?.scrollIntoView?.({ behavior: "smooth", block: "start" });
  };
  return (
    <div className="flex h-full min-h-0 flex-col overflow-auto bg-surface">
      <div className="mx-auto flex w-full max-w-[1240px] flex-col gap-5 px-4 pt-4 pb-12 sm:px-6">
        <header className="flex flex-col gap-3">
          {back}
          <div className="flex flex-col gap-3 lg:flex-row lg:items-start lg:justify-between">
            <div className="flex min-w-0 flex-col gap-2">
              <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
                <h2 className="flex min-w-0 items-center gap-2.5 text-2xl leading-tight font-bold text-ink">
                  <PullRequestIcon aria-hidden width={24} height={24} className="shrink-0 text-ink-2" />
                  <span className="min-w-0 break-words">{f.title || `수정안 ${f.id.slice(0, 8)}`}</span>
                </h2>
                <StateBadge fix={f} />
              </div>
              <p className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm text-ink-2">
                <span>
                  {KIND_TEXT[f.kind] ?? f.kind} 수정안
                  {f.incident ? ` · 챗봇 사건 #${f.incident}` : ""}
                </span>
                <span>
                  {by(f)} ·{" "}
                  <span title={formatFull(created)}>{formatRelative(created, now)} 만듦</span>
                </span>
                <span title={formatFull(updated)}>{formatRelative(updated, now)} 바뀜</span>
                {pr ? (
                  <a href={pr} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 font-semibold text-accent hover:underline">
                    <PullRequestIcon width={13} height={13} />
                    PR #{f.pr}
                  </a>
                ) : null}
              </p>
            </div>
            <FixButtons fix={f} channel={channel} now={now} />
          </div>
        </header>
        {(f.state === "verifying" || f.state === "verified") && !f.actions?.length ? (
          <div className="rounded-xl border border-line bg-surface px-5 py-4">
            <Stages progress={progressOf(f)} />
          </div>
        ) : (
          <div className="flex flex-col gap-4 rounded-xl border border-line bg-surface px-5 py-4 lg:flex-row lg:items-center lg:gap-6">
            <div className="min-w-0 flex-1">
              <Stages progress={progressOf(f)} />
            </div>
            <div className="min-w-0 border-line lg:w-[360px] lg:border-l lg:pl-6">
              <FixTurn fix={f} channel={channel} now={now} />
            </div>
          </div>
        )}
        <div className="flex flex-col gap-5 lg:flex-row lg:items-start">
          <div className="flex min-w-0 flex-1 flex-col gap-4">
            <div ref={tabsRef} role="tablist" aria-label="수정안 보기" className="flex shrink-0 gap-1 overflow-x-auto border-b border-line [scrollbar-width:none]">
              {tabs.map((t) => (
                <button
                  key={t.key}
                  type="button"
                  role="tab"
                  aria-selected={tab === t.key}
                  onClick={() => go(t.key)}
                  className={`-mb-px inline-flex h-11 shrink-0 items-center gap-1.5 border-b-2 px-3 text-sm font-semibold ${tab === t.key ? "border-ink font-bold text-ink" : "border-transparent text-ink-2 hover:text-ink"}`}
                >
                  {t.label}{" "}
                  {t.extra ? <span className="tnum rounded-full bg-raised px-1.5 text-xs font-semibold text-ink-2">{t.extra}</span> : null}
                </button>
              ))}
            </div>
            <div role="tabpanel" aria-label={tabs.find((t) => t.key === tab)?.label}>
              {tab === "summary" ? (
                <div className="flex flex-col gap-4">
                  <FixRetroBox fix={f} />
                  <FixSummary fix={f} onOpenChecks={openChecks} />
                  {f.diff ? (
                    <section aria-label="바뀐 줄" className="flex flex-col gap-3 rounded-xl border border-line bg-surface px-5 py-4">
                      <div className="flex items-center justify-between gap-3">
                        <h3 className="text-base font-bold text-ink">바뀐 줄</h3>
                        <button type="button" onClick={() => go("files")} className="text-sm font-semibold text-link hover:underline">
                          바뀐 파일 탭
                        </button>
                      </div>
                      <DiffLines diff={f.diff} path={f.path} />
                    </section>
                  ) : null}
                </div>
              ) : tab === "checks" ? (
                <FixSteps fix={f} now={now} investigation={<Investigation items={f.investigation ?? []} channel={f.channel} channelName={f.channelName} now={now} />} />
              ) : tab === "files" ? (
                <Files fix={f} review={review} reviewNote={reviewNote} draft={draft} now={now} focus={focus} />
              ) : (
                <div className="flex flex-col gap-6">
                  <Conversation
                    fix={f}
                    review={review}
                    reviewNote={reviewNote}
                    now={now}
                    onOpenThread={(t) => {
                      setFocus(t);
                      go("files");
                    }}
                  />
                  {review && talk && threads.length ? <Discussion fix={f} talk={talk} threads={threads} now={now} all /> : null}
                </div>
              )}
            </div>
          </div>
          <aside aria-label="수정안 정보" className="flex w-full shrink-0 flex-col gap-4 lg:sticky lg:top-0 lg:w-[320px]">
            {f.repo ? (
              <div className={SIDE_CARD}>
                <GitHubViewer repo={f.repo} />
              </div>
            ) : null}
            {talk && (talk.open || talk.members.length) ? (
              <Side title="함께 보는 사람">
                <Members fix={f} talk={talk} />
              </Side>
            ) : null}
            <Side title="대상">
              {f.targets.length ? (
                <ul className="flex flex-col gap-2">
                  {f.targets.map((t) => (
                    <li key={`${t.kind}/${t.namespace}/${t.name}`} className="flex min-w-0 flex-col gap-1 text-sm text-ink">
                      <span className="flex min-w-0 items-center gap-2">
                        <TargetKind kind={t.kind} />
                        <Link to={findLink(t)} title="지금 상태, 로그, YAML 을 봅니다" className="truncate font-bold text-ink hover:text-accent hover:underline">
                          {t.namespace ? `${namespaceLabel(t.namespace)}/` : ""}
                          {t.name}
                        </Link>
                      </span>
                      <span className="flex gap-3 text-sm">
                        <Link to={incidentsLink(t)} aria-label={`${t.name} 장애 기록`} className="font-semibold text-link hover:underline">
                          장애 기록
                        </Link>
                        <Link to={findLink(t)} aria-label={`${t.name} 자세히 보기`} className="font-semibold text-link hover:underline">
                          자세히 보기
                        </Link>
                      </span>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="text-sm text-ink-3">기록 없음</p>
              )}
            </Side>
            {f.previous?.length || f.next ? (
              <Side title="이어진 시도">
                <FixChain fix={f} />
              </Side>
            ) : null}
            <Side title="고칠 곳">
              <dl className="flex flex-col gap-2.5">
                {f.repo ? <SideFact label="저장소"><span className="font-mono text-xs">{slashBreaks(f.repo)}</span></SideFact> : null}
                {f.path ? <SideFact label="파일"><span className="font-mono text-xs">{slashBreaks(f.path)}</span></SideFact> : null}
                {f.branch ? <SideFact label="브랜치"><span className="font-mono text-xs">{f.branch}{f.pr ? "" : " · PR 아직 없음"}</span></SideFact> : null}
                <SideFact label="시도">{`${f.attempts}번째`}</SideFact>
              </dl>
            </Side>
            {f.channel ? (
              <Side title="진행 글">
                <Link to={channelLink(f.channel, f.message?.id ?? f.investigation?.[0]?.id)} className="inline-flex items-center gap-1 text-sm font-bold text-link hover:underline">
                  {f.channelName || "채널"} 에서 보기
                  <ChevronRightIcon width={13} height={13} />
                </Link>
              </Side>
            ) : null}
          </aside>
        </div>
      </div>
    </div>
  );
}

export default function FixesPage() {
  const { id } = useParams();
  return id ? <FixDetail id={id} /> : <FixList />;
}
