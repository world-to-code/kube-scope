import { useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "react-router";
import { api } from "../../api/client";
import { fixPeopleQuery } from "../../api/queries";
import type { Fix, FixTalk } from "../../api/types";
import { CopyTextButton } from "../../components/CopyTextButton";
import { InlineText } from "../../components/InlineText";
import { MarkdownText } from "../../components/MarkdownText";
import { formatFull, formatRelative, parseTime } from "../../lib/time";
import { BUTTON, Failure, FIELD, PRIMARY } from "../access/parts";
import { DiffLines } from "./DiffLines";
import { ConfirmFix } from "./FixActions";
import { Composer } from "./reviewWrite";
import {
  canCommentLine,
  PICK_MAX,
  REWRITE_ACTION,
  threadsOf,
  useTalkChange,
  wantsRewrite,
  type Thread,
} from "./talk";

const HINT = "Markdown 을 쓸 수 있습니다 · Ctrl+Enter 로 보내기";
const LINK = "text-xs font-semibold text-ink-2 hover:text-accent hover:underline disabled:opacity-50";

function When({ at, now }: { at: string; now: number }) {
  const t = parseTime(at) ?? now;
  return (
    <time className="tnum text-xs text-ink-3" dateTime={at} title={formatFull(t)}>
      {formatRelative(t, now)}
    </time>
  );
}

/** 댓글 하나와 답글, 다시 쓴 챗봇의 답 */
function ThreadCard({ fix, thread, talk, now, quote, pick }: { fix: string; thread: Thread; talk: FixTalk; now: number; quote?: boolean; pick?: ReactNode }) {
  const { root, replies } = thread;
  const [open, setOpen] = useState(!root.resolved);
  const [seen, setSeen] = useState(root.resolved);
  const [replying, setReplying] = useState(false);
  const change = useTalkChange();
  if (seen !== root.resolved) {
    // 해결하거나 다시 열면 접힘도 따라간다
    setSeen(root.resolved);
    setOpen(!root.resolved);
  }
  const bot = root.reply;
  return (
    <article id={`talk-${root.id}`} aria-label={`${root.author} 님의 댓글`} className="flex flex-col gap-2 rounded-md border border-line bg-surface px-3 py-2 font-sans text-sm">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        {pick}
        <span className="font-bold text-ink">{root.author}</span>
        <When at={root.createdAt} now={now} />
        {root.resolved ? <span className="mark-in text-xs font-semibold text-st-healthy">해결됨</span> : null}
        {root.resolved ? (
          <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} className={`ml-auto ${LINK}`}>
            {open ? "접기" : "펼치기"}
          </button>
        ) : null}
      </div>
      {!open ? (
        <p className="truncate text-ink-2">{root.body}</p>
      ) : (
        <div className="unfold flex flex-col gap-2">
          {quote && root.quote ? (
            <div className="overflow-hidden rounded border border-line text-xs">
              {root.path ? <p className="truncate bg-raised px-2 py-1 font-mono text-ink-3">{root.path}</p> : null}
              <pre className={`overflow-x-auto px-2 py-1 font-mono ${root.quote.startsWith("+") ? "bg-st-healthy-soft text-st-healthy" : root.quote.startsWith("-") ? "bg-st-error-soft text-st-error" : "text-ink"}`}>{root.quote}</pre>
            </div>
          ) : null}
          <MarkdownText text={root.body} />
          {replies.length ? (
            <ol aria-label="답글" className="flex flex-col gap-2 border-l-2 border-line pl-3">
              {replies.map((r) => (
                <li key={r.id} className="flex flex-col gap-0.5">
                  <p className="flex flex-wrap items-center gap-2">
                    <span className="font-bold text-ink">{r.author}</span>
                    <When at={r.createdAt} now={now} />
                    {r.mine && talk.open ? (
                      <button type="button" disabled={change.isPending} onClick={() => change.mutate(() => api.fixTalk.remove(fix, r.id))} className={LINK}>
                        지우기
                      </button>
                    ) : null}
                  </p>
                  <MarkdownText text={r.body} />
                </li>
              ))}
            </ol>
          ) : null}
          {bot ? (
            <div className={`flex flex-col gap-0.5 rounded px-2.5 py-2 ${bot.done ? "bg-st-healthy-soft" : "bg-st-degraded-soft"}`}>
              <p className="flex flex-wrap items-center gap-2">
                <span className="font-bold text-ink">챗봇</span>
                <span className={`text-xs font-bold ${bot.done ? "text-st-healthy" : "text-st-degraded"}`}>{bot.done ? "반영함" : "반영하지 않음"}</span>
                <span className="text-xs text-ink-3">{`${bot.round}번째 다시 쓰기`}</span>
                <When at={bot.at} now={now} />
              </p>
              {bot.text ? <p className="break-words whitespace-pre-wrap text-ink">{bot.text}</p> : null}
            </div>
          ) : null}
          {talk.open ? (
            replying ? (
              <Composer
                label="답글"
                placeholder="답글"
                hint={HINT}
                autoFocus
                busy={change.isPending}
                error={change.error}
                onCancel={() => setReplying(false)}
                primary={{
                  text: "답글 달기",
                  run: async (body) => {
                    await change.mutateAsync(() => api.fixTalk.comment(fix, { body, parent: root.id }));
                    setReplying(false);
                  },
                }}
              />
            ) : (
              <div className="flex flex-wrap items-center gap-3">
                <button type="button" onClick={() => setReplying(true)} className={LINK}>
                  답글
                </button>
                <button type="button" disabled={change.isPending} onClick={() => change.mutate(() => api.fixTalk.resolve(fix, root.id, !root.resolved))} className={LINK}>
                  {root.resolved ? "다시 열기" : "해결로 표시"}
                </button>
                {root.mine && !replies.length && !bot ? (
                  <button type="button" disabled={change.isPending} onClick={() => change.mutate(() => api.fixTalk.remove(fix, root.id))} className={LINK}>
                    지우기
                  </button>
                ) : null}
              </div>
            )
          ) : null}
          {replying ? null : <Failure error={change.error} />}
        </div>
      )}
    </article>
  );
}

/** 초안의 바뀌는 줄과 그 줄의 댓글, 아래에 논의. PR 을 올린 뒤에는 읽기만 된다. */
export function DraftTalk({ fix, talk, now }: { fix: Fix; talk: FixTalk; now: number }) {
  const [at, setAt] = useState<{ line: number; draft: string } | null>(null);
  const change = useTalkChange();
  const threads = threadsOf(talk);
  const lines = new Map<number, Thread[]>();
  for (const t of threads) {
    if (t.root.line !== undefined) lines.set(t.root.line, [...(lines.get(t.root.line) ?? []), t]);
  }
  return (
    <div className="flex flex-col gap-4">
      {fix.diff ? (
        <DiffLines
          diff={fix.diff}
          path={fix.path}
          onComment={talk.open ? (line) => setAt({ line, draft: talk.draft }) : undefined}
          commentable={canCommentLine}
          below={(line) => {
            const here = lines.get(line);
            const writing = talk.open && at?.line === line;
            if (!here && !writing) return null;
            return (
              <div className="sticky left-0 flex flex-col gap-2 border-y border-line bg-bg px-3 py-2 *:w-full *:max-w-3xl">
                {here?.map((t) => <ThreadCard key={t.root.id} fix={fix.id} thread={t} talk={talk} now={now} />)}
                {writing ? (
                  <Composer
                    key={line}
                    label="줄 댓글"
                    placeholder="이 줄에 남길 의견"
                    hint={HINT}
                    autoFocus
                    busy={change.isPending}
                    error={change.error}
                    onCancel={() => setAt(null)}
                    primary={{
                      text: "댓글 달기",
                      run: async (body) => {
                        await change.mutateAsync(() => api.fixTalk.comment(fix.id, { body, line, draft: at.draft }));
                        setAt(null);
                      },
                    }}
                  />
                ) : null}
              </div>
            );
          }}
        />
      ) : null}
      <Discussion fix={fix} talk={talk} threads={threads} now={now} />
    </div>
  );
}

/** 논의: 줄에 붙지 않은 댓글(전체, 지난 초안의 줄)과 쓰는 칸, 댓글로 다시 쓰기 */
export function Discussion({ fix, talk, threads, now, all = false }: { fix: Fix; talk: FixTalk; threads: Thread[]; now: number; /** 줄에 붙은 것도 여기에 */ all?: boolean }) {
  const change = useTalkChange();
  const loose = threads.filter((t) => all || !fix.diff || t.root.line === undefined);
  const open = threads.filter((t) => !t.root.resolved).length;
  return (
    <section aria-label="논의" className="flex flex-col gap-3">
      <h3 className="flex flex-wrap items-baseline gap-2 text-base font-bold text-ink">
        논의
        <span className="tnum text-xs font-normal text-ink-3">{threads.length ? `댓글 ${threads.length}개 · 안 풀린 것 ${open}개` : "아직 댓글이 없습니다"}</span>
      </h3>
      {loose.length ? (
        <ol className="flex flex-col gap-2">
          {loose.map((t) => (
            <li key={t.root.id}>
              <ThreadCard fix={fix.id} thread={t} talk={talk} now={now} quote />
            </li>
          ))}
        </ol>
      ) : null}
      {talk.open ? (
        <Composer
          label="수정안에 댓글"
          placeholder="수정안 전체에 남길 의견"
          hint={HINT}
          busy={change.isPending}
          error={change.error}
          primary={{ text: "댓글 달기", run: (body) => change.mutateAsync(() => api.fixTalk.comment(fix.id, { body })) }}
        />
      ) : fix.pr ? (
        <p className="text-xs text-ink-3">PR 을 올린 뒤의 의견은 GitHub PR 에 남깁니다. 초안의 댓글은 읽기만 됩니다.</p>
      ) : null}
      {talk.open && talk.manage ? <Rewrite fix={fix} threads={threads} /> : null}
    </section>
  );
}

/** 댓글로 다시 쓰기: 안 풀린 댓글이 골라져 있고, 뺄 것을 빼고 챗봇에게 넘긴다. */
function Rewrite({ fix, threads }: { fix: Fix; threads: Thread[] }) {
  const [changed, setChanged] = useState<ReadonlyMap<number, boolean>>(new Map());
  const [asking, setAsking] = useState(false);
  const action = fix.actions?.find((a) => a.id === REWRITE_ACTION);
  const open = threads.filter((t) => !t.root.resolved);
  if (!action || !open.length) return null;
  const picked = open.filter((t) => changed.get(t.root.id) ?? wantsRewrite(t));
  const over = picked.length > PICK_MAX;
  return (
    <div className="flex flex-col gap-3 rounded-lg border border-line bg-surface px-4 py-3">
      <div className="flex flex-col gap-0.5">
        <h4 className="text-sm font-bold text-ink">댓글로 다시 쓰기</h4>
        <p className="text-sm text-ink-2">고른 댓글과 답글을 챗봇에게 보내 초안을 다시 씁니다. 쓴 사람의 이름은 보내지 않습니다. 검사를 통과하지 못하면 지금 초안을 그대로 둡니다.</p>
      </div>
      <ul aria-label="반영할 댓글" className="flex flex-col gap-1">
        {open.map(({ root, replies }) => (
          <li key={root.id}>
            <label className="flex items-start gap-2 rounded px-1 py-1 text-sm text-ink hover:bg-raised">
              <input
                type="checkbox"
                className="mt-1 accent-accent"
                checked={picked.some((t) => t.root.id === root.id)}
                onChange={(e) => setChanged(new Map(changed).set(root.id, e.target.checked))}
              />
              <span className="min-w-0 flex-1 truncate">
                <InlineText text={root.body} />
              </span>
              <span className="shrink-0 text-xs text-ink-3">{`${root.author}${replies.length ? ` · 답글 ${replies.length}` : ""}`}</span>
            </label>
          </li>
        ))}
      </ul>
      <div className="flex flex-wrap items-center gap-3">
        <button type="button" disabled={!picked.length || over || !!fix.acting} onClick={() => setAsking(true)} className={PRIMARY}>
          {`댓글 ${picked.length}개로 다시 쓰기`}
        </button>
        {over ? <span className="text-xs text-st-degraded">{`한 번에 ${PICK_MAX}개까지 보낼 수 있습니다.`}</span> : null}
      </div>
      {asking ? <ConfirmFix fix={fix} action={action} onClose={() => setAsking(false)} run={() => api.fixTalk.revise(fix.id, picked.map((t) => t.root.id))} /> : null}
    </div>
  );
}

/** 함께 보는 사람: 초대한 사람과 초대·빼기. 초대받은 사람은 자기만 나갈 수 있다. */
export function Members({ fix, talk }: { fix: Fix; talk: FixTalk }) {
  const [adding, setAdding] = useState(false);
  const [q, setQ] = useState("");
  const people = useQuery({ ...fixPeopleQuery(fix.id, q.trim()), enabled: adding && q.trim().length >= 2 });
  const change = useTalkChange();
  const navigate = useNavigate();
  const found = people.data?.items ?? [];
  return (
    <div className="flex flex-col gap-2 text-sm">
      {talk.members.length ? (
        <ul aria-label="초대한 사람" className="flex flex-col gap-1">
          {talk.members.map((m) => (
            <li key={m.id} className="row-new flex items-center gap-2">
              <span className="min-w-0 flex-1 truncate font-semibold text-ink" title={m.by ? `${m.by} 님이 초대` : undefined}>
                {m.name}
              </span>
              {talk.manage || m.me ? (
                <button
                  type="button"
                  aria-label={m.me ? "논의에서 나가기" : `${m.name} 님 빼기`}
                  disabled={change.isPending}
                  onClick={() =>
                    change.mutate(async () => {
                      await api.fixTalk.uninvite(fix.id, m.id);
                      if (m.me && fix.invited && !fix.channel) void navigate("/fixes");
                    })
                  }
                  className={LINK}
                >
                  {m.me ? "나가기" : "빼기"}
                </button>
              ) : null}
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-ink-2">{fix.channelName ? `‘${fix.channelName}’ 채널을 보는 사람이 함께 봅니다.` : "채널을 보는 사람이 함께 봅니다."}</p>
      )}
      {talk.manage && talk.open ? (
        adding ? (
          <div className="unfold flex flex-col gap-2">
            <input
              type="search"
              autoFocus
              aria-label="초대할 사람 찾기"
              placeholder="이름 두 글자 이상"
              maxLength={60}
              value={q}
              onChange={(e) => setQ(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Escape") setAdding(false);
              }}
              className={FIELD}
            />
            {q.trim().length < 2 ? null : people.isError ? (
              <Failure error={people.error} />
            ) : people.isSuccess && !found.length ? (
              <p className="text-xs text-ink-3">초대할 수 있는 사람이 없습니다.</p>
            ) : (
              <ul aria-label="찾은 사람" className="flex flex-col gap-1">
                {found.map((p) => (
                  <li key={p.id} className="flex items-center gap-2">
                    <span className="min-w-0 flex-1 truncate text-ink">{p.name}</span>
                    <button type="button" aria-label={`${p.name} 님 초대`} disabled={change.isPending} onClick={() => change.mutate(() => api.fixTalk.invite(fix.id, p.id))} className={LINK}>
                      초대
                    </button>
                  </li>
                ))}
              </ul>
            )}
            <p className="text-xs text-ink-3">초대받은 사람은 이 수정안만 보고 댓글을 답니다. 채널이나 클러스터 권한은 생기지 않습니다. 메뉴의 수정안에 숫자가 붙고, 메일은 가지 않습니다.</p>
          </div>
        ) : (
          <button type="button" onClick={() => setAdding(true)} className={`${BUTTON} self-start`}>
            사람 초대
          </button>
        )
      ) : null}
      {talk.members.length || adding ? (
        <span className="self-start">
          <CopyTextButton text={`${window.location.origin}${window.location.pathname}`} label="수정안 링크 복사" />
        </span>
      ) : null}
      <Failure error={change.error} />
    </div>
  );
}
