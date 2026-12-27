import { Fragment, useState, type ReactNode } from "react";
import { useInfiniteQuery } from "@tanstack/react-query";
import { useSearchParams } from "react-router";
import { accessAuditQuery } from "../../api/queries";
import type {
  AccessDirectory,
  AccessMe,
  AccessScope,
  AuditEntry,
  AuditFilter,
} from "../../api/types";
import { EmptyState, ErrorState, SkeletonRows } from "../../components/States";
import { actionText, grantScopeText } from "../../lib/access";
import {
  actorLabel,
  auditGrants,
  auditRecipient,
  browserText,
  changeText,
  reasonText,
  resolveName,
  type Named,
} from "../../lib/audit";
import { formatFull, formatLasted, parseTime } from "../../lib/time";
import { BUTTON, FIELD, PRIMARY } from "./parts";

const TYPES = [
  ["", "모든 작업"],
  ["login", "로그인과 계정"],
  ["grant", "권한"],
  ["member", "그룹 구성원"],
  ["user", "사용자"],
  ["group", "그룹"],
  ["unit", "관리 영역"],
  ["config", "ConfigMap 값 보기와 수정"],
  ["logs", "로그 보기"],
  ["yaml", "YAML 보기"],
  ["change", "리소스 변경과 삭제"],
  ["terminal", "터미널 (Pod, kubectl, 노드)"],
  ["siem", "보안 관제"],
] as const;
/** 바꾼 기록은 시도와 결과가 따로 있다. */
const PHASE_SHORT: Record<string, string> = {
  started: "시작함",
  done: "마침",
  failed: "실패",
  unknown: "결과 모름",
};
const BAD_PHASES: ReadonlySet<string> = new Set(["failed", "unknown"]);
/**
 * 터미널 세션은 시작(pod.exec started) → 명령(pod.exec.command) → 종료(pod.exec done) 로 남는다.
 * 한 줄씩 같은 모양이면 구분이 안 되므로 시작·종료는 이름과 색을 따로, 명령은 세션 안의 줄로 들여 보인다.
 */
const SESSIONS: Record<string, string> = {
  "pod.exec": "터미널",
  "terminal.session": "kubectl 터미널",
  "node.shell": "노드 셸",
};
const COMMANDS: ReadonlySet<string> = new Set([
  "pod.exec.command",
  "terminal.command",
  "node.shell.command",
]);

function terminalRow(
  e: AuditEntry,
): { text: string; badge: string; tone: string; inner: boolean } | null {
  if (e.outcome === "denied") return null;
  if (COMMANDS.has(e.action))
    return {
      text: "└ 명령",
      badge: "실행",
      tone: "bg-raised text-ink-2",
      inner: true,
    };
  if (e.action === "terminal.api")
    return {
      text: "└ 요청",
      badge: String(e.detail.verb ?? e.detail.method ?? "요청"),
      tone: "bg-raised text-ink-2",
      inner: true,
    };
  const name = SESSIONS[e.action];
  if (!name) return null;
  switch (String(e.detail.phase)) {
    case "started":
      return {
        text: `▶ ${name} 시작`,
        badge: "시작",
        tone: "bg-accent-soft text-accent",
        inner: false,
      };
    case "done":
      return {
        text: `■ ${name} 종료`,
        badge: "종료",
        tone: "bg-raised text-ink-2",
        inner: false,
      };
    default:
      return null;
  }
}

/** 한 터미널로 좁혔을 때 맨 위 카드: 누가, 어디서, 언제 열고 닫았나, 명령과 막힌 수. 받은 쪽 안의 기록으로 센다. */
function SessionCard({ items }: { items: readonly AuditEntry[] }) {
  const opened = items.find((e) => SESSIONS[e.action] && e.detail.phase === "started");
  const closed = items.find((e) => SESSIONS[e.action] && e.detail.phase !== undefined && e.detail.phase !== "started");
  const head = opened ?? closed;
  if (!head) return null;
  const name = SESSIONS[head.action] ?? "터미널";
  const where = [head.detail.namespace, head.detail.pod ?? head.detail.name, head.detail.container, head.detail.node].filter((v) => typeof v === "string" && v).join(" / ") || head.target;
  const commands = items.filter((e) => COMMANDS.has(e.action) || e.action === "terminal.api").length;
  const denied = items.filter((e) => e.outcome === "denied").length;
  const from = opened ? parseTime(opened.at) : null;
  const to = closed ? parseTime(closed.at) : null;
  const facts: Array<[string, ReactNode]> = [
    ["사람", head.actorNow || head.actor],
    ["대상", <span className="font-mono text-xs">{where}</span>],
    ["열림", from === null ? "기록 밖" : formatFull(from)],
    ["닫힘", to === null ? "아직 열림" : `${formatFull(to)}${closed?.reason ? ` · ${closed.reason}` : ""}`],
    ["길이", from !== null && to !== null ? formatLasted(to - from) : "—"],
    ["명령", String(commands)],
    ["막힘", <span className={denied > 0 ? "font-bold text-st-error" : ""}>{denied}</span>],
  ];
  return (
    <section aria-label="터미널 세션" className="border-b border-line px-4 py-3">
      <h3 className="mb-2 text-sm font-bold text-ink">{`${name} 세션`}</h3>
      <dl className="grid grid-cols-2 gap-x-6 gap-y-2 text-sm sm:grid-cols-4 lg:grid-cols-7">
        {facts.map(([k, v]) => (
          <div key={k} className="flex min-w-0 flex-col gap-0.5">
            <dt className="text-xs text-ink-3">{k}</dt>
            <dd className="truncate text-ink">{v}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}

/** 터미널 세션 판단 단계 (backend internal/backend/judge) */
const FLAG_LEVEL: Record<string, string> = {
  anomalous: "이상",
  critical: "심각",
};
const PERIODS = [
  ["", "전체 기간"],
  ["1", "지난 24시간"],
  ["7", "지난 7일"],
  ["30", "지난 30일"],
] as const;
const KIND_LABEL: Record<Named["kind"], string> = {
  user: "사용자",
  group: "그룹",
  unit: "관리 영역",
  grant: "권한",
  unknown: "",
};

function Table({
  title,
  rows,
}: {
  title: string;
  rows: ReadonlyArray<readonly [string, ReactNode]>;
}) {
  const shown = rows.filter(
    ([, v]) => v !== "" && v !== null && v !== undefined,
  );
  if (shown.length === 0) return null;
  return (
    <section>
      <h4 className="mb-1.5 text-sm font-bold text-ink">{title}</h4>
      <dl className="grid grid-cols-[minmax(84px,130px)_minmax(0,1fr)] overflow-hidden rounded-md border border-line bg-surface text-sm">
        {shown.map(([k, v], i) => (
          <Fragment key={k}>
            <dt
              className={`bg-raised px-3 py-1.5 font-semibold text-ink-2 ${i > 0 ? "border-t border-line" : ""}`}
            >
              {k}
            </dt>
            <dd
              className={`px-3 py-1.5 break-all text-ink ${i > 0 ? "border-t border-line" : ""}`}
            >
              {v}
            </dd>
          </Fragment>
        ))}
      </dl>
    </section>
  );
}

function NameAndId({ v }: { v: Named }) {
  return (
    <>
      {v.name ? <span className="block">{v.name}</span> : null}
      <span className="block font-mono text-xs text-ink-3">{v.id}</span>
    </>
  );
}

export function Details({
  e,
  me,
  directory,
  onNarrow,
}: {
  e: AuditEntry;
  me: AccessMe;
  directory: AccessDirectory;
  onNarrow: (name: "actor" | "session", value: string) => void;
}) {
  const at = parseTime(e.at);
  const name = (id: unknown) =>
    typeof id === "string" && id !== "" ? resolveName(e, directory, id) : null;
  const str = (key: string) =>
    typeof e.detail[key] === "string" ? e.detail[key] : "";
  const grants = auditGrants(e);
  const recipient = auditRecipient(e);
  const target = name(recipient || e.target);
  const member = e.action.startsWith("group.member.")
    ? name(e.detail.user)
    : null;
  const from = name(e.detail.from);
  const unit = e.action.endsWith(".create") ? name(e.detail.unit) : null;
  const units = directory.units.concat(
    // 지워진 영역도 그때의 이름으로 보여 준다.
    Object.entries(e.names ?? {})
      .filter(
        ([id, v]) =>
          v.kind === "unit" && !directory.units.some((u) => u.id === id),
      )
      .map(([id, v]) => ({ id, name: v.name, parent: "", can: [] })),
  );
  const failed = e.detail.failedBefore;
  const derived = e.detail.derived;
  return (
    <div className="grid gap-4 border-t border-line bg-raised px-4 py-4 lg:grid-cols-2">
      <Table
        title="사용자"
        rows={[
          ["그때 이름", e.actor],
          ["지금 이름", e.actorNow && e.actorNow !== e.actor ? e.actorNow : ""],
          [
            "로그인 아이디",
            e.actorLogin ? (
              <span className="font-mono text-xs">{e.actorLogin}</span>
            ) : (
              ""
            ),
          ],
          ["사용자 ID", <span className="font-mono text-xs">{e.actorId}</span>],
          [
            "구분",
            e.actorId === "system"
              ? "서버 명령"
              : e.actorId === "invite"
                ? "초대받은 사람"
                : e.actorId.startsWith("login:")
                  ? e.actorNow
                    ? "로그인 계정 (예전 기록, 같은 사용자)"
                    : "로그인 계정"
                  : "KubeScope 사용자",
          ],
        ]}
      />
      <Table
        title="작업과 시각"
        rows={[
          ["작업", actionText(e.action, me.catalog)],
          ["작업 코드", <span className="font-mono text-xs">{e.action}</span>],
          ["시각", at === null ? e.at : formatFull(at)],
          [
            "결과",
            changeText(e) ?? (e.outcome === "denied" ? "거부됨" : "성공"),
          ],
          [
            "이유",
            e.outcome !== "denied" && e.reason ? reasonText(e.reason) : "",
          ],
          ["거부한 이유", e.outcome === "denied" ? reasonText(e.reason) : ""],
          [
            "요청 이유",
            e.action.startsWith("grant.request.") ? str("reason") : "",
          ],
          [
            "쓸 시간",
            e.action.startsWith("grant.request.") &&
            typeof e.detail.minutes === "number"
              ? `${e.detail.minutes}분`
              : "",
          ],
          ["메모", e.action.startsWith("grant.request.") ? str("note") : ""],
        ]}
      />
      <Table
        title="대상"
        rows={[
          [
            target ? KIND_LABEL[target.kind] || "대상" : "대상",
            target ? <NameAndId v={target} /> : "",
          ],
          ["넣거나 뺀 사람", member ? <NameAndId v={member} /> : ""],
          [
            "종류",
            e.action === "resource.yaml.view" ||
            e.action === "resource.delete" ||
            e.action === "resource.patch" ||
            e.action === "resource.create" ||
            e.action.startsWith("workload.")
              ? str("kind")
              : "",
          ],
          [
            "크기",
            typeof e.detail.to === "number"
              ? `${typeof e.detail.from === "number" ? `${e.detail.from}개에서 ` : ""}${e.detail.to}개로`
              : "",
          ],
          [
            "판단",
            e.action === "pod.exec.flagged"
              ? `${FLAG_LEVEL[str("level")] ?? str("level")} (점수 ${typeof e.detail.score === "number" ? e.detail.score.toFixed(2) : "?"})`
              : "",
          ],
          [
            "이유",
            e.action === "pod.exec.flagged" &&
            Array.isArray(e.detail.reasons) ? (
              <ul className="list-disc pl-4">
                {e.detail.reasons.map((r, i) => (
                  <li key={i}>{String(r)}</li>
                ))}
              </ul>
            ) : (
              ""
            ),
          ],
          [
            "명령",
            e.action === "pod.exec.flagged" ? (
              <span>
                <code className="font-mono text-xs break-all whitespace-pre-wrap">
                  {str("command")}
                </code>
                <span className="ml-2 text-xs text-ink-3">
                  이 줄에서 판단이 올라감
                </span>
              </span>
            ) : e.action === "pod.exec.command" ? (
              <span>
                <code className="font-mono text-xs break-all whitespace-pre-wrap">
                  {str("command")}
                </code>
                {e.detail.cancelled === true ? (
                  <span className="ml-2 text-xs text-ink-3">Ctrl-C로 버림</span>
                ) : null}
                {e.detail.approx === true ? (
                  <span className="ml-2 text-xs text-ink-3">
                    탭 완성이나 방향키를 써서 실제 실행한 것과 다를 수 있음
                  </span>
                ) : null}
              </span>
            ) : (
              ""
            ),
          ],
          [
            "터미널",
            e.action.startsWith("pod.exec") ? (
              <span className="font-mono text-xs">{str("session")}</span>
            ) : (
              ""
            ),
          ],
          [
            "컨테이너",
            e.action.startsWith("pod.exec")
              ? str("container")
              : e.action === "pod.logs.view"
                ? `${str("container")}${e.detail.previous === true ? " (재시작 전)" : e.detail.follow === true ? " (이어보기)" : ""}`
                : "",
          ],
          [
            "키",
            e.action.startsWith("configmap.") ? (
              <span className="font-mono text-xs">{str("key")}</span>
            ) : (
              ""
            ),
          ],
          ["원래 그룹", from ? <NameAndId v={from} /> : ""],
          ["만든 영역", unit ? <NameAndId v={unit} /> : ""],
        ]}
      />
      <Table
        title="접속 방법"
        rows={[
          [
            "IP 주소",
            e.client?.ip ? `${e.client.ip} (프록시가 알려 준 값)` : "",
          ],
          [
            "브라우저",
            e.client?.agent ? (
              <span title={e.client.agent}>{browserText(e.client.agent)}</span>
            ) : (
              ""
            ),
          ],
          [
            "요청",
            e.client?.path ? (
              <span className="font-mono text-xs">{`${e.client.method ?? ""} ${e.client.path}`}</span>
            ) : (
              ""
            ),
          ],
          [
            "요청 ID",
            e.client?.id ? (
              <span className="font-mono text-xs">{e.client.id}</span>
            ) : (
              ""
            ),
          ],
          ["앞선 로그인 실패", typeof failed === "number" ? `${failed}번` : ""],
          [
            "접속 정보",
            e.client?.path || e.client?.agent ? "" : "남아 있지 않습니다",
          ],
        ]}
      />
      {e.action.endsWith(".update") ||
      (e.action.endsWith(".create") && grants.length === 0) ? (
        <Table
          title="바뀐 내용"
          rows={[
            ["이전 이름", str("before")],
            [e.action.endsWith(".update") ? "새 이름" : "이름", str("name")],
          ]}
        />
      ) : null}
      {grants.length > 0 ? (
        <section className="min-w-0 lg:col-span-2">
          <h4 className="mb-1.5 text-sm font-bold text-ink">
            {e.action === "grant.revoke"
              ? "거둔 권한"
              : e.outcome === "denied"
                ? "주려던 권한"
                : "준 권한"}{" "}
            {grants.length}개
            {typeof derived === "number" && derived > 0
              ? ` · 여기서 나온 권한 ${derived}개도 함께 사라짐`
              : ""}
          </h4>
          <div className="overflow-x-auto rounded-md border border-line bg-surface">
            <table className="phone-stack w-full min-w-[560px] text-left text-sm">
              <thead className="bg-raised text-ink-2">
                <tr>
                  {["동작", "범위", "나눠 주기", "만료"].map((h) => (
                    <th
                      key={h}
                      scope="col"
                      className="px-3 py-1.5 font-semibold"
                    >
                      {h}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {grants.map((g, i) => {
                  const until = parseTime(g.expires);
                  return (
                    <tr
                      key={i}
                      className="border-t border-line align-top text-ink"
                    >
                      <td className="stack-main px-3 py-1.5">
                        {me.catalog.find((p) => p.id === g.permission)?.label ??
                          g.permission}
                      </td>
                      <td className="px-3 py-1.5 break-all">
                        {grantScopeText(
                          g.permission,
                          g.scope as AccessScope,
                          me.catalog,
                          units,
                        )}
                      </td>
                      <td data-label="나눠 주기" className="px-3 py-1.5">
                        {g.delegable ? "가능" : "불가"}
                      </td>
                      <td data-label="만료" className="tnum px-3 py-1.5">
                        {until === null ? "없음" : formatFull(until)}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </section>
      ) : null}
      <div className="flex flex-wrap gap-2 lg:col-span-2">
        {e.actorId && e.actorId !== "system" && e.actorId !== "invite" ? (
          <button
            type="button"
            onClick={() => onNarrow("actor", e.actorId.replace(/^login:/, ""))}
            className={BUTTON}
          >
            {`${e.actorNow || e.actor || "이 사람"}이(가) 한 일만 보기`}
          </button>
        ) : null}
        {e.action.startsWith("pod.exec") && str("session") ? (
          <button
            type="button"
            onClick={() => onNarrow("session", str("session"))}
            className={BUTTON}
          >
            이 터미널의 열고 닫음과 명령 모두 보기
          </button>
        ) : null}
      </div>
      <details className="min-w-0 text-sm text-ink-2 lg:col-span-2">
        <summary className="cursor-pointer font-semibold">
          원본 기록 보기 (번호 {e.seq})
        </summary>
        <pre className="mt-2 overflow-x-auto rounded-md border border-line bg-surface p-3 font-mono text-xs text-ink">
          {JSON.stringify(e, null, 2)}
        </pre>
      </details>
    </div>
  );
}

/** 감사 기록. 한 줄을 누르면 누가, 무엇을, 언제, 어떻게 했는지 표로 열린다. */
export function AuditLog({
  me,
  directory,
}: {
  me: AccessMe;
  directory: AccessDirectory;
}) {
  // 사람과 터미널은 다른 화면에서 링크로 열 수 있게 주소에 둔다.
  const [params, setParams] = useSearchParams();
  const actor = params.get("actor") ?? "";
  const session = params.get("session") ?? "";
  const narrow = (name: "actor" | "session", value: string) =>
    setParams((prev) => {
      const next = new URLSearchParams(prev);
      if (value) next.set(name, value);
      else next.delete(name);
      return next;
    });
  const [base, setFilter] = useState<AuditFilter>({
    q: "",
    type: "",
    outcome: "",
    from: "",
  });
  const filter: AuditFilter = {
    ...base,
    ...(actor ? { actor } : {}),
    ...(session ? { session } : {}),
  };
  const actorName = actor
    ? (directory.users.find((u) => u.id === actor)?.name ?? actor)
    : "";
  const [text, setText] = useState("");
  const [days, setDays] = useState("");
  const [open, setOpen] = useState<ReadonlySet<number>>(new Set());
  const audit = useInfiniteQuery(accessAuditQuery(filter));
  const items = audit.data?.pages.flatMap((p) => p.items) ?? [];

  return (
    <section
      aria-label="감사 기록"
      className="overflow-hidden rounded-lg border border-line bg-surface"
    >
      <form
        role="search"
        className="grid gap-2 border-b border-line p-4 sm:grid-cols-2 lg:grid-cols-[minmax(0,1fr)_150px_130px_140px_auto]"
        onSubmit={(e) => {
          e.preventDefault();
          setFilter({ ...base, q: text.trim() });
        }}
      >
        <input
          type="search"
          aria-label="감사 기록 검색"
          placeholder="사람, 대상, 네임스페이스, IP 검색"
          maxLength={60}
          value={text}
          onChange={(e) => setText(e.target.value)}
          className={FIELD}
        />
        <select
          aria-label="작업 종류"
          value={filter.type}
          onChange={(e) => setFilter({ ...base, type: e.target.value })}
          className={FIELD}
        >
          {TYPES.map(([value, label]) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
        </select>
        <select
          aria-label="결과"
          value={filter.outcome}
          onChange={(e) => setFilter({ ...base, outcome: e.target.value })}
          className={FIELD}
        >
          <option value="">모든 결과</option>
          <option value="allowed">성공</option>
          <option value="denied">거부됨</option>
        </select>
        <select
          aria-label="기간"
          value={days}
          onChange={(e) => {
            setDays(e.target.value);
            setFilter({
              ...base,
              from: e.target.value
                ? new Date(
                    Date.now() - Number(e.target.value) * 86_400_000,
                  ).toISOString()
                : "",
            });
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

      {actor || session ? (
        <div
          className="flex flex-wrap items-center gap-2 border-b border-line px-4 py-2 text-sm"
          aria-label="좁힌 조건"
        >
          {actor ? (
            <span className="inline-flex items-center gap-1 rounded-full bg-accent-soft px-2.5 py-0.5 font-semibold text-accent">
              {`사람: ${actorName}`}
              <button
                type="button"
                aria-label="사람 조건 지우기"
                onClick={() => narrow("actor", "")}
                className="px-1"
              >
                ×
              </button>
            </span>
          ) : null}
          {session ? (
            <span className="inline-flex items-center gap-1 rounded-full bg-accent-soft px-2.5 py-0.5 font-semibold text-accent">
              {`터미널: ${session.slice(0, 8)}…`}
              <button
                type="button"
                aria-label="터미널 조건 지우기"
                onClick={() => narrow("session", "")}
                className="px-1"
              >
                ×
              </button>
            </span>
          ) : null}
        </div>
      ) : null}
      {session && items.length > 0 ? <SessionCard items={items} /> : null}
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
        <ul
          className="divide-y divide-line"
          aria-busy={audit.isPlaceholderData}
        >
          {items.map((e) => {
            const at = parseTime(e.at);
            const shown = open.has(e.seq);
            const id = auditRecipient(e) || e.target;
            const target = id ? resolveName(e, directory, id) : null;
            const user =
              e.action.startsWith("group.member.") &&
              typeof e.detail.user === "string"
                ? resolveName(e, directory, e.detail.user)
                : null;
            const label = target ? target.name || target.id : "";
            const term = terminalRow(e);
            return (
              <li key={e.seq}>
                <button
                  type="button"
                  aria-expanded={shown}
                  onClick={() => {
                    const next = new Set(open);
                    if (shown) next.delete(e.seq);
                    else next.add(e.seq);
                    setOpen(next);
                  }}
                  className="grid w-full grid-cols-[20px_minmax(0,1fr)_auto] items-center gap-x-3 gap-y-0.5 px-4 py-2.5 text-left text-sm hover:bg-raised md:grid-cols-[20px_170px_minmax(0,1fr)_minmax(0,1.2fr)_minmax(0,1.4fr)_64px]"
                >
                  <span
                    aria-hidden
                    className={`row-span-3 text-center text-ink-2 transition-transform md:row-span-1 ${shown ? "rotate-90" : ""}`}
                  >
                    ›
                  </span>
                  <span className="tnum order-3 col-start-2 text-ink-3 md:order-none md:col-start-auto">
                    {at === null ? e.at : formatFull(at)}
                  </span>
                  <strong
                    className="order-1 min-w-0 truncate text-ink md:order-none"
                    title={`사용자 ID ${e.actorId}`}
                  >
                    {actorLabel(e)}
                  </strong>
                  <span
                    className={`order-4 col-start-2 min-w-0 truncate md:order-none md:col-start-auto ${term?.inner ? "pl-4 text-ink-2" : term ? "font-semibold text-ink" : "text-ink"}`}
                  >
                    {term ? term.text : actionText(e.action, me.catalog)}
                    {(COMMANDS.has(e.action) ||
                      e.action === "pod.exec.flagged") &&
                    typeof e.detail.command === "string" ? (
                      <code className="ml-2 font-mono text-xs text-ink-2">
                        {e.detail.command}
                      </code>
                    ) : null}
                    {e.action === "terminal.api" &&
                    typeof e.detail.path === "string" ? (
                      <code className="ml-2 font-mono text-xs text-ink-2">{`${String(e.detail.method ?? "")} ${e.detail.path}`}</code>
                    ) : null}
                  </span>
                  <span className="order-5 col-start-2 min-w-0 truncate text-ink-2 md:order-none md:col-start-auto">
                    {user ? `${user.name || user.id} → ${label}` : label}
                  </span>
                  {term ? (
                    <span
                      className={`order-2 justify-self-end rounded-full px-2 py-px text-xs font-bold md:order-none ${term.tone}`}
                    >
                      {term.badge}
                    </span>
                  ) : e.action === "pod.exec.flagged" ? (
                    <span
                      className={`order-2 justify-self-end rounded-full px-2 py-px text-xs font-bold md:order-none ${e.detail.level === "critical" ? "bg-st-error-soft text-st-error" : "bg-st-degraded-soft text-st-degraded"}`}
                    >
                      {FLAG_LEVEL[String(e.detail.level)] ?? "이상"}
                    </span>
                  ) : (
                    <span
                      className={`order-2 justify-self-end rounded-full px-2 py-px text-xs font-bold md:order-none ${e.outcome === "denied" || BAD_PHASES.has(String(e.detail.phase)) ? "bg-st-error-soft text-st-error" : "bg-st-healthy-soft text-st-healthy"}`}
                    >
                      {PHASE_SHORT[
                        changeText(e) === null ? "" : String(e.detail.phase)
                      ] ?? (e.outcome === "denied" ? "거부됨" : "성공")}
                    </span>
                  )}
                </button>
                {shown ? (
                  <Details
                    e={e}
                    me={me}
                    directory={directory}
                    onNarrow={narrow}
                  />
                ) : null}
              </li>
            );
          })}
        </ul>
      )}
      {audit.hasNextPage ? (
        <div className="border-t border-line p-3 text-center">
          <button
            type="button"
            disabled={audit.isFetchingNextPage}
            onClick={() => void audit.fetchNextPage()}
            className={BUTTON}
          >
            더 보기
          </button>
        </div>
      ) : null}
    </section>
  );
}
