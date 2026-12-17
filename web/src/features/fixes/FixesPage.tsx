import { useMemo, useState, type ReactNode } from "react";
import { useDiffColors } from "../../lib/codeColor";
import { Link, useParams, useSearchParams } from "react-router";
import { useQuery } from "@tanstack/react-query";
import {
  channelsQuery,
  fixesQuery,
  fixQuery,
  fixReviewQuery,
} from "../../api/queries";
import type { ChannelMessage, Fix } from "../../api/types";
import { ChevronLeftIcon, ChevronRightIcon } from "../../components/icons";
import { KindBadge } from "../../components/KindBadge";
import { EmptyState, ErrorState, SkeletonRows } from "../../components/States";
import { useNow } from "../../lib/clock";
import {
  CLUSTER_NAMESPACE_PARAM,
  isKind,
  namespaceLabel,
} from "../../lib/kinds";
import { useUrlState } from "../../lib/params";
import { formatFull, formatRelative, parseTime } from "../../lib/time";
import { FixActions } from "./FixActions";
import { FixChain, FixRetroBox } from "./FixRetro";
import {
  diffRows,
  diffStat,
  filesBadge,
  HUMAN_TURN,
  progressOf,
  STAGES,
  type Progress,
} from "./fixFlow";
import { FixOutcome } from "./FixOutcome";
import { FixPullPanel } from "./FixPullPanel";
import { GitHubViewer } from "./GitHubViewer";
import { Conversation, Files } from "./FixReview";

// 상태 색: 끝나고 잘 된 것, 실패·막힌 것, 사람을 기다리는 것, 진행 중인 것
const GOOD = new Set(["merged", "applied", "pr_open"]);
const BAD = new Set([
  "failed",
  "blocked",
  "rejected",
  "checks_failed",
  "error",
]);
const WAITING = new Set(["ready", "needs_review"]);

function tone(f: Pick<Fix, "state" | "terminal">): string {
  if (BAD.has(f.state)) return "bg-st-error-soft text-st-error";
  if (GOOD.has(f.state)) return "bg-st-healthy-soft text-st-healthy";
  if (WAITING.has(f.state)) return "bg-st-degraded-soft text-st-degraded";
  if (f.terminal) return "bg-raised text-ink-2";
  return "bg-accent-soft text-accent";
}

export function StateBadge({
  fix,
  fit = false,
}: {
  fix: Pick<Fix, "state" | "label" | "terminal">;
  fit?: boolean;
}) {
  const text = fix.label || fix.state;
  // fit: 좁은 칸에서는 칸 너비에서 자르고 전체는 title 로
  return fit ? (
    <span
      title={text}
      className={`inline-block h-6 max-w-full truncate rounded px-2 text-xs leading-6 font-bold ${tone(fix)}`}
    >
      {text}
    </span>
  ) : (
    <span
      className={`inline-flex h-6 shrink-0 items-center rounded px-2 text-xs font-bold whitespace-nowrap ${tone(fix)}`}
    >
      {text}
    </span>
  );
}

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
    ? `${f.createdBy} · KubeScope`
    : f.createdBy;
}

function prURL(f: Fix): string | null {
  return f.repo && f.pr ? `https://github.com/${f.repo}/pull/${f.pr}` : null;
}

const GRID =
  "grid grid-cols-[minmax(0,2fr)_220px_minmax(0,1.2fr)_minmax(0,1fr)_110px_64px] items-center gap-4 px-5";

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
      className={`flex items-center gap-0.5 ${compact ? "w-[120px]" : "w-full"}`}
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
          <span key={st.key} className={`h-1 flex-1 rounded-full ${cls}`} />
        );
      })}
    </span>
  );
}

function Row({ fix, now }: { fix: Fix; now: number }) {
  const at = parseTime(fix.updatedAt) ?? now;
  const t = fix.targets[0];
  const turn = HUMAN_TURN.has(fix.state) && !fix.acting;
  return (
    <li className="border-b border-line">
      <div
        className={`group relative ${GRID} min-h-[60px] py-2 hover:bg-raised`}
      >
        {turn ? (
          <span
            aria-hidden
            className="absolute inset-y-0 left-0 w-[3px] bg-st-degraded"
          />
        ) : null}
        <span className="flex min-w-0 flex-col gap-0.5">
          <Link
            to={`/fixes/${encodeURIComponent(fix.id)}`}
            className="truncate text-base font-bold text-ink after:absolute after:inset-0 focus-visible:outline-offset-2"
            title={fix.title}
          >
            {fix.title || `수정안 ${fix.id.slice(0, 8)}`}
          </Link>
          <span className="truncate text-xs text-ink-3">
            {KIND_TEXT[fix.kind] ?? fix.kind} 수정안
            {fix.incident ? ` · 장애 #${fix.incident}` : ""}
            {fix.channelName ? ` · ${fix.channelName}` : ""}
          </span>
        </span>
        <span className="flex min-w-0 flex-col items-start gap-1.5">
          <StateBadge fix={fix} fit />
          <span className="flex items-center gap-2">
            <StageBar progress={progressOf(fix)} compact />
            {fix.acting ? (
              <span className="text-xs font-semibold whitespace-nowrap text-accent">
                처리 중
              </span>
            ) : turn ? (
              <span className="text-xs font-semibold whitespace-nowrap text-st-degraded">
                내 차례
              </span>
            ) : null}
          </span>
        </span>
        <span className="flex min-w-0 items-center gap-2 text-sm text-ink-2">
          {t ? (
            <>
              <TargetKind kind={t.kind} />
              <span className="truncate" title={`${t.namespace}/${t.name}`}>
                {t.namespace ? `${namespaceLabel(t.namespace)}/` : ""}
                {t.name}
                {fix.targets.length > 1 ? ` 외 ${fix.targets.length - 1}` : ""}
              </span>
            </>
          ) : (
            <span className="text-ink-3">대상 기록 없음</span>
          )}
        </span>
        <span className="truncate text-sm text-ink-2">{by(fix)}</span>
        <span className="tnum text-sm text-ink-2" title={formatFull(at)}>
          {formatRelative(at, now)}
        </span>
        <span className="tnum text-right text-sm text-ink">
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
  const [text, setText] = useState("");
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
    <div className="flex h-full min-h-0 flex-col bg-surface">
      <div className="flex shrink-0 flex-col gap-3 border-b border-line px-5 py-4">
        <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
          <h2 className="text-lg font-bold text-ink">
            {namespace
              ? `${namespaceLabel(namespace)} 네임스페이스의 수정안`
              : "수정안"}
          </h2>
          <p className="min-w-0 text-sm text-ink-2">
            챗봇이 조사 끝에 낸 설정·코드 변경입니다. 줄을 누르면 바뀌는 줄을
            보고 PR 을 올리거나 버릴 수 있습니다.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <div
            role="group"
            aria-label="보기"
            className="inline-flex shrink-0 overflow-hidden rounded-md border border-line-strong"
          >
            {VIEWS.map((o) => (
              <button
                key={o.key}
                type="button"
                aria-pressed={view === o.key}
                onClick={() => setView(o.key)}
                className={`inline-flex h-8 items-center gap-1.5 border-l border-line-strong px-3 text-sm font-semibold first:border-l-0 ${view === o.key ? "bg-ink text-surface" : "bg-surface text-ink-2 hover:bg-raised"}`}
              >
                {o.label}{" "}
                {query.data ? (
                  <span
                    className={`tnum rounded px-1 text-xs ${o.key === "turn" && counts.turn > 0 ? "bg-st-degraded text-white" : view === o.key ? "bg-surface/20" : "bg-raised"}`}
                  >
                    {counts[o.key]}
                  </span>
                ) : null}
              </button>
            ))}
          </div>
          <input
            type="search"
            aria-label="수정안 찾기"
            placeholder="제목, 대상, 저장소로 찾기"
            maxLength={80}
            value={text}
            onChange={(e) => setText(e.target.value)}
            className="ml-auto h-8 w-full rounded-md border border-line-strong bg-surface px-3 text-sm text-ink placeholder:text-ink-3 sm:w-72"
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
        <div className="min-h-0 flex-1 overflow-auto">
          <div className="min-w-[980px]">
            <div
              className={`${GRID} sticky top-0 z-10 h-10 border-b border-line-strong bg-raised text-xs font-semibold text-ink-2`}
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
      )}
    </div>
  );
}

/** 사람이 읽는 diff: 줄 머리의 +, - 로 색을 나누고, @@ 머리가 있으면 원래·새 줄 번호를 붙인다. */
export function DiffLines({ diff, path }: { diff: string; path?: string }) {
  const { add, del } = diffStat(diff);
  const rows = useMemo(() => diffRows(diff), [diff]);
  const colors = useDiffColors(path, rows);
  const numbered = rows.some((r) => r.o || r.n);
  return (
    <div className="overflow-hidden rounded-md border border-line">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-line bg-raised px-3 py-2 text-xs">
        <span className="min-w-0 flex-1 truncate font-mono font-semibold text-ink">
          {path || "바뀌는 줄"}
        </span>
        <span className="tnum font-bold text-st-healthy">+{add}</span>
        <span className="tnum font-bold text-st-error">−{del}</span>
        <button
          type="button"
          onClick={() => void navigator.clipboard?.writeText(diff)}
          className="rounded border border-line-strong bg-surface px-2 py-0.5 font-semibold text-ink-2 hover:text-ink"
        >
          복사
        </button>
      </div>
      <pre
        aria-label="바뀌는 줄"
        className="overflow-auto bg-surface py-1 font-mono text-xs leading-5"
      >
        {rows.map((r, i) => {
          const cls =
            r.kind === "add"
              ? "bg-st-healthy-soft text-st-healthy"
              : r.kind === "del"
                ? "bg-st-error-soft text-st-error"
                : r.kind === "head"
                  ? "text-ink-3"
                  : "text-ink";
          return (
            <span key={i} className={`flex ${cls}`}>
              {numbered ? (
                <span
                  aria-hidden
                  className="tnum w-20 shrink-0 pr-2 text-right text-ink-3 select-none"
                >
                  <span className="inline-block w-8">{r.o}</span>
                  <span className="inline-block w-8">{r.n}</span>
                </span>
              ) : null}
              <span
                className="block px-3 whitespace-pre"
                data-diff={
                  r.kind === "add"
                    ? "add"
                    : r.kind === "del"
                      ? "del"
                      : undefined
                }
              >
                {colors?.[i]?.length ? (
                  <>
                    {r.l[0]}
                    {colors[i]?.map((c, k) => (
                      <span key={k} className={c.cls || "text-ink"}>
                        {c.text}
                      </span>
                    ))}
                  </>
                ) : (
                  r.l || " "
                )}
              </span>
            </span>
          );
        })}
      </pre>
    </div>
  );
}

type Tab = "conversation" | "files";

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
          to={`/channels/${encodeURIComponent(channel)}`}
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
function Side({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section
      aria-label={title}
      className="flex flex-col gap-2 border-b border-line pb-4 last:border-b-0"
    >
      <h3 className="text-xs font-bold tracking-wide text-ink-3">{title}</h3>
      {children}
    </section>
  );
}

function FixDetail({ id }: { id: string }) {
  const now = useNow();
  const query = useQuery(fixQuery(id));
  const channels = useQuery(channelsQuery());
  const [params, setParams] = useSearchParams();
  const tab: Tab = params.get("tab") === "files" ? "files" : "conversation";
  const [focus, setFocus] = useState<string>();
  const f = query.data;
  const reviewQuery = useQuery({
    ...fixReviewQuery(id),
    enabled: Boolean(f?.pr && f.repo),
  });
  const back = (
    <Link
      to="/fixes"
      className="inline-flex items-center gap-1 text-sm font-semibold text-ink-2 hover:text-ink"
    >
      <ChevronLeftIcon width={14} height={14} />
      수정안 목록
    </Link>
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
    setParams(t === "conversation" ? {} : { tab: t }, { replace: true });
  const tabs: { key: Tab; label: string; extra?: string }[] = [
    { key: "conversation", label: "대화" },
    { key: "files", label: "바뀐 파일", extra: filesBadge(f, review) },
  ];
  const draft = f.diff ? <DiffLines diff={f.diff} path={f.path} /> : null;
  return (
    <div className="flex h-full min-h-0 flex-col overflow-auto bg-bg">
      <header className="flex flex-col gap-3 border-b border-line bg-surface px-5 py-4">
        {back}
        <div className="flex flex-col gap-1.5">
          <div className="flex flex-wrap items-center gap-3">
            <h2 className="min-w-0 text-lg font-bold text-ink">
              {f.title || `수정안 ${f.id.slice(0, 8)}`}
            </h2>
            <StateBadge fix={f} />
            {pr ? (
              <a
                href={pr}
                target="_blank"
                rel="noreferrer"
                className="font-mono text-sm font-bold text-accent hover:underline"
              >
                #{f.pr}
              </a>
            ) : null}
          </div>
          <p className="text-sm text-ink-2">
            {KIND_TEXT[f.kind] ?? f.kind} 수정안
            {f.incident ? ` · 장애 #${f.incident}` : ""} · {by(f)} ·{" "}
            <span title={formatFull(created)}>
              {formatRelative(created, now)} 만듦
            </span>{" "}
            ·{" "}
            <span title={formatFull(updated)}>
              {formatRelative(updated, now)} 바뀜
            </span>
          </p>
        </div>
        <Stages progress={progressOf(f)} />
      </header>
      <div className="flex min-h-0 flex-1 flex-col gap-5 px-5 py-4 lg:flex-row lg:items-start">
        <div className="flex min-w-0 flex-1 flex-col gap-4">
          {/* 지켜보는 중·나아짐은 결과 칸이 말한다 */}
          {(f.state === "verifying" || f.state === "verified") && !f.actions?.length ? null : (
            <FixActions fix={f} channel={channel} now={now} />
          )}
          <FixOutcome fix={f} />
          <FixRetroBox fix={f} />
          {f.pr ? (
            <section aria-label="PR · 리뷰와 검사" className="rounded-lg border border-line bg-surface px-4 py-3">
              <FixPullPanel id={f.id} />
            </section>
          ) : null}
          <div
            role="tablist"
            aria-label="수정안 보기"
            className="flex shrink-0 gap-1 border-b border-line"
          >
            {tabs.map((t) => (
              <button
                key={t.key}
                type="button"
                role="tab"
                aria-selected={tab === t.key}
                onClick={() => go(t.key)}
                className={`-mb-px inline-flex h-10 items-center gap-1.5 border-b-2 px-3 text-sm font-semibold ${tab === t.key ? "border-ink text-ink" : "border-transparent text-ink-2 hover:text-ink"}`}
              >
                {t.label}{" "}
                {t.extra ? (
                  <span className="tnum text-xs font-normal text-ink-3">
                    {t.extra}
                  </span>
                ) : null}
              </button>
            ))}
          </div>
          <div
            role="tabpanel"
            aria-label={tab === "files" ? "바뀐 파일" : "대화"}
          >
            {tab === "files" ? (
              <Files
                fix={f}
                review={review}
                reviewNote={reviewNote}
                draft={draft}
                now={now}
                focus={focus}
              />
            ) : (
              <Conversation
                fix={f}
                review={review}
                reviewNote={reviewNote}
                now={now}
                evidence={
                  <Investigation
                    items={f.investigation ?? []}
                    channel={f.channel}
                    channelName={f.channelName}
                    now={now}
                  />
                }
                onOpenFiles={() => go("files")}
                onOpenThread={(t) => {
                  setFocus(t);
                  go("files");
                }}
              />
            )}
          </div>
        </div>
        <aside
          aria-label="수정안 정보"
          className="flex w-full shrink-0 flex-col gap-4 rounded-lg border border-line bg-surface p-4 lg:sticky lg:top-0 lg:w-[320px]"
        >
          {f.repo ? <GitHubViewer repo={f.repo} /> : null}
          <Side title="대상">
            {f.targets.length ? (
              <ul className="flex flex-col gap-1.5">
                {f.targets.map((t) => (
                  <li
                    key={`${t.kind}/${t.namespace}/${t.name}`}
                    className="flex min-w-0 items-center gap-2 text-sm text-ink"
                  >
                    <TargetKind kind={t.kind} />
                    <span className="truncate">
                      {t.namespace ? `${namespaceLabel(t.namespace)}/` : ""}
                      {t.name}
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
            <p className="font-mono text-xs break-all text-ink">
              {f.repo ? `${f.repo}${f.path ? ` · ${f.path}` : ""}` : "—"}
            </p>
            {!f.pr && f.branch ? (
              <p className="text-xs text-ink-2">{`브랜치 ${f.branch} · PR 아직 없음`}</p>
            ) : null}
            <p className="text-xs text-ink-2">{`시도 ${f.attempts}번`}</p>
          </Side>
          {f.channel ? (
            <Side title="진행 글">
              <Link
                to={`/channels/${encodeURIComponent(f.channel)}`}
                className="inline-flex items-center gap-1 text-sm font-bold text-accent hover:underline"
              >
                {f.channelName || "채널"} 에서 보기
                <ChevronRightIcon width={13} height={13} />
              </Link>
            </Side>
          ) : null}
        </aside>
      </div>
    </div>
  );
}

export default function FixesPage() {
  const { id } = useParams();
  return id ? <FixDetail id={id} /> : <FixList />;
}
