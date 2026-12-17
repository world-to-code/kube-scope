import { useEffect, useMemo, useState, type ReactNode } from "react";
import type { Fix, PullEvent, PullFile, PullReview, PullThread } from "../../api/types";
import { ChevronDownIcon, ChevronRightIcon } from "../../components/icons";
import { formatFull, formatRelative, parseTime } from "../../lib/time";
import { useStoredSet } from "../../lib/storage";
import { diffRows, filesStat } from "./fixFlow";

const REVIEW_TEXT: Record<string, { verb: string; tone: string }> = {
  APPROVED: { verb: "승인했습니다", tone: "text-st-healthy" },
  CHANGES_REQUESTED: { verb: "수정을 요청했습니다", tone: "text-st-error" },
  COMMENTED: { verb: "리뷰 의견을 남겼습니다", tone: "text-ink" },
  DISMISSED: { verb: "리뷰를 철회했습니다", tone: "text-ink-3" },
};

function eventText(e: PullEvent): { verb: string; tone?: string } {
  switch (e.kind) {
    case "opened":
      return { verb: "PR 을 열었습니다" };
    case "committed":
      return { verb: "커밋했습니다" };
    case "reviewed":
      return REVIEW_TEXT[e.state ?? ""] ?? { verb: "리뷰했습니다" };
    case "commented":
      return { verb: "댓글을 달았습니다" };
    case "merged":
      return { verb: "병합했습니다", tone: "text-accent" };
    case "closed":
      return { verb: "PR 을 닫았습니다", tone: "text-ink-2" };
    case "reopened":
      return { verb: "PR 을 다시 열었습니다" };
    case "ready":
      return { verb: "검토할 준비가 됐다고 표시했습니다" };
    case "draft":
      return { verb: "초안으로 되돌렸습니다" };
    case "force_pushed":
      return { verb: "브랜치를 다시 밀었습니다 (force push)" };
    case "review_requested":
      return { verb: e.target ? `${e.target} 님에게 리뷰를 요청했습니다` : "리뷰를 요청했습니다" };
  }
}

/** 타임라인의 한 줄: 수정안 상태 변화, PR 의 일, 줄 댓글 스레드를 시각 순으로 섞는다. */
type Item =
  | { at: number; kind: "fix"; from?: string; to: string; by?: string; note?: string }
  | { at: number; kind: "pr"; e: PullEvent }
  | { at: number; kind: "thread"; t: PullThread };

function timeline(fix: Fix, review: PullReview | null): Item[] {
  const items: Item[] = fix.history.map((s) => ({ at: parseTime(s.at) ?? 0, kind: "fix", from: s.from, to: s.to, by: s.by, note: s.note }));
  if (review) {
    for (const e of review.events) {
      // 줄 댓글만 단 리뷰는 본문이 비어 있다: 스레드로 보이므로 따로 두지 않는다
      if (e.kind === "reviewed" && e.state === "COMMENTED" && !e.text?.trim()) continue;
      items.push({ at: parseTime(e.at) ?? 0, kind: "pr", e });
    }
    for (const t of review.threads) {
      const first = t.comments[0];
      if (first) items.push({ at: parseTime(first.at) ?? 0, kind: "thread", t });
    }
  }
  return items.sort((a, b) => a.at - b.at);
}

function Source({ children }: { children: ReactNode }) {
  return <span className="rounded bg-raised px-1.5 py-px text-[11px] font-semibold text-ink-3">{children}</span>;
}

function When({ at, now }: { at: number; now: number }) {
  return (
    <time className="tnum text-xs text-ink-3" dateTime={new Date(at).toISOString()} title={formatFull(at)}>
      {formatRelative(at, now)}
    </time>
  );
}

/** 댓글 본문: Markdown 원문을 HTML 없이 그대로 보인다. 긴 글은 접는다. */
function Body({ text }: { text: string }) {
  const [open, setOpen] = useState(false);
  const long = text.split("\n").length > 10 || text.length > 700;
  return (
    <div className="flex flex-col gap-1">
      <p className={`text-sm whitespace-pre-wrap break-words text-ink ${long && !open ? "line-clamp-10" : ""}`}>{text}</p>
      {long ? (
        <button type="button" onClick={() => setOpen(!open)} className="self-start text-xs font-bold text-accent hover:underline">
          {open ? "접기" : "전체 보기"}
        </button>
      ) : null}
    </div>
  );
}

/** 대화: 요약 카드, 근거(조사), 하나의 타임라인. */
export function Conversation({
  fix,
  review,
  reviewNote,
  evidence,
  now,
  onOpenThread,
  onOpenFiles,
}: {
  fix: Fix;
  review: PullReview | null;
  reviewNote?: string;
  evidence: ReactNode;
  now: number;
  onOpenThread: (id: string) => void;
  onOpenFiles: () => void;
}) {
  const items = useMemo(() => timeline(fix, review), [fix, review]);
  const evidenceCount = fix.investigation?.length ?? 0;
  return (
    <div className="flex flex-col gap-5">
      <section aria-label="요약" className="flex flex-col gap-3 rounded-lg border border-line bg-surface p-4">
        {fix.reason || fix.hypothesis ? (
          <div className="flex flex-col gap-1">
            <h3 className="text-xs font-bold tracking-wide text-ink-3">고치는 까닭</h3>
            {fix.reason ? <p className="text-sm text-ink">{fix.reason}</p> : null}
            {fix.hypothesis ? <p className="text-sm text-ink-2">조사가 본 원인: {fix.hypothesis}</p> : null}
          </div>
        ) : null}
        <div className="flex flex-col gap-1">
          <h3 className="text-xs font-bold tracking-wide text-ink-3">바뀌는 것</h3>
          {fix.changes.length ? (
            <ul className="list-disc pl-5 text-sm text-ink">
              {fix.changes.map((c) => (
                <li key={c}>{c}</li>
              ))}
            </ul>
          ) : (
            <p className="text-sm text-ink-3">아직 정해지지 않았습니다.</p>
          )}
          <button type="button" onClick={onOpenFiles} className="self-start text-sm font-semibold text-accent hover:underline">
            바뀐 파일 보기
          </button>
        </div>
        {fix.impact.length ? (
          <div className="flex flex-col gap-1">
            <h3 className="text-xs font-bold tracking-wide text-ink-3">영향</h3>
            <ul className="list-disc pl-5 text-sm text-ink">
              {fix.impact.map((c) => (
                <li key={c}>{c}</li>
              ))}
            </ul>
          </div>
        ) : null}
        <details className="group rounded-md border border-line bg-bg">
          <summary className="flex cursor-pointer list-none items-center gap-1.5 px-3 py-2 text-sm font-semibold text-ink-2 hover:text-ink">
            <ChevronRightIcon width={14} height={14} className="group-open:rotate-90" />
            근거가 된 조사{evidenceCount ? ` (${evidenceCount})` : ""}
          </summary>
          <div className="border-t border-line p-3">{evidence}</div>
        </details>
      </section>

      <section aria-label="진행" className="flex flex-col gap-2">
        <h3 className="text-sm font-bold text-ink">진행</h3>
        {reviewNote ? <p className="text-xs text-ink-3">{reviewNote}</p> : null}
        {items.length === 0 ? (
          <p className="text-sm text-ink-3">아직 기록이 없습니다.</p>
        ) : (
          <ol aria-label="진행 기록" className="flex flex-col">
            {items.map((it, i) => (
              <li key={i} className="relative border-l-2 border-line pb-4 pl-5 last:pb-0">
                <span
                  aria-hidden
                  className={`absolute top-1.5 -left-[6px] size-2.5 rounded-full ring-2 ring-surface ${it.kind === "fix" ? "bg-ink-3" : it.kind === "thread" ? "bg-st-degraded" : "bg-accent"}`}
                />
                <TimelineItem it={it} now={now} onOpenThread={onOpenThread} />
              </li>
            ))}
          </ol>
        )}
      </section>
    </div>
  );
}

function TimelineItem({ it, now, onOpenThread }: { it: Item; now: number; onOpenThread: (id: string) => void }) {
  if (it.kind === "fix") {
    return (
      <div className="flex flex-col gap-0.5">
        <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-ink">
          <Source>수정안</Source>
          {it.by ? <span className="font-semibold">{it.by}</span> : null}
          <span>
            {it.from ? (
              <>
                <span className="font-mono text-ink-2">{it.from}</span> → <span className="font-mono font-bold">{it.to}</span>
              </>
            ) : (
              <span className="font-mono font-bold">{it.to || "기록"}</span>
            )}
          </span>
          <When at={it.at} now={now} />
        </p>
        {it.note ? <p className="text-sm text-ink-2">{it.note}</p> : null}
      </div>
    );
  }
  if (it.kind === "thread") {
    const t = it.t;
    const first = t.comments[0];
    return (
      <div className="flex flex-col gap-1">
        <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-ink">
          <Source>GitHub</Source>
          <span className="font-semibold">{first?.author || "알 수 없음"}</span>
          <span>님이 줄 댓글을 달았습니다</span>
          <When at={it.at} now={now} />
          {t.resolved ? <span className="text-xs font-semibold text-st-healthy">해결됨</span> : null}
          {t.outdated ? <span className="text-xs font-semibold text-ink-3">낡음</span> : null}
        </p>
        <button type="button" onClick={() => onOpenThread(t.id)} className="self-start font-mono text-xs text-accent hover:underline">
          {t.path}
          {t.line ? `:${t.startLine ? `${t.startLine}-` : ""}${t.line}` : ""}
        </button>
        {!t.resolved && first ? (
          <div className="rounded-md border border-line bg-surface px-3 py-2">
            <Body text={first.body} />
            {t.comments.length > 1 ? <p className="mt-1 text-xs text-ink-3">답글 {t.comments.length - 1}개</p> : null}
          </div>
        ) : null}
      </div>
    );
  }
  const e = it.e;
  const v = eventText(e);
  return (
    <div className="flex flex-col gap-1">
      <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-ink">
        <Source>GitHub</Source>
        {e.actor ? <span className="font-semibold">{e.actor}</span> : null}
        <span className={v.tone}>{e.actor ? `님이 ${v.verb}` : v.verb}</span>
        <When at={it.at} now={now} />
        {e.url ? (
          <a href={e.url} target="_blank" rel="noreferrer" className="text-xs text-ink-3 hover:text-accent hover:underline">
            GitHub
          </a>
        ) : null}
      </p>
      {e.kind === "committed" ? (
        <p className="text-sm text-ink-2">
          <span className="font-mono text-xs text-ink-3">{e.sha?.slice(0, 7)}</span> {e.text}
        </p>
      ) : e.text?.trim() && e.kind !== "opened" ? (
        <div className="rounded-md border border-line bg-surface px-3 py-2">
          <Body text={e.text} />
        </div>
      ) : null}
    </div>
  );
}

/** 줄 댓글 스레드 하나 */
function ThreadBox({ t, now, focus }: { t: PullThread; now: number; focus?: string }) {
  const [open, setOpen] = useState(!t.resolved || t.id === focus);
  return (
    <div id={`thread-${t.id}`} className="scroll-mt-24 border-y border-line bg-bg px-3 py-2 font-sans">
      <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} className="flex w-full items-center gap-1.5 text-left text-xs text-ink-2 hover:text-ink">
        {open ? <ChevronDownIcon width={13} height={13} /> : <ChevronRightIcon width={13} height={13} />}
        <span className="font-semibold">{`댓글 ${t.comments.length}개`}</span>
        {t.resolved ? <span className="font-semibold text-st-healthy">해결됨</span> : null}
        {t.outdated ? <span className="font-semibold text-ink-3">낡음</span> : null}
        {!open && t.comments[0] ? <span className="min-w-0 flex-1 truncate">{`${t.comments[0].author}: ${t.comments[0].body}`}</span> : null}
      </button>
      {open ? (
        <ol className="mt-2 flex flex-col gap-2">
          {t.comments.map((c) => {
            const at = parseTime(c.at) ?? now;
            return (
              <li key={c.id} className="rounded-md border border-line bg-surface px-3 py-2">
                <p className="mb-1 flex flex-wrap items-center gap-2 text-xs">
                  <span className="font-bold text-ink">{c.author || "알 수 없음"}</span>
                  <When at={at} now={now} />
                  {c.url ? (
                    <a href={c.url} target="_blank" rel="noreferrer" className="text-ink-3 hover:text-accent hover:underline">
                      GitHub 에서 답하기
                    </a>
                  ) : null}
                </p>
                <Body text={c.body} />
              </li>
            );
          })}
        </ol>
      ) : null}
    </div>
  );
}

/** 파일 하나의 diff 와 그 줄에 달린 스레드. 지금 diff 에서 줄을 찾지 못한 스레드는 아래에 따로. */
function FileDiff({ file, threads, viewed, onViewed, now, url, focus }: { file: PullFile; threads: PullThread[]; viewed: boolean; onViewed: () => void; now: number; url: string; focus?: string }) {
  const focused = focus !== undefined && threads.some((t) => t.id === focus);
  // 사람이 누른 것이 먼저. 아니면 봤음이면 접고, 타임라인에서 스레드를 누르고 왔으면 펼친다
  const [manual, setManual] = useState<boolean | null>(null);
  const open = manual ?? (!viewed || focused);
  const setOpen = (v: boolean) => setManual(v);
  useEffect(() => {
    if (!focused) return;
    const id = requestAnimationFrame(() => document.getElementById(`thread-${focus}`)?.scrollIntoView?.({ block: "center" }));
    return () => cancelAnimationFrame(id);
  }, [focused, focus]);
  const rows = useMemo(() => (file.patch ? diffRows(file.patch) : []), [file.patch]);
  const { placed, loose } = useMemo(() => {
    const at = new Map<string, PullThread[]>();
    for (const t of threads) {
      if (!t.line) continue;
      const k = `${t.side === "LEFT" ? "L" : "R"}${t.line}`;
      at.set(k, [...(at.get(k) ?? []), t]);
    }
    const used = new Set<string>();
    const placed = rows.map((r) => {
      const keys = [r.n ? `R${r.n}` : "", r.kind === "del" && r.o ? `L${r.o}` : ""].filter(Boolean);
      const here = keys.flatMap((k) => at.get(k) ?? []).filter((t) => !used.has(t.id));
      here.forEach((t) => used.add(t.id));
      return here;
    });
    return { placed, loose: threads.filter((t) => !used.has(t.id)) };
  }, [rows, threads]);
  const open_ = threads.filter((t) => !t.resolved).length;
  return (
    <section aria-label={file.path} className="overflow-hidden rounded-md border border-line bg-surface">
      <header className="sticky top-0 z-10 flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-line bg-raised px-3 py-2 text-xs">
        <button type="button" aria-expanded={open} aria-label={open ? "파일 접기" : "파일 펼치기"} onClick={() => setOpen(!open)} className="text-ink-2 hover:text-ink">
          {open ? <ChevronDownIcon width={14} height={14} /> : <ChevronRightIcon width={14} height={14} />}
        </button>
        <span className="min-w-0 flex-1 truncate font-mono font-semibold text-ink" title={file.prevPath ? `${file.prevPath} → ${file.path}` : file.path}>
          {file.prevPath ? `${file.prevPath} → ` : ""}
          {file.path}
        </span>
        {file.status !== "modified" ? <span className="rounded bg-surface px-1.5 font-semibold text-ink-2">{STATUS[file.status] ?? file.status}</span> : null}
        {threads.length ? <span className="font-semibold text-st-degraded">{`댓글 ${threads.length}${open_ < threads.length ? ` · 해결 ${threads.length - open_}` : ""}`}</span> : null}
        <span className="tnum font-bold text-st-healthy">+{file.additions}</span>
        <span className="tnum font-bold text-st-error">−{file.deletions}</span>
        <label className="flex cursor-pointer items-center gap-1 font-semibold text-ink-2">
          <input
            type="checkbox"
            checked={viewed}
            onChange={() => {
              // 봤음으로 표시하면 접는다. 풀면 다시 펼친다
              setManual(viewed ? null : false);
              onViewed();
            }}
            className="accent-accent"
          />
          봤음
        </label>
      </header>
      {open ? (
        file.patch ? (
          <div className="overflow-x-auto">
            <table aria-label={`${file.path} 바뀐 줄`} className="w-full border-collapse font-mono text-xs leading-5">
              <tbody>
                {rows.map((r, i) => {
                  const cls = r.kind === "add" ? "bg-st-healthy-soft" : r.kind === "del" ? "bg-st-error-soft" : r.kind === "head" ? "bg-accent-soft/40 text-ink-3" : "";
                  const here = placed[i] ?? [];
                  return [
                    <tr key={`r${i}`} className={cls} data-diff={r.kind}>
                      <td className="tnum w-10 select-none px-2 text-right text-ink-3">{r.o}</td>
                      <td className="tnum w-10 select-none px-2 text-right text-ink-3">{r.n}</td>
                      <td className={`w-4 select-none text-center ${r.kind === "add" ? "text-st-healthy" : r.kind === "del" ? "text-st-error" : "text-ink-3"}`}>
                        {r.kind === "add" ? "+" : r.kind === "del" ? "−" : ""}
                      </td>
                      <td className="pr-4 whitespace-pre text-ink">{r.kind === "head" ? r.l : r.l.slice(1) || " "}</td>
                    </tr>,
                    ...here.map((t) => (
                      <tr key={`t${t.id}`}>
                        <td colSpan={4} className="p-0">
                          <ThreadBox t={t} now={now} focus={focus} />
                        </td>
                      </tr>
                    )),
                  ];
                })}
              </tbody>
            </table>
          </div>
        ) : (
          <p className="px-3 py-3 text-sm text-ink-3">
            {file.truncated ? "GitHub 이 이 파일의 바뀐 줄을 주지 않았습니다 (너무 크거나 이진 파일). " : "바뀐 줄이 없습니다. "}
            <a href={url} target="_blank" rel="noreferrer" className="font-semibold text-accent hover:underline">
              GitHub 에서 보기
            </a>
          </p>
        )
      ) : null}
      {open && loose.length ? (
        <div className="border-t border-line">
          <p className="px-3 pt-2 text-xs font-semibold text-ink-3">지금 diff 에 없는 줄의 댓글</p>
          {loose.map((t) => (
            <ThreadBox key={t.id} t={t} now={now} focus={focus} />
          ))}
        </div>
      ) : null}
    </section>
  );
}

const STATUS: Record<string, string> = { added: "새 파일", removed: "지움", renamed: "이름 바꿈", copied: "복사", changed: "바뀜" };

/** 바뀐 파일: PR 이 있으면 GitHub 의 실제 diff 와 줄 댓글, 없으면 챗봇의 초안. */
export function Files({
  fix,
  review,
  reviewNote,
  draft,
  now,
  focus,
}: {
  fix: Fix;
  review: PullReview | null;
  reviewNote?: string;
  draft: ReactNode;
  now: number;
  /** 펼쳐서 보일 스레드 */
  focus?: string;
}) {
  const [viewed, toggle] = useStoredSet(`kubescope.fix.viewed.${fix.id}`);
  if (!review) {
    return (
      <div className="flex flex-col gap-3">
        <p className="rounded-md border border-line bg-raised px-3 py-2 text-sm text-ink-2">
          {fix.pr ? reviewNote : "PR 을 올리기 전 챗봇이 만든 초안입니다. PR 을 올리면 GitHub 의 실제 바뀐 줄과 리뷰 댓글이 여기에 보입니다."}
        </p>
        {fix.diff ? draft : <p className="text-sm text-ink-3">아직 바뀌는 줄이 없습니다. 챗봇이 고칠 곳을 찾으면 생깁니다.</p>}
      </div>
    );
  }
  const url = `https://github.com/${review.repo}/pull/${review.number}/files`;
  const stat = filesStat(review.files);
  const open = review.threads.filter((t) => !t.resolved).length;
  const key = (f: PullFile) => `${f.path}@${review.headSha}`;
  const byPath = new Map<string, PullThread[]>();
  for (const t of review.threads) byPath.set(t.path, [...(byPath.get(t.path) ?? []), t]);
  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm text-ink-2">
        <span>
          파일 <b className="text-ink">{review.files.length}</b>개
        </span>
        <span className="tnum font-bold text-st-healthy">+{stat.add}</span>
        <span className="tnum font-bold text-st-error">−{stat.del}</span>
        <span>{`줄 댓글 ${review.threads.length}개${review.threads.length ? ` · 안 풀린 것 ${open}개` : ""}`}</span>
        <span>{`봤음 ${review.files.filter((f) => viewed.has(key(f))).length}/${review.files.length}`}</span>
        <span className="font-mono text-xs text-ink-3">{review.headSha.slice(0, 7)}</span>
        <a href={url} target="_blank" rel="noreferrer" className="ml-auto font-semibold text-accent hover:underline">
          GitHub 에서 보기
        </a>
      </div>
      {review.noThreads ? <p className="text-xs text-ink-3">줄 댓글을 읽지 못했습니다. 바뀐 줄만 보입니다.</p> : null}
      <div className="flex gap-4">
        {review.files.length > 1 ? (
          <nav aria-label="바뀐 파일 목록" className="sticky top-0 hidden max-h-[70vh] w-60 shrink-0 self-start overflow-y-auto xl:block">
            <ul className="flex flex-col gap-0.5 text-xs">
              {review.files.map((f, i) => (
                <li key={f.path}>
                  <a href={`#file-${i}`} className={`flex items-center gap-1.5 rounded px-2 py-1 hover:bg-raised ${viewed.has(key(f)) ? "text-ink-3" : "text-ink"}`}>
                    <span className="min-w-0 flex-1 truncate font-mono" title={f.path}>
                      {f.path.split("/").pop()}
                    </span>
                    {byPath.get(f.path)?.length ? <span className="text-st-degraded">{byPath.get(f.path)?.length}</span> : null}
                    <span className="tnum text-st-healthy">+{f.additions}</span>
                    <span className="tnum text-st-error">−{f.deletions}</span>
                  </a>
                </li>
              ))}
            </ul>
          </nav>
        ) : null}
        <div className="flex min-w-0 flex-1 flex-col gap-3">
          {review.files.map((f, i) => (
            <div key={f.path} id={`file-${i}`} className="scroll-mt-4">
              <FileDiff file={f} threads={byPath.get(f.path) ?? []} viewed={viewed.has(key(f))} onViewed={() => toggle(key(f))} now={now} url={url} focus={focus} />
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
