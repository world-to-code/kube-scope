import { useNow } from "../../lib/clock";
import { HourBars, hourBuckets } from "../explorer/FeedGroup";
import { Fragment, useState, type ReactNode } from "react";
import {
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { Link, useSearchParams } from "react-router";
import { findLink } from "../../lib/recordLinks";
import { api } from "../../api/client";
import {
  accessMeQuery,
  siemAlertQuery,
  siemAlertsQuery,
  siemEventsQuery,
  siemRulesQuery,
  siemSummaryQuery,
} from "../../api/queries";
import type {
  SIEMAlert,
  SIEMEventFilter,
  SIEMRule,
  SIEMSeverity,
  SIEMEvent,
} from "../../api/types";
import { EmptyState, ErrorState, SkeletonRows } from "../../components/States";
import { formatFull, parseTime } from "../../lib/time";
import { BUTTON, FIELD, PRIMARY } from "../access/parts";
import { SummaryCards, type SummaryItem } from "../../components/SummaryCards";
import { AlertsIcon, EventsIcon, RulesIcon } from "../../components/icons";

type View = "alerts" | "events" | "rules";

const ALERTS = {
  key: "alerts" as View,
  label: "경보",
  hint: "규칙에 걸린 것입니다. 같은 규칙과 같은 대상은 한 경보로 묶이고, 확인하고 닫을 때까지 남습니다.",
};
const VIEW_ICON: Record<View, typeof AlertsIcon> = { alerts: AlertsIcon, events: EventsIcon, rules: RulesIcon };
const VIEWS: ReadonlyArray<{ key: View; label: string; hint: string }> = [
  ALERTS,
  {
    key: "events",
    label: "이벤트",
    hint: "KubeScope 감사 기록, API 서버 감사, 쿠버네티스 Warning 이벤트를 한 형식으로 모은 것입니다.",
  },
  {
    key: "rules",
    label: "규칙",
    hint: "경보를 만드는 규칙입니다. 끈 규칙은 돌지 않고, 다시 켜면 그때부터 봅니다.",
  },
];

const SEVERITY_TEXT: Record<SIEMSeverity, string> = {
  info: "정보",
  low: "낮음",
  medium: "보통",
  high: "높음",
  critical: "심각",
};
const SEVERITY_TONE: Record<SIEMSeverity, string> = {
  info: "bg-st-unknown-soft text-ink-2",
  low: "bg-st-unknown-soft text-ink",
  medium: "bg-st-degraded-soft text-st-degraded",
  high: "bg-st-error-soft text-st-error",
  critical: "bg-st-error text-surface",
};
const STATUS_TEXT: Record<SIEMAlert["status"], string> = {
  open: "열림",
  ack: "확인함",
  closed: "닫음",
};
const SOURCE_TEXT: Record<string, string> = {
  kubescope: "KubeScope",
  "k8s-audit": "API 서버 감사",
  "k8s-event": "쿠버네티스 이벤트",
};
const CATEGORY_TEXT: Record<string, string> = {
  auth: "로그인",
  access: "권한",
  read: "민감한 읽기",
  change: "바꿈",
  exec: "터미널·셸",
  runtime: "런타임",
};
const OUTCOME_TEXT: Record<string, string> = {
  allowed: "허용",
  denied: "거부",
  failed: "실패",
};
const ACTOR_KIND_TEXT: Record<string, string> = {
  user: "사람",
  serviceaccount: "서비스 계정",
  system: "시스템",
  chatbot: "챗봇",
};
const SEVERITY_SET = new Set(["info", "low", "medium", "high", "critical"]);
const OUTCOME_SET = new Set(["allowed", "denied", "failed"]);

const PERIODS = [
  ["", "전체 기간"],
  ["1", "지난 24시간"],
  ["7", "지난 7일"],
  ["30", "지난 30일"],
] as const;

const TH = "px-3 py-2 text-left text-xs font-bold whitespace-nowrap text-ink-2";
const TD = "px-3 py-2 align-top";

function When({ at }: { at: string }) {
  const t = parseTime(at);
  return (
    <span className="tnum whitespace-nowrap text-ink-2">
      {t === null ? at : formatFull(t)}
    </span>
  );
}

function Pill({ tone, children }: { tone: string; children: ReactNode }) {
  return (
    <span
      className={`inline-block rounded-full px-2 py-px text-xs font-bold whitespace-nowrap ${tone}`}
    >
      {children}
    </span>
  );
}

function SeverityBadge({ s }: { s: SIEMSeverity }) {
  return (
    <Pill tone={SEVERITY_TONE[s] ?? SEVERITY_TONE.info}>
      {SEVERITY_TEXT[s] ?? s}
    </Pill>
  );
}

function SeveritySelect({
  value,
  onChange,
  label,
}: {
  value: string;
  onChange: (v: string) => void;
  label: string;
}) {
  return (
    <select
      aria-label={label}
      className={FIELD}
      value={value}
      onChange={(e) => onChange(e.target.value)}
    >
      <option value="">모든 심각도</option>
      {(["low", "medium", "high", "critical"] as const).map((s) => (
        <option key={s} value={s}>{`${SEVERITY_TEXT[s]} 이상`}</option>
      ))}
    </select>
  );
}

/** 고르는 값이 몇 개뿐인 조건은 알약 단추로 늘어놓는다 (한 번에 하나) */
function Chips({ label, value, onChange, options }: { label: string; value: string; onChange: (v: string) => void; options: ReadonlyArray<readonly [string, string]> }) {
  return (
    <div role="radiogroup" aria-label={label} className="flex flex-wrap items-center gap-1.5">
      {options.map(([v, text]) => (
        <button
          key={v || "all"}
          type="button"
          role="radio"
          aria-checked={value === v}
          onClick={() => onChange(v)}
          className={`h-8 rounded-full border px-3 text-sm font-semibold ${value === v ? "border-ink bg-ink text-surface" : "border-line-strong bg-surface text-ink-2 hover:text-ink"}`}
        >
          {text}
        </button>
      ))}
    </div>
  );
}

function target(e: SIEMEvent): string {
  if (e.node && !e.name) return `노드 ${e.node}`;
  const where = [e.namespace, e.kind, e.name].filter(Boolean).join(" / ");
  return where || (e.node ? `노드 ${e.node}` : "—");
}

function command(e: SIEMEvent): string {
  return typeof e.detail.command === "string" ? e.detail.command : "";
}

// ── 경보 ─────────────────────────────────────────────────────────────────────

function AlertDetail({ id }: { id: number }) {
  const qc = useQueryClient();
  const detail = useQuery(siemAlertQuery(id));
  const [note, setNote] = useState<string | null>(null);
  const change = useMutation({
    mutationFn: (status: SIEMAlert["status"]) =>
      api.setSiemAlert(id, {
        status,
        note: note ?? detail.data?.alert.note ?? "",
      }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ["siem"] }),
  });
  if (detail.isPending) return <SkeletonRows />;
  if (detail.isError)
    return (
      <ErrorState error={detail.error} onRetry={() => void detail.refetch()} />
    );
  const { alert, events } = detail.data;
  return (
    <div className="flex flex-col gap-3 p-4">
      <section aria-label="근거 이벤트">
        <h4 className="mb-1.5 text-sm font-bold text-ink">근거 이벤트</h4>
        <p className="mb-1.5 text-xs text-ink-2">
          처음 <When at={alert.firstAt} /> · 마지막 <When at={alert.lastAt} /> · {alert.count}번
        </p>
        {events.length === 0 ? (
          <p className="text-sm text-ink-2">
            보존 기간이 지나 근거 이벤트가 지워졌습니다.
          </p>
        ) : (
          <ol className="flex flex-col gap-1 border-l-2 border-line pl-3 text-sm">
            {events.map((e) => (
              <li key={e.seq} className="flex flex-wrap items-baseline gap-x-2">
                <When at={e.at} />
                <strong className="text-ink">{e.actor || "—"}</strong>
                <span className="break-all text-ink">{e.summary}</span>
                {e.kind && e.name ? (
                  <Link to={findLink({ kind: e.kind, namespace: e.namespace ?? "", name: e.name })} className="text-xs text-accent hover:underline">
                    {target(e)}
                  </Link>
                ) : null}
                {command(e) ? (
                  <code className="font-mono text-xs break-all text-ink-2">
                    {command(e)}
                  </code>
                ) : null}
                <span
                  className={
                    e.outcome === "allowed"
                      ? "text-ink-3"
                      : "font-semibold text-st-error"
                  }
                >
                  {OUTCOME_TEXT[e.outcome] ?? e.outcome}
                </span>
              </li>
            ))}
          </ol>
        )}
      </section>
      {alert.handledBy ? (
        <p className="text-sm text-ink-2">
          {`${alert.handledBy} 이(가) ${STATUS_TEXT[alert.status]} 상태로 바꿈`}
          {alert.handledAt ? (
            <>
              {" "}
              · <When at={alert.handledAt} />
            </>
          ) : null}
        </p>
      ) : null}
      {alert.status === "closed" ? (
        alert.note ? (
          <p className="text-sm whitespace-pre-wrap text-ink">{`처리 메모: ${alert.note}`}</p>
        ) : null
      ) : (
        <>
          <label className="flex flex-col gap-1 text-sm font-semibold text-ink">
            처리 메모
            <textarea
              className={`${FIELD} h-20 py-1.5`}
              maxLength={2000}
              value={note ?? alert.note ?? ""}
              onChange={(e) => setNote(e.target.value)}
              placeholder="무엇을 확인했고 어떻게 처리했는지"
            />
          </label>
          <div className="flex flex-wrap gap-2">
            {alert.status === "open" ? (
              <button
                type="button"
                className={BUTTON}
                disabled={change.isPending}
                onClick={() => change.mutate("ack")}
              >
                확인함
              </button>
            ) : (
              <button
                type="button"
                className={BUTTON}
                disabled={change.isPending}
                onClick={() => change.mutate("open")}
              >
                다시 열기
              </button>
            )}
            <button
              type="button"
              className={PRIMARY}
              disabled={change.isPending}
              onClick={() => change.mutate("closed")}
            >
              닫기
            </button>
          </div>
          {change.isError ? (
            <p role="alert" className="text-sm text-st-error">
              {change.error instanceof Error
                ? change.error.message
                : "바꾸지 못했습니다"}
            </p>
          ) : null}
        </>
      )}
    </div>
  );
}

function Alerts() {
  const [params, setParams] = useSearchParams();
  const linked = Number(params.get("alert") ?? "") || 0;
  const [f, setF] = useState({
    status: linked ? "" : "active",
    severity: SEVERITY_SET.has(params.get("severity") ?? "") ? (params.get("severity") ?? "") : "",
  });
  const [open, setOpen] = useState<ReadonlySet<number>>(
    new Set(linked ? [linked] : []),
  );
  const alerts = useInfiniteQuery(siemAlertsQuery(f));
  const items = alerts.data?.pages.flatMap((p) => p.items) ?? [];
  const toggle = (id: number) => {
    const next = new Set(open);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    setOpen(next);
    if (id === linked && !next.has(id))
      setParams((prev) => {
        const p = new URLSearchParams(prev);
        p.delete("alert");
        return p;
      });
  };
  return (
    <>
      <div className="flex flex-wrap items-center gap-x-5 gap-y-2 border-b border-line p-4">
        <Chips
          label="경보 상태"
          value={f.status}
          onChange={(v) => setF({ ...f, status: v })}
          options={[
            ["active", "처리 중"],
            ["open", "열림"],
            ["ack", "확인함"],
            ["closed", "닫음"],
            ["", "전체"],
          ]}
        />
        <Chips
          label="경보 심각도"
          value={f.severity}
          onChange={(v) => setF({ ...f, severity: v })}
          options={[["", "모든 심각도"], ...(["low", "medium", "high", "critical"] as const).map((v): [string, string] => [v, `${SEVERITY_TEXT[v]} 이상`])]}
        />
      </div>
      {alerts.isPending ? (
        <SkeletonRows />
      ) : alerts.isError && !alerts.data ? (
        <ErrorState
          error={alerts.error}
          onRetry={() => void alerts.refetch()}
        />
      ) : items.length === 0 ? (
        <EmptyState
          title="맞는 경보가 없습니다"
          hint="상태나 심각도를 바꿔 보세요."
        />
      ) : (
        <div className="overflow-x-auto" aria-busy={alerts.isPlaceholderData}>
          <table className="w-full min-w-[860px] text-sm">
            <thead className="border-b border-line bg-raised">
              <tr>
                <th scope="col" className={`${TH} w-8`}>
                  <span className="sr-only">펼치기</span>
                </th>
                {["심각도", "경보", "마지막", "횟수", "상태"].map(
                  (h) => (
                    <th
                      key={h}
                      scope="col"
                      className={`${TH} ${h === "횟수" ? "text-right" : ""}`}
                    >
                      {h}
                    </th>
                  ),
                )}
              </tr>
            </thead>
            <tbody>
              {items.map((a) => {
                const shown = open.has(a.id);
                return (
                  <Fragment key={a.id}>
                    <tr
                      className={`border-b border-line ${shown ? "bg-raised" : "hover:bg-raised"}`}
                    >
                      <td className={TD}>
                        <button
                          type="button"
                          aria-expanded={shown}
                          aria-label="자세히 보기"
                          onClick={() => toggle(a.id)}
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
                        <SeverityBadge s={a.severity} />
                      </td>
                      <td
                        className={`${TD} cursor-pointer`}
                        onClick={() => toggle(a.id)}
                      >
                        <span className="font-semibold break-all text-ink">
                          {a.title}
                        </span>
                        {a.actor || a.namespace ? (
                          <span className="block text-xs break-all text-ink-2">{[a.actor, a.namespace ? `네임스페이스 ${a.namespace}` : ""].filter(Boolean).join(" · ")}</span>
                        ) : null}
                      </td>
                      <td className={TD}>
                        <When at={a.lastAt} />
                      </td>
                      <td className={`${TD} tnum text-right`}>{a.count}</td>
                      <td className={TD}>
                        <Pill
                          tone={
                            a.status === "open"
                              ? "bg-accent-soft text-accent"
                              : "bg-raised text-ink-2"
                          }
                        >
                          {STATUS_TEXT[a.status]}
                        </Pill>
                      </td>
                    </tr>
                    {shown ? (
                      <tr className="border-b border-line">
                        <td colSpan={6}>
                          <AlertDetail id={a.id} />
                        </td>
                      </tr>
                    ) : null}
                  </Fragment>
                );
              })}
              {linked &&
              !items.some((a) => a.id === linked) &&
              open.has(linked) ? (
                <tr className="border-b border-line">
                  <td colSpan={6}>
                    <p className="px-4 pt-3 text-sm font-semibold text-ink">{`링크로 연 경보 #${linked}`}</p>
                    <AlertDetail id={linked} />
                  </td>
                </tr>
              ) : null}
            </tbody>
          </table>
          {alerts.hasNextPage ? (
            <div className="border-t border-line p-3 text-center">
              <button
                type="button"
                className={BUTTON}
                disabled={alerts.isFetchingNextPage}
                onClick={() => void alerts.fetchNextPage()}
              >
                더 보기
              </button>
            </div>
          ) : null}
        </div>
      )}
    </>
  );
}

// ── 이벤트 ───────────────────────────────────────────────────────────────────

const EMPTY_EVENTS: SIEMEventFilter = {
  q: "",
  actor: "",
  namespace: "",
  source: "",
  category: "",
  outcome: "",
  severity: "",
  from: "",
};

/** 주소로 시작 거르기를 받는다 (첫 줄 숫자 카드가 쓴다): outcome, days */
function linkedEvents(params: URLSearchParams) {
  const outcome = params.get("outcome") ?? "";
  const days = params.get("days") ?? "";
  const form = {
    ...EMPTY_EVENTS,
    outcome: OUTCOME_SET.has(outcome) ? outcome : "",
    days: PERIODS.some(([k]) => k === days) ? days : "",
  };
  const { days: d, ...rest } = form;
  return {
    form,
    filter: { ...rest, from: d ? new Date(Date.now() - Number(d) * 86_400_000).toISOString() : "" },
  };
}

function Events() {
  const [params] = useSearchParams();
  const [start] = useState(() => linkedEvents(params));
  const [form, setForm] = useState(start.form);
  const [f, setF] = useState<SIEMEventFilter>(start.filter);
  const events = useInfiniteQuery(siemEventsQuery(f));
  const items = events.data?.pages.flatMap((p) => p.items) ?? [];
  const now = useNow();
  const set = (k: keyof typeof form) => (e: { target: { value: string } }) =>
    setForm({ ...form, [k]: e.target.value });
  const apply = (next: typeof form) => {
    setForm(next);
    const { days, ...rest } = next;
    setF({
      ...rest,
      q: rest.q.trim(),
      actor: rest.actor.trim(),
      namespace: rest.namespace.trim(),
      from: days ? new Date(Date.now() - Number(days) * 86_400_000).toISOString() : "",
    });
  };
  const more = [f.actor, f.namespace, f.source, f.outcome, f.severity].filter(Boolean).length;
  return (
    <>
      {/* 자주 쓰는 거르개(분류·기간)만 밖에, 나머지는 "거르개 더" 안에 */}
      <form
        role="search"
        className="flex flex-col gap-3 border-b border-line p-4"
        onSubmit={(e) => {
          e.preventDefault();
          apply(form);
        }}
      >
        <div className="flex flex-wrap items-center gap-2">
          <input
            type="search"
            aria-label="검색어"
            placeholder="검색어 (명령, 이름, IP)"
            className={`${FIELD} min-w-[220px] flex-1`}
            value={form.q}
            onChange={set("q")}
          />
          <select
            aria-label="기간"
            className={`${FIELD} w-auto`}
            value={form.days}
            onChange={(e) => apply({ ...form, days: e.target.value })}
          >
            {PERIODS.map(([k, v]) => (
              <option key={k} value={k}>
                {v}
              </option>
            ))}
          </select>
          <button type="submit" className={PRIMARY}>
            찾기
          </button>
        </div>
        <Chips
          label="분류"
          value={form.category}
          onChange={(v) => apply({ ...form, category: v })}
          options={[["", "모든 분류"], ...Object.entries(CATEGORY_TEXT)]}
        />
        <details open={more > 0 || undefined} className="group">
          <summary className="w-fit cursor-pointer text-sm font-semibold text-ink-2 hover:text-ink">
            거르개 더{more ? ` · ${more}개 고름` : ""}
          </summary>
          <div className="mt-2 grid gap-2 sm:grid-cols-2 lg:grid-cols-5">
            <input
              aria-label="사람"
              placeholder="사람 (아이디나 계정)"
              className={FIELD}
              value={form.actor}
              onChange={set("actor")}
            />
            <input
              aria-label="네임스페이스"
              placeholder="네임스페이스"
              className={FIELD}
              value={form.namespace}
              onChange={set("namespace")}
            />
            <select
              aria-label="원천"
              className={FIELD}
              value={form.source}
              onChange={set("source")}
            >
              <option value="">모든 원천</option>
              {Object.entries(SOURCE_TEXT).map(([k, v]) => (
                <option key={k} value={k}>
                  {v}
                </option>
              ))}
            </select>
            <select
              aria-label="결과"
              className={FIELD}
              value={form.outcome}
              onChange={set("outcome")}
            >
              <option value="">모든 결과</option>
              {Object.entries(OUTCOME_TEXT).map(([k, v]) => (
                <option key={k} value={k}>
                  {v}
                </option>
              ))}
            </select>
            <SeveritySelect
              label="심각도"
              value={form.severity}
              onChange={(v) => setForm({ ...form, severity: v })}
            />
          </div>
        </details>
      </form>
      {events.isPending ? (
        <SkeletonRows />
      ) : events.isError && !events.data ? (
        <ErrorState
          error={events.error}
          onRetry={() => void events.refetch()}
        />
      ) : items.length === 0 ? (
        <EmptyState
          title="맞는 이벤트가 없습니다"
          hint="조건이나 기간을 바꿔 보세요."
        />
      ) : (
        <div className="overflow-x-auto" aria-busy={events.isPlaceholderData}>
          {/* 고른 거르개의 시간별 수 (불러온 것에서 셈). 높음 이상·거부는 빨강 */}
          <div className="border-b border-line px-4 py-3">
            <HourBars
              label="시간마다 보안 이벤트 수"
              refTime={now}
              buckets={hourBuckets(
                items,
                (e) => ({
                  ts: parseTime(e.at) ?? 0,
                  tone: e.severity === "critical" || e.severity === "high" ? "error" : e.outcome === "denied" || e.outcome === "failed" ? "degraded" : "quiet",
                }),
                now,
              )}
            />
          </div>
          <table className="w-full min-w-[1000px] text-sm">
            <thead className="border-b border-line bg-raised">
              <tr>
                {[
                  "시각",
                  "심각도",
                  "분류",
                  "누가",
                  "대상",
                  "한 일",
                  "결과",
                ].map((h) => (
                  <th key={h} scope="col" className={TH}>
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {items.map((e) => (
                <tr
                  key={e.seq}
                  className="border-b border-line hover:bg-raised"
                >
                  <td className={`${TD} w-[170px]`}>
                    <When at={e.at} />
                  </td>
                  <td className={TD}>
                    <SeverityBadge s={e.severity} />
                  </td>
                  <td className={`${TD} whitespace-nowrap`}>
                    {CATEGORY_TEXT[e.category] ?? e.category}
                    <span className="block text-xs text-ink-3">
                      {SOURCE_TEXT[e.source] ?? e.source}
                    </span>
                  </td>
                  <td className={TD}>
                    <span className="font-semibold break-all text-ink">
                      {e.actor || "—"}
                    </span>
                    <span className="block text-xs text-ink-3">
                      {ACTOR_KIND_TEXT[e.actorKind] ?? e.actorKind}
                      {e.sourceIp ? ` · ${e.sourceIp}` : ""}
                    </span>
                  </td>
                  <td className={`${TD} break-all`}>{target(e)}</td>
                  <td className={`${TD} break-all`}>
                    {e.summary}
                    {command(e) ? (
                      <code className="mt-0.5 block font-mono text-xs text-ink-2">
                        {command(e)}
                      </code>
                    ) : null}
                  </td>
                  <td className={TD}>
                    <span
                      className={
                        e.outcome === "allowed"
                          ? "text-ink-2"
                          : "font-semibold text-st-error"
                      }
                    >
                      {OUTCOME_TEXT[e.outcome] ?? e.outcome}
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {events.hasNextPage ? (
            <div className="border-t border-line p-3 text-center">
              <button
                type="button"
                className={BUTTON}
                disabled={events.isFetchingNextPage}
                onClick={() => void events.fetchNextPage()}
              >
                더 보기
              </button>
            </div>
          ) : null}
        </div>
      )}
    </>
  );
}

// ── 규칙 ─────────────────────────────────────────────────────────────────────

function windowText(seconds: number): string {
  if (seconds % 3600 === 0) return `${seconds / 3600}시간`;
  if (seconds % 60 === 0) return `${seconds / 60}분`;
  return `${seconds}초`;
}

function conditionText(
  r: Pick<SIEMRule, "threshold" | "windowSeconds">,
): string {
  return r.threshold <= 1
    ? "한 번"
    : `${windowText(r.windowSeconds)}에 ${r.threshold}번 이상`;
}

function Rules() {
  const qc = useQueryClient();
  const rules = useQuery(siemRulesQuery());
  const toggle = useMutation({
    mutationFn: (r: SIEMRule) => api.setSiemRule(r.id, !r.enabled),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ["siem", "rules"] }),
  });
  if (rules.isPending) return <SkeletonRows />;
  if (rules.isError)
    return (
      <ErrorState error={rules.error} onRetry={() => void rules.refetch()} />
    );
  return (
    <div className="overflow-x-auto">
      {toggle.isError ? (
        <p
          role="alert"
          className="border-b border-line px-4 py-2 text-sm text-st-error"
        >
          {toggle.error instanceof Error
            ? toggle.error.message
            : "바꾸지 못했습니다"}
        </p>
      ) : null}
      <table className="w-full min-w-[760px] text-sm">
        <thead className="border-b border-line bg-raised">
          <tr>
            {["규칙", "조건", "심각도", "최근 7일 경보", "켜짐"].map((h) => (
              <th
                key={h}
                scope="col"
                className={`${TH} ${h === "최근 7일 경보" ? "text-right" : ""}`}
              >
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rules.data.items.map((r) => (
            <tr
              key={r.id}
              className={`border-b border-line ${r.enabled ? "" : "text-ink-3"}`}
            >
              <td className={TD}>
                <span className="font-semibold text-ink">{r.title}</span>
                <span className="block text-xs text-ink-2">
                  {r.description}
                </span>
              </td>
              <td className={`${TD} whitespace-nowrap`}>{conditionText(r)}</td>
              <td className={TD}>
                {r.severity ? (
                  <SeverityBadge s={r.severity} />
                ) : (
                  <span className="text-ink-2">판단대로</span>
                )}
              </td>
              <td className={`${TD} tnum text-right`}>{r.recent}</td>
              <td className={TD}>
                <button
                  type="button"
                  role="switch"
                  aria-checked={r.enabled}
                  aria-label={`${r.title} 켜기`}
                  disabled={toggle.isPending}
                  onClick={() => toggle.mutate(r)}
                  className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors ${r.enabled ? "bg-accent" : "bg-line-strong"}`}
                >
                  <span
                    className={`inline-block h-4 w-4 rounded-full bg-surface transition-transform ${r.enabled ? "translate-x-4" : "translate-x-0.5"}`}
                  />
                </button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** 보안 관제: 경보, 보안 이벤트, 탐지 규칙 (최고 관리자). */
/** 첫 줄: 열린 경보, 높음 이상, 24시간 이벤트, 그 가운데 거부. 누르면 그 조건으로 거른 탭으로 간다. */
function SIEMSummaryCards() {
  const q = useQuery(siemSummaryQuery());
  if (!q.data) return null;
  const s = q.data;
  const items: SummaryItem[] = [
    {
      label: "열린 경보",
      value: String(s.open + s.acked),
      detail: s.open + s.acked === 0 ? "없음" : `확인 전 ${s.open} · 확인함 ${s.acked}`,
      tone: s.open > 0 ? "degraded" : undefined,
      to: { search: "?view=alerts" },
    },
    {
      label: "높음 이상",
      value: String(s.high),
      detail: "닫히지 않은 높음·치명 경보",
      tone: s.high > 0 ? "error" : "healthy",
      to: { search: "?view=alerts&severity=high" },
    },
    {
      label: "보안 이벤트 · 24시간",
      value: String(s.events),
      detail: "감사 기록, API 서버 감사, 경고 이벤트",
      to: { search: "?view=events&days=1" },
    },
    {
      label: "거부 · 24시간",
      value: String(s.denied),
      detail: s.events > 0 ? `이벤트의 ${Math.round((s.denied / s.events) * 100)}%` : "없음",
      tone: s.denied > 0 ? "degraded" : undefined,
      to: { search: "?view=events&outcome=denied&days=1" },
    },
  ];
  return <SummaryCards label="보안 관제 요약" items={items} />;
}

export default function SIEMPage() {
  const me = useQuery(accessMeQuery());
  const [params, setParams] = useSearchParams();
  const asked = params.get("view");
  const info = VIEWS.find((v) => v.key === asked) ?? ALERTS;
  if (me.isError)
    return <ErrorState error={me.error} onRetry={() => void me.refetch()} />;
  if (!me.data) return <SkeletonRows />;
  if (!me.data.root)
    return (
      <EmptyState
        title="보안 관제는 최고 관리자만 봅니다"
        hint="필요하면 최고 관리자에게 요청하세요."
      />
    );
  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto flex max-w-[1400px] flex-col gap-4 p-4 sm:p-6">
        <header>
          <h1 className="text-lg font-bold text-ink">보안 관제</h1>
          <p className="text-sm text-ink-2">
            흩어진 보안 기록을 한곳에 모으고, 규칙에 걸린 것을 경보로 남깁니다.
            경보는 채널로도 알립니다.
          </p>
        </header>
        <SIEMSummaryCards />
        <div
          role="tablist"
          aria-label="보안 관제 보기"
          className="flex flex-wrap gap-1 border-b border-line"
        >
          {VIEWS.map((v) => (
            <button
              key={v.key}
              type="button"
              role="tab"
              aria-selected={info.key === v.key}
              onClick={() =>
                setParams((prev) => {
                  const next = new URLSearchParams(prev);
                  next.set("view", v.key);
                  next.delete("alert");
                  return next;
                })
              }
              className={`-mb-px inline-flex items-center gap-1.5 border-b-2 px-3 py-2 text-sm font-bold ${info.key === v.key ? "border-accent text-ink" : "border-transparent text-ink-2 hover:text-ink"}`}
            >
              {(() => {
                const Icon = VIEW_ICON[v.key];
                return <Icon width={16} height={16} />;
              })()}
              {v.label}
            </button>
          ))}
        </div>
        <p className="text-sm text-ink-2">{info.hint}</p>
        <section
          aria-label={info.label}
          className="overflow-hidden rounded-lg border border-line bg-surface"
        >
          {info.key === "alerts" ? (
            <Alerts key={params.get("severity") ?? ""} />
          ) : info.key === "events" ? (
            <Events key={`${params.get("outcome") ?? ""}/${params.get("days") ?? ""}`} />
          ) : (
            <Rules />
          )}
        </section>
      </div>
    </div>
  );
}
