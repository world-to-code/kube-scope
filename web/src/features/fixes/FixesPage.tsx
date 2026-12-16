import { useState, type ReactNode } from "react";
import { Link, useParams, useSearchParams } from "react-router";
import { useQuery } from "@tanstack/react-query";
import { channelsQuery, fixesQuery, fixQuery } from "../../api/queries";
import type { Fix, FixStep } from "../../api/types";
import { ChevronLeftIcon, ChevronRightIcon } from "../../components/icons";
import { KindBadge } from "../../components/KindBadge";
import { EmptyState, ErrorState, SkeletonRows } from "../../components/States";
import { useNow } from "../../lib/clock";
import { CLUSTER_NAMESPACE_PARAM, isKind, namespaceLabel } from "../../lib/kinds";
import { useUrlState } from "../../lib/params";
import { formatFull, formatRelative, parseTime } from "../../lib/time";
import { ActionBar } from "../channels/ChannelActions";
import { FixPullPanel } from "./FixPullPanel";

// 상태 색: 끝나고 잘 된 것, 실패·막힌 것, 사람을 기다리는 것, 진행 중인 것
const GOOD = new Set(["merged", "applied", "pr_open"]);
const BAD = new Set(["failed", "blocked", "rejected", "checks_failed", "error"]);
const WAITING = new Set(["ready", "needs_review"]);

function tone(f: Pick<Fix, "state" | "terminal">): string {
  if (BAD.has(f.state)) return "bg-st-error-soft text-st-error";
  if (GOOD.has(f.state)) return "bg-st-healthy-soft text-st-healthy";
  if (WAITING.has(f.state)) return "bg-st-degraded-soft text-st-degraded";
  if (f.terminal) return "bg-raised text-ink-2";
  return "bg-accent-soft text-accent";
}

export function StateBadge({ fix }: { fix: Pick<Fix, "state" | "label" | "terminal"> }) {
  return <span className={`inline-flex h-6 shrink-0 items-center rounded px-2 text-xs font-bold whitespace-nowrap ${tone(fix)}`}>{fix.label || fix.state}</span>;
}

const KIND_TEXT: Record<string, string> = { config: "설정", code: "코드" };

/** 대상 종류: 아는 종류면 배지, 모르는 종류(CRD 등)는 글자로 */
function TargetKind({ kind }: { kind: string }) {
  return isKind(kind) ? <KindBadge kind={kind} /> : <span className="shrink-0 rounded bg-raised px-1.5 text-xs font-semibold text-ink-2">{kind}</span>;
}

function by(f: Fix): string {
  if (!f.createdBy) return "만든 사람 기록 없음";
  return f.createdVia === "kubescope" ? `${f.createdBy} · KubeScope` : f.createdBy;
}

function prURL(f: Fix): string | null {
  return f.repo && f.pr ? `https://github.com/${f.repo}/pull/${f.pr}` : null;
}

const GRID = "grid grid-cols-[minmax(0,2fr)_150px_minmax(0,1.2fr)_minmax(0,1fr)_120px_72px] items-center gap-4 px-5";

function Row({ fix, now }: { fix: Fix; now: number }) {
  const at = parseTime(fix.updatedAt) ?? now;
  const t = fix.targets[0];
  return (
    <li className="border-b border-line">
      <div className={`group relative ${GRID} min-h-[56px] py-2 hover:bg-raised`}>
        <span className="flex min-w-0 flex-col">
          <Link to={`/fixes/${encodeURIComponent(fix.id)}`} className="truncate text-base font-bold text-ink after:absolute after:inset-0 focus-visible:outline-offset-2" title={fix.title}>
            {fix.title || `수정안 ${fix.id.slice(0, 8)}`}
          </Link>
          <span className="truncate text-xs text-ink-3">
            {KIND_TEXT[fix.kind] ?? fix.kind} 수정안
            {fix.incident ? ` · 장애 #${fix.incident}` : ""}
            {fix.channelName ? ` · ${fix.channelName}` : ""}
          </span>
        </span>
        <span>
          <StateBadge fix={fix} />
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
        <span className="tnum text-right text-sm text-ink">{fix.pr ? `#${fix.pr}` : "—"}</span>
      </div>
    </li>
  );
}

function FixList() {
  const [url] = useUrlState();
  const [sp, setSp] = useSearchParams();
  const now = useNow();
  const open = sp.get("all") !== "1";
  const namespace = url.namespace && url.namespace !== CLUSTER_NAMESPACE_PARAM ? url.namespace : "";
  const query = useQuery(fixesQuery(open, namespace));
  const items = query.data?.items ?? [];
  const setOpen = (v: boolean) =>
    setSp(
      (prev) => {
        const next = new URLSearchParams(prev);
        if (v) next.delete("all");
        else next.set("all", "1");
        return next;
      },
      { replace: true },
    );

  return (
    <div className="flex h-full min-h-0 flex-col bg-surface">
      <div className="flex shrink-0 flex-wrap items-center gap-x-4 gap-y-2 border-b border-line px-5 py-3">
        <p className="min-w-0 text-sm text-ink-2">
          <span className="font-bold text-ink">
            {namespace ? `${namespaceLabel(namespace)} 네임스페이스의 ` : ""}
            {open ? "진행 중인 수정안" : "수정안"}
            {query.data ? ` ${items.length}건` : ""}
          </span>
          <span className="ml-2">챗봇이 조사 끝에 낸 설정·코드 변경입니다. 진행 글이 들어간 채널을 볼 수 있으면 보입니다. 줄을 누르면 바뀌는 줄과 기록을 봅니다.</span>
        </p>
        <div role="group" aria-label="보기" className="ml-auto inline-flex shrink-0 overflow-hidden rounded-md border border-line-strong">
          {[
            { v: true, label: "진행 중" },
            { v: false, label: "전체" },
          ].map((o) => (
            <button
              key={o.label}
              type="button"
              aria-pressed={open === o.v}
              onClick={() => setOpen(o.v)}
              className={`h-8 border-l border-line-strong px-3 text-sm font-semibold first:border-l-0 ${open === o.v ? "bg-ink text-surface" : "bg-surface text-ink-2 hover:bg-raised"}`}
            >
              {o.label}
            </button>
          ))}
        </div>
      </div>
      {query.isPending ? (
        <SkeletonRows rows={6} height={56} />
      ) : query.isError && !query.data ? (
        <ErrorState error={query.error} onRetry={() => void query.refetch()} />
      ) : items.length === 0 ? (
        <EmptyState
          title={open ? "진행 중인 수정안이 없습니다" : "보이는 수정안이 없습니다"}
          hint={
            <>
              채널의 조사 결과 카드에서 <strong>수정안 만들기</strong>를 누르면 챗봇이 고칠 곳을 찾아 여기에 올립니다. 수정안은 진행 글이 들어간 채널을 볼 수 있어야 보이고, 30일 동안 바뀌지 않으면
              지웁니다.
            </>
          }
          action={
            open ? (
              <button type="button" onClick={() => setOpen(false)} className="inline-flex h-9 items-center rounded-md border border-line-strong bg-surface px-3 text-sm font-bold hover:bg-raised">
                끝난 것도 보기
              </button>
            ) : undefined
          }
        />
      ) : (
        <div className="min-h-0 flex-1 overflow-auto">
          <div className="min-w-[900px]">
            <div className={`${GRID} sticky top-0 z-10 h-10 border-b border-line-strong bg-raised text-xs font-semibold text-ink-2`}>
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

/** 사람이 읽는 diff: 줄 머리의 +, - 로 색을 나눈다. */
export function DiffLines({ diff }: { diff: string }) {
  const lines = diff.split("\n");
  return (
    <pre aria-label="바뀌는 줄" className="overflow-auto rounded-md border border-line bg-raised py-2 font-mono text-xs leading-5">
      {lines.map((l, i) => {
        const add = l.startsWith("+") && !l.startsWith("+++");
        const del = l.startsWith("-") && !l.startsWith("---");
        const head = l.startsWith("@@") || l.startsWith("+++") || l.startsWith("---");
        const cls = add ? "bg-st-healthy-soft text-st-healthy" : del ? "bg-st-error-soft text-st-error" : head ? "text-ink-3" : "text-ink";
        return (
          <span key={i} className={`block px-3 whitespace-pre ${cls}`} data-diff={add ? "add" : del ? "del" : undefined}>
            {l || " "}
          </span>
        );
      })}
    </pre>
  );
}

function History({ steps, now }: { steps: FixStep[]; now: number }) {
  if (steps.length === 0) return <p className="text-sm text-ink-3">기록이 없습니다.</p>;
  return (
    <ol aria-label="수정안 기록" className="flex flex-col">
      {steps.map((s, i) => {
        const at = parseTime(s.at) ?? now;
        return (
          <li key={i} className="relative border-l-2 border-line pb-4 pl-4 last:pb-0">
            <span className="absolute top-1.5 -left-[5px] size-2 rounded-full bg-ink-3" aria-hidden />
            <p className="text-sm text-ink">
              {s.from ? (
                <>
                  <span className="font-mono text-ink-2">{s.from}</span> → <span className="font-mono font-bold">{s.to}</span>
                </>
              ) : (
                <span className="font-mono font-bold">{s.to || "기록"}</span>
              )}
              <span className="ml-2 text-xs text-ink-3" title={formatFull(at)}>
                {formatRelative(at, now)}
              </span>
            </p>
            {s.note || s.by ? (
              <p className="mt-0.5 text-sm text-ink-2">
                {s.note}
                {s.note && s.by ? " · " : ""}
                {s.by ? `${s.by} 님` : ""}
              </p>
            ) : null}
          </li>
        );
      })}
    </ol>
  );
}

const TABS = [
  { key: "changes", label: "바뀌는 것" },
  { key: "diff", label: "Diff" },
  { key: "pr", label: "PR" },
  { key: "history", label: "기록" },
] as const;
type Tab = (typeof TABS)[number]["key"];

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-2">
      <h3 className="text-sm font-bold text-ink">{title}</h3>
      {children}
    </section>
  );
}

function FixDetail({ id }: { id: string }) {
  const now = useNow();
  const query = useQuery(fixQuery(id));
  const channels = useQuery(channelsQuery());
  const [tab, setTab] = useState<Tab>("changes");
  const f = query.data;
  const back = (
    <Link to="/fixes" className="inline-flex items-center gap-1 text-sm font-semibold text-ink-2 hover:text-ink">
      <ChevronLeftIcon width={14} height={14} />
      수정안 목록
    </Link>
  );
  if (query.isPending) return <SkeletonRows rows={6} height={48} />;
  if (query.isError || !f)
    return (
      <div className="flex flex-col gap-3 p-5">
        {back}
        <ErrorState title="수정안을 볼 수 없습니다" error={query.error} onRetry={() => void query.refetch()} />
      </div>
    );
  const channel = channels.data?.items.find((c) => c.id === f.channel);
  const created = parseTime(f.createdAt) ?? now;
  const pr = prURL(f);
  return (
    <div className="flex h-full min-h-0 flex-col overflow-auto bg-surface">
      <div className="flex flex-col gap-3 border-b border-line px-5 py-4">
        {back}
        <div className="flex flex-wrap items-center gap-3">
          <h2 className="min-w-0 text-lg font-bold text-ink">{f.title || `수정안 ${f.id.slice(0, 8)}`}</h2>
          <StateBadge fix={f} />
        </div>
        <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm sm:grid-cols-[auto_1fr_auto_1fr]">
          <dt className="text-ink-3">만든 사람</dt>
          <dd className="text-ink">{by(f)}</dd>
          <dt className="text-ink-3">만든 때</dt>
          <dd className="text-ink" title={formatFull(created)}>
            {formatRelative(created, now)}
          </dd>
          <dt className="text-ink-3">종류</dt>
          <dd className="text-ink">
            {KIND_TEXT[f.kind] ?? f.kind} 수정안 · 시도 {f.attempts}번{f.incident ? ` · 장애 #${f.incident}` : ""}
          </dd>
          <dt className="text-ink-3">고칠 곳</dt>
          <dd className="min-w-0 truncate font-mono text-xs text-ink" title={f.repo ? `${f.repo} ${f.path ?? ""}` : undefined}>
            {f.repo ? `${f.repo}${f.path ? ` · ${f.path}` : ""}` : "—"}
          </dd>
          <dt className="text-ink-3">PR</dt>
          <dd>
            {pr ? (
              <a href={pr} target="_blank" rel="noreferrer" className="font-bold text-accent hover:underline">
                #{f.pr} GitHub 에서 열기
              </a>
            ) : (
              <span className="text-ink-3">{f.branch ? `아직 없음 · 브랜치 ${f.branch}` : "아직 없음"}</span>
            )}
          </dd>
          <dt className="text-ink-3">진행 글</dt>
          <dd>
            {f.channel ? (
              <Link to={`/channels/${encodeURIComponent(f.channel)}`} className="inline-flex items-center gap-1 font-bold text-accent hover:underline">
                {f.channelName || "채널"} 에서 보기
                <ChevronRightIcon width={13} height={13} />
              </Link>
            ) : (
              "—"
            )}
          </dd>
        </dl>
        {f.error ? <p className="rounded-md bg-st-error-soft px-3 py-2 text-sm text-st-error">{f.error}</p> : null}
        {channel && f.message ? <ActionBar channel={channel} m={f.message} now={now} /> : null}
      </div>
      <div role="tablist" aria-label="수정안 보기" className="flex shrink-0 gap-1 border-b border-line px-5">
        {TABS.map((t) => (
          <button
            key={t.key}
            type="button"
            role="tab"
            aria-selected={tab === t.key}
            onClick={() => setTab(t.key)}
            className={`-mb-px h-10 border-b-2 px-3 text-sm font-semibold ${tab === t.key ? "border-ink text-ink" : "border-transparent text-ink-2 hover:text-ink"}`}
          >
            {t.label}
          </button>
        ))}
      </div>
      <div role="tabpanel" className="flex flex-col gap-5 px-5 py-4">
        {tab === "changes" ? (
          <>
            {f.reason || f.hypothesis ? (
              <Section title="고치는 까닭">
                {f.reason ? <p className="text-sm text-ink">{f.reason}</p> : null}
                {f.hypothesis ? <p className="text-sm text-ink-2">조사가 본 원인: {f.hypothesis}</p> : null}
              </Section>
            ) : null}
            <Section title="대상">
              {f.targets.length ? (
                <ul className="flex flex-col gap-1.5">
                  {f.targets.map((t) => (
                    <li key={`${t.kind}/${t.namespace}/${t.name}`} className="flex items-center gap-2 text-sm text-ink">
                      <TargetKind kind={t.kind} />
                      {t.namespace ? `${namespaceLabel(t.namespace)}/` : ""}
                      {t.name}
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="text-sm text-ink-3">기록 없음</p>
              )}
            </Section>
            <Section title="바뀌는 것">
              {f.changes.length ? (
                <ul className="list-disc pl-5 text-sm text-ink">
                  {f.changes.map((c) => (
                    <li key={c}>{c}</li>
                  ))}
                </ul>
              ) : (
                <p className="text-sm text-ink-3">아직 정해지지 않았습니다.</p>
              )}
            </Section>
            {f.impact.length ? (
              <Section title="영향">
                <ul className="list-disc pl-5 text-sm text-ink">
                  {f.impact.map((c) => (
                    <li key={c}>{c}</li>
                  ))}
                </ul>
              </Section>
            ) : null}
          </>
        ) : tab === "diff" ? (
          f.diff ? <DiffLines diff={f.diff} /> : <p className="text-sm text-ink-3">아직 바뀌는 줄이 없습니다. 챗봇이 고칠 곳을 찾으면 생깁니다.</p>
        ) : tab === "pr" ? (
          <FixPullPanel id={f.id} />
        ) : (
          <History steps={f.history} now={now} />
        )}
      </div>
    </div>
  );
}

export default function FixesPage() {
  const { id } = useParams();
  return id ? <FixDetail id={id} /> : <FixList />;
}
