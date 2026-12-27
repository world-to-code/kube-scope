import { PageHead } from "../../components/PageHead";
import { Fragment, useState, type ReactNode } from "react";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { Link, useSearchParams } from "react-router";
import {
  auditSummaryQuery,
  accessAuditQuery,
  accessDirectoryQuery,
  accessMeQuery,
  channelsQuery,
  questionAuditQuery,
} from "../../api/queries";
import type {
  AccessDirectory,
  AccessMe,
  AuditEntry,
  QuestionAudit,
} from "../../api/types";
import { EmptyState, ErrorState, SkeletonRows } from "../../components/States";
import { actionText, hasFeature } from "../../lib/access";
import {
  auditRecipient,
  browserText,
  reasonText,
  resolveName,
} from "../../lib/audit";
import { useNow } from "../../lib/clock";
import { formatFull, parseTime } from "../../lib/time";
import { AuditLog, Details } from "../access/AuditLog";
import { AuditOverview } from "./AuditOverview";
import { Badge, Outcome, When, Who } from "./parts";
import { BUTTON, FIELD, PRIMARY } from "../access/parts";

type Kind =
  | "summary"
  | "questions"
  | "button"
  | "mcp"
  | "access"
  | "session"
  | "resource"
  | "terminal"
  | "channel"
  | "all";

const QUESTIONS = {
  key: "questions" as Kind,
  label: "챗봇 질문",
  hint: "누가 무엇을 물었고, 챗봇이 그걸로 어떤 도구를 불렀고, 얼마가 들고 얼마나 걸렸는지입니다. 한 줄을 누르면 도구 호출이 하나씩 보입니다.",
};
const SUMMARY = {
  key: "summary" as Kind,
  label: "요약",
  hint: "기간 안의 기록을 시간·종류·사람으로 나눠 봅니다. 숫자나 이름을 누르면 그 기록으로 갑니다.",
};
/** 종류마다 요약에서 세는 묶음 (서버의 AuditTypes 이름) */
const KIND_TYPE: Partial<Record<Kind, string>> = {
  questions: "chatbot",
  button: "button",
  mcp: "mcp",
  access: "access",
  session: "session",
  resource: "resource",
  terminal: "terminal",
  channel: "channel",
};
const KINDS: ReadonlyArray<{ key: Kind; label: string; hint: string }> = [
  SUMMARY,
  QUESTIONS,
  {
    key: "button",
    label: "조치 버튼",
    hint: "채널의 챗봇 글에서 누른 승인·조치 버튼입니다. 실제 실행 결과는 챗봇이 그 글을 고쳐 알립니다.",
  },
  {
    key: "mcp",
    label: "MCP 호출",
    hint: "API 토큰으로 KubeScope 의 MCP 도구를 부른 기록입니다. 챗봇이 질문에 답하며 부른 것은 그 질문 번호로 남습니다.",
  },
  {
    key: "access",
    label: "권한 변경",
    hint: "권한을 주고 거둔 것, 사용자·그룹·관리 영역·클러스터를 바꾼 것입니다.",
  },
  {
    key: "session",
    label: "로그인·토큰",
    hint: "로그인, 로그아웃, 비밀번호, API 토큰을 만들고 거둔 기록입니다.",
  },
  {
    key: "resource",
    label: "리소스 접근",
    hint: "ConfigMap 값, 로그, YAML 을 본 것과 리소스를 바꾸거나 터미널을 연 것입니다.",
  },
  {
    key: "terminal",
    label: "터미널",
    hint: "Pod 터미널, kubectl 터미널, 노드 셸을 열고 닫은 것과 그 안에서 친 명령, kubectl 이 보낸 바꾸는 요청입니다.",
  },
  {
    key: "channel",
    label: "채널 관리",
    hint: "채널을 만들고 고치고 지운 것, 알림 연결 토큰입니다.",
  },
  { key: "all", label: "전체", hint: "모든 기록을 한 줄씩 봅니다." },
];

const PERIODS = [
  ["", "전체 기간"],
  ["1", "지난 24시간"],
  ["7", "지난 7일"],
  ["30", "지난 30일"],
] as const;

const TH = "px-3 py-2 text-left text-xs font-bold whitespace-nowrap text-ink-2";
const TD = "px-3 py-2 align-top";

/** 도구 인자: 이름=값 을 줄로 (긴 값은 자른다). */
function Args({ args }: { args: Record<string, unknown> }) {
  const entries = Object.entries(args ?? {});
  if (entries.length === 0) return <span className="text-ink-3">없음</span>;
  return (
    <span className="flex flex-col gap-0.5 font-mono text-xs break-all">
      {entries.map(([k, v]) => {
        const s = typeof v === "string" ? v : JSON.stringify(v);
        return (
          <span
            key={k}
          >{`${k}=${s.length > 160 ? `${s.slice(0, 160)}…` : s}`}</span>
        );
      })}
    </span>
  );
}

type Col = {
  head: string;
  cell: (e: AuditEntry) => ReactNode;
  className?: string;
};

/** 휴대폰에서 줄의 제목이 되는 칸과, 이름을 붙이지 않아도 알아보는 칸 */
const MAIN_HEADS: ReadonlySet<string> = new Set(["한 일", "버튼", "도구"]);
const PLAIN_HEADS: ReadonlySet<string> = new Set([...MAIN_HEADS, "시각", "결과", "사람", "누가", "누른 사람", "부른 주체", "바꾼 사람"]);

function Filters({
  onSubmit,
  outcome = true,
}: {
  onSubmit: (f: { q: string; from: string; outcome: string }) => void;
  outcome?: boolean;
}) {
  const [text, setText] = useState("");
  const [days, setDays] = useState("");
  const [result, setResult] = useState("");
  const submit = (next: { text?: string; days?: string; result?: string }) => {
    const d = next.days ?? days;
    onSubmit({
      q: (next.text ?? text).trim(),
      from: d
        ? new Date(Date.now() - Number(d) * 86_400_000).toISOString()
        : "",
      outcome: next.result ?? result,
    });
  };
  return (
    <form
      role="search"
      className={`grid gap-2 border-b border-line p-4 sm:grid-cols-2 ${outcome ? "lg:grid-cols-[minmax(0,1fr)_130px_140px_auto]" : "lg:grid-cols-[minmax(0,1fr)_140px_auto]"}`}
      onSubmit={(e) => {
        e.preventDefault();
        submit({});
      }}
    >
      <input
        type="search"
        aria-label="감사 기록 검색"
        placeholder="사람, 내용, 대상 검색"
        maxLength={60}
        value={text}
        onChange={(e) => setText(e.target.value)}
        className={FIELD}
      />
      {outcome ? (
        <select
          aria-label="결과"
          value={result}
          onChange={(e) => {
            setResult(e.target.value);
            submit({ result: e.target.value });
          }}
          className={FIELD}
        >
          <option value="">모든 결과</option>
          <option value="allowed">성공</option>
          <option value="denied">거부됨</option>
        </select>
      ) : null}
      <select
        aria-label="기간"
        value={days}
        onChange={(e) => {
          setDays(e.target.value);
          submit({ days: e.target.value });
        }}
        className={FIELD}
      >
        {PERIODS.map(([value, label]) => (
          <option key={value} value={value}>
            {label}
          </option>
        ))}
      </select>
      <button type="submit" className={PRIMARY}>
        검색
      </button>
    </form>
  );
}

function More({
  show,
  busy,
  onMore,
}: {
  show: boolean;
  busy: boolean;
  onMore: () => void;
}) {
  if (!show) return null;
  return (
    <div className="border-t border-line p-3 text-center">
      <button type="button" disabled={busy} onClick={onMore} className={BUTTON}>
        더 보기
      </button>
    </div>
  );
}

/** 종류 하나의 표: 열 제목(thead)이 있고, 한 줄을 누르면 원래의 자세한 기록이 열린다. */
function KindTable({
  type,
  cols,
  me,
  directory,
  initialQuery = "",
  group,
}: {
  type: string;
  cols: Col[];
  me: AccessMe;
  directory: AccessDirectory;
  initialQuery?: string;
  /** 같은 키의 줄을 묶고 묶음 머리 줄을 단다 (터미널은 세션) */
  group?: { key: (e: AuditEntry) => string; head: (items: readonly AuditEntry[]) => ReactNode };
}) {
  const [f, setF] = useState({ q: initialQuery, from: "", outcome: "" });
  const [open, setOpen] = useState<ReadonlySet<number>>(new Set());
  const audit = useInfiniteQuery(
    accessAuditQuery({ q: f.q, type, outcome: f.outcome, from: f.from }),
  );
  const items = audit.data?.pages.flatMap((p) => p.items) ?? [];
  return (
    <>
      <Filters onSubmit={setF} />
      {f.q ? (
        <p className="border-b border-line px-4 py-2 text-sm text-ink-2">{`검색: ${f.q}`}</p>
      ) : null}
      {audit.isPending ? (
        <SkeletonRows />
      ) : audit.isError && !audit.data ? (
        <ErrorState error={audit.error} onRetry={() => void audit.refetch()} />
      ) : items.length === 0 ? (
        <EmptyState
          title="맞는 기록이 없습니다"
          hint="검색어나 기간을 바꿔 보세요."
        />
      ) : (
        <div className="overflow-x-auto" aria-busy={audit.isPlaceholderData}>
          <table className="phone-stack w-full min-w-[760px] text-sm">
            <thead className="border-b border-line bg-raised">
              <tr>
                <th scope="col" className={`${TH} w-8`}>
                  <span className="sr-only">펼치기</span>
                </th>
                {cols.map((c) => (
                  <th
                    key={c.head}
                    scope="col"
                    className={`${TH} ${c.className ?? ""}`}
                  >
                    {c.head}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {items.map((e, i) => {
                const shown = open.has(e.seq);
                const gk = group?.key(e) ?? "";
                const startsGroup = group && gk !== "" && (i === 0 || group.key(items[i - 1] as AuditEntry) !== gk);
                const toggle = () => {
                  const next = new Set(open);
                  if (shown) next.delete(e.seq);
                  else next.add(e.seq);
                  setOpen(next);
                };
                return (
                  <Fragment key={e.seq}>
                    {startsGroup ? (
                      <tr className="border-t border-line-strong bg-raised">
                        <td colSpan={cols.length + 1} className="px-4 py-2">
                          {group.head(items.filter((x) => group.key(x) === gk))}
                        </td>
                      </tr>
                    ) : null}
                    <tr
                      className="cursor-pointer border-t border-line hover:bg-raised"
                      onClick={toggle}
                    >
                      <td className={`${TD} stack-toggle`}>
                        <button
                          type="button"
                          aria-expanded={shown}
                          aria-label={shown ? "자세히 닫기" : "자세히 보기"}
                          onClick={(ev) => (ev.stopPropagation(), toggle())}
                          className="text-ink-2"
                        >
                          <span
                            aria-hidden
                            className={`inline-block transition-transform ${shown ? "rotate-90" : ""}`}
                          >
                            ›
                          </span>
                        </button>
                      </td>
                      {cols.map((c) => (
                        <td
                          key={c.head}
                          data-label={PLAIN_HEADS.has(c.head) ? undefined : c.head}
                          className={`${TD} ${MAIN_HEADS.has(c.head) ? "stack-main" : ""} ${c.className ?? ""}`}
                        >
                          {c.cell(e)}
                        </td>
                      ))}
                    </tr>
                    {shown ? (
                      <tr>
                        <td colSpan={cols.length + 1} className="p-0">
                          <Details
                            e={e}
                            me={me}
                            directory={directory}
                            onNarrow={() => {}}
                          />
                        </td>
                      </tr>
                    ) : null}
                  </Fragment>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      <More
        show={audit.hasNextPage}
        busy={audit.isFetchingNextPage}
        onMore={() => void audit.fetchNextPage()}
      />
    </>
  );
}

const usd = (n: number) =>
  n === 0 ? "$0" : n < 1 ? `$${n.toFixed(4)}` : `$${n.toFixed(2)}`;
const secs = (n: number) =>
  n < 60
    ? `${n.toFixed(n < 10 ? 1 : 0)}초`
    : `${Math.floor(n / 60)}분 ${Math.round(n % 60)}초`;

/** 챗봇이 이 시간 안에 답하지 않으면 "답 없음" 으로 본다 (그 전에는 기다리는 중) */
const ANSWER_WAIT_MS = 10 * 60_000;

/** 질문의 결과: 묻지 못함, 답 기다림·없음, 답함, 실패 등 */
function questionResult(
  q: QuestionAudit,
  now: number,
): { text: string; bad: boolean; plain?: boolean } {
  if (q.outcome === "denied")
    return { text: `묻지 못함 · ${reasonText(q.reason)}`, bad: true };
  const r = q.run;
  // 질문 번호가 없는 것은 실행 내역을 남기기 전(12-04)의 질문이다. 답과 이을 수 없을 뿐 답이 없었던 것은 아니다.
  if (!r && q.question === 0)
    return { text: "예전 기록 (내역 없음)", bad: false, plain: true };
  if (!r && q.answeredAt) return { text: "답함 (내역 없음)", bad: false };
  if (!r)
    return now - Date.parse(q.at) < ANSWER_WAIT_MS
      ? { text: "답 기다리는 중", bad: false, plain: true }
      : { text: "답 없음", bad: true };
  if (r.stoppedBy && r.stoppedBy !== "done")
    return { text: `한도에서 멈춤 (${r.stoppedBy})`, bad: true };
  if (r.result === "error") return { text: "실패", bad: true };
  if (r.result === "budget") return { text: "예산 소진", bad: true };
  return { text: "답함", bad: false };
}

function QuestionDetails({ q }: { q: QuestionAudit }) {
  const r = q.run;
  const answered = q.answeredAt ? parseTime(q.answeredAt) : null;
  return (
    <div className="grid gap-4 border-t border-line bg-raised px-4 py-4">
      <dl className="grid grid-cols-2 gap-x-6 gap-y-2 text-sm sm:grid-cols-4">
        {[
          ["모델", r?.model || "—"],
          ["LLM 호출", r ? `${r.llmCalls}회` : "—"],
          ["도구 호출 (챗봇이 보고)", r ? `${r.toolCalls}회` : "—"],
          ["KubeScope MCP 호출 (직접 셈)", `${q.mcpCalls}회`],
          [
            "권한 밖이라 막은 도구",
            r ? (r.denied.length ? r.denied.join(", ") : "없음") : "—",
          ],
          [
            "멈춘 이유",
            r?.stoppedBy && r.stoppedBy !== "done"
              ? r.stoppedBy
              : "끝까지 답함",
          ],
          ["걸린 시간", r ? secs(r.seconds) : "—"],
          ["답한 시각", answered === null ? "—" : formatFull(answered)],
          ["질문 번호", q.question ? `#${q.question}` : "—"],
        ].map(([k, v]) => (
          <div key={k} className="min-w-0">
            <dt className="text-xs text-ink-3">{k}</dt>
            <dd className="font-semibold break-all text-ink">{v}</dd>
          </div>
        ))}
      </dl>
      <section className="min-w-0">
        <h4 className="mb-1.5 text-sm font-bold text-ink">{`챗봇이 부른 도구 ${r?.tools.length ?? 0}개 (부른 순서)`}</h4>
        {r && r.tools.length > 0 ? (
          <div className="overflow-x-auto rounded-md border border-line bg-surface">
            <table className="phone-stack w-full min-w-[620px] text-sm">
              <thead className="bg-raised">
                <tr>
                  {["순서", "도구", "인자", "결과", "걸린 시간"].map((h) => (
                    <th key={h} scope="col" className={TH}>
                      {h}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {r.tools.map((t, i) => (
                  <tr key={i} className="border-t border-line">
                    <td data-label="순서" className={`${TD} tnum text-ink-3`}>{i + 1}</td>
                    <td
                      className={`${TD} stack-main font-mono text-xs font-semibold text-ink`}
                    >
                      {t.tool}
                    </td>
                    <td className={TD}>
                      <Args args={t.args} />
                    </td>
                    <td className={TD}>
                      <Badge bad={t.status !== "ok"}>
                        {t.status === "ok"
                          ? "성공"
                          : t.status === "denied"
                            ? "권한 밖이라 막음"
                            : "실패"}
                      </Badge>
                    </td>
                    <td className={`${TD} tnum text-ink-2`}>
                      {t.status === "denied" ? "—" : `${t.ms}ms`}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <p className="text-sm text-ink-3">
            {r
              ? "도구를 부르지 않고 답했습니다."
              : "챗봇이 실행 내역을 보내지 않았습니다 (이 기능 전의 질문이거나 답이 오지 않음)."}
          </p>
        )}
      </section>
      <div className="flex flex-wrap gap-2">
        {q.question ? (
          <Link
            to={`/audit?kind=mcp&q=${encodeURIComponent(`chatbot:question/${q.question}`)}`}
            className={BUTTON}
          >
            이 질문으로 부른 MCP 호출 보기
          </Link>
        ) : null}
        {q.channelName ? (
          <Link
            to={`/channels/${encodeURIComponent(q.channel)}`}
            className={BUTTON}
          >
            질문한 채널 열기
          </Link>
        ) : null}
      </div>
    </div>
  );
}

function Questions() {
  const now = useNow();
  const [f, setF] = useState({ q: "", from: "" });
  const [open, setOpen] = useState<ReadonlySet<number>>(new Set());
  const audit = useInfiniteQuery(questionAuditQuery(f));
  const items = audit.data?.pages.flatMap((p) => p.items) ?? [];
  // 다섯 칸: 어디서·무엇을 보던 중인지는 질문 아래 줄, 걸린 시간·모델은 펼침에
  const cols = ["시각", "사람", "질문", "도구 · 비용", "결과"];
  return (
    <>
      <Filters
        outcome={false}
        onSubmit={(v) => setF({ q: v.q, from: v.from })}
      />
      {audit.isPending ? (
        <SkeletonRows />
      ) : audit.isError && !audit.data ? (
        <ErrorState error={audit.error} onRetry={() => void audit.refetch()} />
      ) : items.length === 0 ? (
        <EmptyState
          title="챗봇에게 한 질문이 없습니다"
          hint="검색어나 기간을 바꿔 보세요."
        />
      ) : (
        <div className="overflow-x-auto" aria-busy={audit.isPlaceholderData}>
          <table className="phone-stack w-full min-w-[760px] text-sm">
            <thead className="border-b border-line bg-raised">
              <tr>
                <th scope="col" className={`${TH} w-8`}>
                  <span className="sr-only">펼치기</span>
                </th>
                {cols.map((h) => (
                  <th
                    key={h}
                    scope="col"
                    className={`${TH} ${h === "도구 · 비용" ? "text-right" : h === "시각" ? "w-[170px]" : h === "사람" ? "w-[120px]" : ""}`}
                  >
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {items.map((q) => {
                const shown = open.has(q.seq);
                const toggle = () => {
                  const next = new Set(open);
                  if (shown) next.delete(q.seq);
                  else next.add(q.seq);
                  setOpen(next);
                };
                const res = questionResult(q, now);
                const a = q.about ?? {};
                return (
                  <Fragment key={q.seq}>
                    <tr
                      className="cursor-pointer border-t border-line hover:bg-raised"
                      onClick={toggle}
                    >
                      <td className={`${TD} stack-toggle`}>
                        <button
                          type="button"
                          aria-expanded={shown}
                          aria-label={shown ? "자세히 닫기" : "자세히 보기"}
                          onClick={(ev) => (ev.stopPropagation(), toggle())}
                          className="text-ink-2"
                        >
                          <span
                            aria-hidden
                            className={`inline-block transition-transform ${shown ? "rotate-90" : ""}`}
                          >
                            ›
                          </span>
                        </button>
                      </td>
                      <td className={TD}>
                        <When at={q.at} />
                      </td>
                      <td className={TD}>
                        <Who e={q} />
                      </td>
                      <td className={`${TD} stack-main max-w-[560px]`}>
                        <span className="line-clamp-2 text-ink">{q.text}</span>
                        <span className="mt-0.5 block text-xs break-all text-ink-2">
                          {q.channel === "" ? "기타 알림" : q.channelName ? (q.room ? `${q.channelName} 질문방` : q.channelName) : <span className="text-ink-3">지워진 채널</span>}
                          {a.about_kind ? ` · ${a.about_kind} ${a.about_namespace ? `${a.about_namespace}/` : ""}${a.about_name} 보던 중` : ""}
                        </span>
                      </td>
                      <td className={`${TD} tnum text-right whitespace-nowrap`}>
                        {q.run ? (
                          <>
                            {`${q.run.toolCalls}회 · ${usd(q.run.costUsd)}`}
                            {q.run.denied.length > 0 ? (
                              <span className="ml-1.5 rounded-full bg-st-degraded-soft px-1.5 text-xs font-bold text-st-degraded">{`막음 ${q.run.denied.length}`}</span>
                            ) : null}
                          </>
                        ) : (
                          "—"
                        )}
                      </td>
                      <td className={TD}>
                        <Badge bad={res.bad} plain={res.plain}>
                          {res.text}
                        </Badge>
                      </td>
                    </tr>
                    {shown ? (
                      <tr>
                        <td colSpan={cols.length + 1} className="p-0">
                          <QuestionDetails q={q} />
                        </td>
                      </tr>
                    ) : null}
                  </Fragment>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      <More
        show={audit.hasNextPage}
        busy={audit.isFetchingNextPage}
        onMore={() => void audit.fetchNextPage()}
      />
    </>
  );
}

const BUTTON_LABEL: Record<string, string> = {
  act_restart: "재시작 승인",
  act_rollback: "롤백 승인",
  act_scale: "증설 승인",
  act_reject: "거절",
  sec_delete: "격리 파드 삭제",
  mlops_retrain: "재학습",
  mlops_promote: "모델 승격",
};

/** 터미널 기록이 어디서 열린 것인지: kubectl 은 작업 Pod, 노드 셸은 노드, Pod 터미널은 그 Pod. */
const READ_VERBS = new Set(["get", "list", "watch"]);

/** 세션 길이: 1분 아래는 초, 1시간 아래는 분, 그 위는 시간과 분 */
function span(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s}초`;
  const m = Math.round(s / 60);
  return m < 60 ? `${m}분` : `${Math.floor(m / 60)}시간${m % 60 ? ` ${m % 60}분` : ""}`;
}

/** 터미널 세션 한 묶음의 머리: 누가 · 어디 · 언제부터 언제까지 · 친 명령 · 바꾼 요청. 이 쪽에 받은 기록으로 센다. */
function SessionHead({ items }: { items: readonly AuditEntry[] }) {
  const first = items[items.length - 1];
  const last = items[0];
  if (!first || !last) return null;
  const from = parseTime(first.at);
  const to = parseTime(last.at);
  const commands = items.filter((e) => e.action !== "terminal.api" && typeof e.detail.command === "string").length;
  const writes = items.filter((e) => e.action === "terminal.api" && !READ_VERBS.has(String(e.detail.verb ?? "get"))).length;
  const session = String(first.detail.session ?? "");
  // 노드 셸: 열게 한 승인 (요청을 승인한 사람)
  const approver = items.map((e) => e.detail.approvedBy).find((v): v is string => typeof v === "string" && v !== "");
  return (
    <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1 text-sm">
      <strong className="text-ink">{`${first.actorNow || first.actor} · ${terminalWhere(first)}`}</strong>
      {approver ? <span className="text-ink-2">{`승인 ${approver}`}</span> : null}
      <span className="tnum text-ink-2">
        {from === null || to === null ? "—" : `${formatFull(from)} ~ ${formatFull(to).slice(-8)} · ${span(to - from)}`}
      </span>
      <span className="text-ink-2">{`친 명령 ${commands}`}</span>
      <span className={writes > 0 ? "font-semibold text-st-degraded" : "text-ink-2"}>{`바꾼 요청 ${writes}`}</span>
      <Link to={`/audit?kind=all&session=${encodeURIComponent(session)}`} className="ml-auto text-xs font-semibold text-accent hover:underline">
        세션 기록 전체
      </Link>
    </div>
  );
}

const SESSION_GROUP = { key: (e: AuditEntry) => (typeof e.detail.session === "string" ? e.detail.session : ""), head: (items: readonly AuditEntry[]) => <SessionHead items={items} /> };

function terminalWhere(e: AuditEntry): string {
  if (e.action.startsWith("terminal."))
    return e.action === "terminal.api" ? `kubectl → ${e.target}` : "kubectl";
  if (e.action.startsWith("node.shell")) return `노드 ${e.target}`;
  return e.target;
}

function useCols(kind: Kind, me: AccessMe, directory: AccessDirectory): Col[] {
  const channels = useQuery({ ...channelsQuery(), retry: false });
  const channelName = (id: string) =>
    id === "" || id === "unsorted"
      ? "기타 알림"
      : (channels.data?.items.find((c) => c.id === id)?.name ?? "지워진 채널");
  const str = (e: AuditEntry, k: string) =>
    typeof e.detail[k] === "string" ? (e.detail[k] as string) : "";
  const time: Col = {
    head: "시각",
    cell: (e) => <When at={e.at} />,
    className: "w-[170px]",
  };
  const who = (head: string): Col => ({ head, cell: (e) => <Who e={e} /> });
  const act: Col = {
    head: "한 일",
    cell: (e) => actionText(e.action, me.catalog),
  };
  const result: Col = { head: "결과", cell: (e) => <Outcome e={e} /> };
  switch (kind) {
    case "button":
      return [
        time,
        who("누른 사람"),
        {
          head: "버튼",
          cell: (e) => (
            <span className="font-semibold">
              {BUTTON_LABEL[str(e, "action").split(":")[0] ?? ""] ??
                str(e, "action")}
            </span>
          ),
        },
        {
          head: "버튼 값",
          cell: (e) => (
            <span className="font-mono text-xs break-all text-ink-2">
              {str(e, "action")}
            </span>
          ),
        },
        { head: "채널", cell: (e) => channelName(e.target) },
        {
          head: "챗봇 글",
          cell: (e) =>
            typeof e.detail.message === "number" ? `#${e.detail.message}` : "—",
        },
        result,
      ];
    case "mcp":
      return [
        time,
        who("부른 주체"),
        {
          head: "도구",
          cell: (e) => (
            <span className="font-mono text-xs font-semibold">{e.target}</span>
          ),
        },
        { head: "인자", cell: (e) => <Args args={e.detail} /> },
        result,
      ];
    case "access":
      return [
        time,
        who("바꾼 사람"),
        act,
        {
          head: "대상",
          cell: (e) => {
            const id = auditRecipient(e) || e.target;
            const t = id ? resolveName(e, directory, id) : null;
            const user =
              e.action.startsWith("group.member.") &&
              typeof e.detail.user === "string"
                ? resolveName(e, directory, e.detail.user)
                : null;
            const label = t ? t.name || t.id : "—";
            return (
              <span className="break-all">
                {user ? `${user.name || user.id} → ${label}` : label}
              </span>
            );
          },
        },
        result,
      ];
    case "session":
      return [
        time,
        who("사람"),
        act,
        {
          head: "IP 주소",
          cell: (e) => <span className="tnum">{e.client?.ip ?? "—"}</span>,
        },
        {
          head: "브라우저",
          cell: (e) =>
            e.client?.agent ? (
              <span title={e.client.agent}>{browserText(e.client.agent)}</span>
            ) : (
              "—"
            ),
        },
        result,
      ];
    case "resource":
      return [
        time,
        who("사람"),
        act,
        {
          head: "대상",
          cell: (e) => (
            <span className="break-all">
              {str(e, "kind") ? (
                <span className="font-semibold">{`${str(e, "kind")} `}</span>
              ) : null}
              {e.target}
              {str(e, "key") ? (
                <span className="font-mono text-xs text-ink-2">{` · 키 ${str(e, "key")}`}</span>
              ) : null}
              {e.action.endsWith(".command") && str(e, "command") ? (
                <code className="mt-0.5 block font-mono text-xs text-ink-2">
                  {str(e, "command")}
                </code>
              ) : null}
            </span>
          ),
        },
        result,
      ];
    case "terminal":
      return [
        time,
        who("사람"),
        {
          head: "어디",
          cell: (e) => <span className="break-all">{terminalWhere(e)}</span>,
        },
        {
          head: "한 일",
          cell: (e) => (
            <span className="break-all">
              <span className="font-semibold">
                {actionText(e.action, me.catalog)}
              </span>
              {str(e, "command") ? (
                <code className="mt-0.5 block font-mono text-xs text-ink-2">
                  {str(e, "command")}
                </code>
              ) : null}
              {e.action === "terminal.api" && str(e, "path") ? (
                <code className="mt-0.5 block font-mono text-xs text-ink-2">{`${str(e, "method")} ${str(e, "path")}`}</code>
              ) : null}
            </span>
          ),
        },
        result,
      ];
    case "channel":
      return [
        time,
        who("사람"),
        act,
        { head: "채널", cell: (e) => str(e, "name") || channelName(e.target) },
        result,
      ];
    default:
      return [];
  }
}

function KindView({
  kind,
  me,
  directory,
  q,
}: {
  kind: Exclude<Kind, "questions" | "all" | "summary">;
  me: AccessMe;
  directory: AccessDirectory;
  q: string;
}) {
  const cols = useCols(kind, me, directory);
  return (
    <KindTable
      key={`${kind}:${q}`}
      type={kind}
      cols={cols}
      me={me}
      directory={directory}
      initialQuery={q}
      {...(kind === "terminal" ? { group: SESSION_GROUP } : {})}
    />
  );
}

const SPANS = [
  ["1", "24시간"],
  ["7", "7일"],
  ["30", "30일"],
] as const;

/** 감사 기록: 요약과, 종류마다 알맞은 열로 나눈 표 (최고 관리자). */
export default function AuditPage() {
  const me = useQuery(accessMeQuery());
  const directory = useQuery(accessDirectoryQuery());
  const [params, setParams] = useSearchParams();
  // 요약과 분류는 감사 기록 보기, 챗봇 질문은 따로 준 권한으로 연다
  const logs = hasFeature(me.data, "audit.view");
  const chats = hasFeature(me.data, "audit.questions.view");
  const kinds = KINDS.filter((k) => (k.key === "questions" ? chats : logs));
  const info = kinds.find((k) => k.key === params.get("kind")) ?? kinds[0] ?? SUMMARY;
  const kind = info.key;
  const q = params.get("q") ?? "";
  const span = SPANS.find(([v]) => v === params.get("days"))?.[0] ?? "7";
  // 분 단위로 맞춰 같은 기간이면 같은 요청이 되게
  const [minute] = useState(() => Math.floor(Date.now() / 60_000) * 60_000);
  const from = new Date(minute - Number(span) * 86_400_000).toISOString();
  const summary = useQuery({ ...auditSummaryQuery(from), enabled: logs });
  if (me.isError)
    return <ErrorState error={me.error} onRetry={() => void me.refetch()} />;
  if (me.data && kinds.length === 0)
    return (
      <EmptyState
        title="감사 기록을 볼 권한이 없습니다"
        hint="권한을 주는 관리자에게 감사 기록 보기 권한을 요청하세요."
      />
    );
  const go = (next: Kind) =>
    setParams((prev) => {
      const p = new URLSearchParams(prev);
      p.set("kind", next);
      p.delete("q");
      p.delete("actor");
      p.delete("session");
      return p;
    });
  const countOf = (k: Kind) => {
    const s = summary.data;
    if (!s) return null;
    if (k === "all") return { total: s.total, denied: s.denied };
    const t = KIND_TYPE[k];
    return t ? (s.types.find((x) => x.key === t) ?? null) : null;
  };
  const spanLabel = `지난 ${SPANS.find(([v]) => v === span)?.[1] ?? ""}`;

  return (
    <div className="flex h-full min-h-0 flex-col">
      <PageHead
        title="감사 기록"
        note={`KubeScope 에서 누가 무엇을 했는지 · 왼쪽 숫자는 ${spanLabel}`}
        actions={
          <div role="radiogroup" aria-label="기간" className="flex gap-1">
            {SPANS.map(([v, text]) => (
              <button
                key={v}
                type="button"
                role="radio"
                aria-checked={span === v}
                onClick={() =>
                  setParams((prev) => {
                    const p = new URLSearchParams(prev);
                    p.set("days", v);
                    return p;
                  })
                }
                className={`h-8 rounded-full border px-3 text-sm font-semibold ${span === v ? "border-ink bg-ink text-surface" : "border-line-strong bg-surface text-ink-2 hover:text-ink"}`}
              >
                {text}
              </button>
            ))}
          </div>
        }
      />
    <div className="min-h-0 flex-1 overflow-y-auto">
      <div className="flex flex-col gap-4 p-4 sm:p-6">

        <div className="grid grid-cols-[minmax(0,1fr)] gap-4 lg:grid-cols-[220px_minmax(0,1fr)]">
          <nav aria-label="감사 기록 분류" className="lg:sticky lg:top-0 lg:self-start">
            <div
              role="tablist"
              aria-label="감사 기록 종류"
              aria-orientation="vertical"
              className="flex gap-1 overflow-x-auto rounded-lg border border-line bg-surface p-1.5 lg:flex-col lg:overflow-visible"
            >
              {kinds.map((k, i) => {
                const c = countOf(k.key);
                const on = kind === k.key;
                return (
                  <Fragment key={k.key}>
                    {(i === 1 && logs) || k.key === "all" ? <span aria-hidden className="mx-2 hidden border-t border-line lg:my-1 lg:block" /> : null}
                    <button
                      type="button"
                      role="tab"
                      aria-selected={on}
                      aria-label={k.label}
                      onClick={() => go(k.key)}
                      className={`flex shrink-0 items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-sm whitespace-nowrap ${on ? "bg-raised font-bold text-ink" : "text-ink-2 hover:bg-raised hover:text-ink"}`}
                    >
                      <span className="flex-1">{k.label}</span>
                      {c ? (
                        <span className="tnum text-xs text-ink-3">
                          {c.denied > 0 ? <span className="mr-1.5 text-st-error">{c.denied}</span> : null}
                          {c.total}
                        </span>
                      ) : null}
                    </button>
                  </Fragment>
                );
              })}
            </div>
            <p className="mt-2 hidden px-1 text-xs text-ink-3 lg:block">
              붉은 숫자는 거부된 기록입니다.
            </p>
          </nav>

          <div className="flex min-w-0 flex-col gap-3">
            <p className="text-sm text-ink-2">{info.hint}</p>
            {directory.isError && !directory.data ? (
              <ErrorState error={directory.error} onRetry={() => void directory.refetch()} />
            ) : !me.data || !directory.data ? (
              <SkeletonRows />
            ) : kind === "summary" ? (
              summary.isError && !summary.data ? (
                <ErrorState error={summary.error} onRetry={() => void summary.refetch()} />
              ) : !summary.data ? (
                <SkeletonRows />
              ) : (
                <AuditOverview
                  s={summary.data}
                  kinds={kinds.map((k) => ({ key: k.key, label: k.label, type: KIND_TYPE[k.key] }))}
                  me={me.data}
                  directory={directory.data}
                  periodLabel={spanLabel}
                />
              )
            ) : (
              <section
                aria-label={info.label}
                className="overflow-hidden rounded-lg border border-line bg-surface"
              >
                {kind === "questions" ? (
                  <Questions />
                ) : kind === "all" ? (
                  <AuditLog me={me.data} directory={directory.data} />
                ) : (
                  <KindView
                    kind={kind}
                    me={me.data}
                    directory={directory.data}
                    q={q}
                  />
                )}
              </section>
            )}
          </div>
        </div>
      </div>
    </div>
    </div>
  );
}
