import { Fragment, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  terminalSessionLinesQuery,
  terminalSessionsQuery,
} from "../../api/queries";
import type { TerminalSession } from "../../api/types";
import { ErrorState } from "../../components/States";
import { useNow } from "../../lib/clock";
import { formatClock, formatDated, formatFull, parseTime } from "../../lib/time";

const REASONS: Record<string, string> = {
  ended: "셸 종료",
  idle: "입력 없음",
  timeout: "시간 끝",
  access_lost: "권한 바뀜",
  lost: "연결 끊김",
  shutdown: "서버 재시작",
  forbidden: "권한 없음",
  record_failed: "기록 실패",
};

const KIND: Record<TerminalSession["kind"], string> = {
  kubectl: "kubectl",
  node: "노드 셸",
  pod: "Pod 터미널",
};

/** 끝 기록 없이 이만큼 조용하면 서버가 끝을 적지 못한 것으로 본다 (터미널은 입력이 없으면 이보다 먼저 닫힌다). */
const QUIET_MS = 60 * 60_000;

const TH = "px-3 py-2 text-left text-xs font-bold whitespace-nowrap text-ink-2";
const TD = "px-3 py-2 align-top";

function length(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s}초`;
  const m = Math.round(s / 60);
  return m < 60
    ? `${m}분`
    : `${Math.floor(m / 60)}시간${m % 60 ? ` ${m % 60}분` : ""}`;
}

type End =
  | { at: "ended"; ms: number; reason: string }
  | { at: "open" }
  | { at: "lost"; last: number };

function endOf(s: TerminalSession, now: number): End {
  const ended = parseTime(s.ended);
  if (ended !== null)
    return { at: "ended", ms: ended, reason: s.reason ?? "" };
  const last = parseTime(s.last) ?? parseTime(s.started) ?? now;
  return now - last > QUIET_MS ? { at: "lost", last } : { at: "open" };
}

/** 내 최근 터미널: kubectl, 노드 셸, Pod 터미널. 한 줄을 펴면 그 세션에서 친 명령과 바꾼 요청이 차례로 보인다. */
export function RecentSessions({ live }: { live: boolean }) {
  const now = useNow();
  const q = useQuery({
    ...terminalSessionsQuery(),
    // 열린 터미널이 있으면 명령 수와 끝을 따라간다
    refetchInterval: live ? 15_000 : false,
  });
  const [open, setOpen] = useState<string | null>(null);
  const rows = q.data?.sessions ?? [];

  return (
    <section aria-label="최근 세션" className="flex flex-col gap-2">
      <div className="flex flex-wrap items-baseline gap-x-3">
        <h2 className="font-bold">내 최근 세션</h2>
        <span className="text-xs text-ink-3">
          지난 30일 · kubectl, 노드 셸, Pod 터미널
        </span>
      </div>
      <div className="overflow-hidden rounded-lg border border-line bg-surface">
        {q.isPending ? (
          <p className="px-4 py-6 text-sm text-ink-3">불러오는 중</p>
        ) : q.isError && !q.data ? (
          <ErrorState compact error={q.error} onRetry={() => void q.refetch()} />
        ) : rows.length === 0 ? (
          <p className="px-4 py-6 text-sm text-ink-2">
            아직 연 터미널이 없습니다. 열면 여기에 시작과 끝, 친 명령이
            남습니다.
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table className="phone-stack w-full min-w-[760px] text-sm">
              <thead className="border-b border-line bg-raised">
                <tr>
                  <th scope="col" className={`${TH} w-8`}>
                    <span className="sr-only">펼치기</span>
                  </th>
                  <th scope="col" className={TH}>종류</th>
                  <th scope="col" className={TH}>대상</th>
                  <th scope="col" className={TH}>시작</th>
                  <th scope="col" className={TH}>길이</th>
                  <th scope="col" className={TH}>끝</th>
                  <th scope="col" className={`${TH} text-right`}>친 명령</th>
                  <th scope="col" className={`${TH} text-right`}>바꾼 요청</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((s) => {
                  const started = parseTime(s.started) ?? now;
                  const end = endOf(s, now);
                  const until =
                    end.at === "ended" ? end.ms : end.at === "lost" ? end.last : now;
                  const shown = open === s.session;
                  const toggle = () => setOpen(shown ? null : s.session);
                  return (
                    <Fragment key={s.session}>
                      <tr
                        className="cursor-pointer border-t border-line first:border-t-0 hover:bg-raised"
                        onClick={toggle}
                      >
                        <td className={`${TD} stack-toggle`}>
                          <button
                            type="button"
                            aria-expanded={shown}
                            aria-label={shown ? "명령 닫기" : "명령 보기"}
                            onClick={(e) => (e.stopPropagation(), toggle())}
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
                        <td className={`${TD} stack-main font-semibold whitespace-nowrap`}>
                          {KIND[s.kind] ?? s.kind}
                        </td>
                        <td className={`${TD} font-mono text-xs break-all`}>
                          {s.target
                            ? `${s.target}${s.container ? ` · ${s.container}` : ""}`
                            : s.kind === "kubectl"
                              ? <span className="font-sans text-sm text-ink-2">클러스터 · 내 권한 범위</span>
                              : <span className="text-ink-3">—</span>}
                        </td>
                        <td
                          className={`${TD} tnum whitespace-nowrap`}
                          title={formatFull(started)}
                        >
                          {formatDated(started, now).slice(0, -3)}
                        </td>
                        <td data-label="길이" className={`${TD} tnum whitespace-nowrap text-ink-2`}>
                          {length(until - started)}
                        </td>
                        <td className={`${TD} whitespace-nowrap`}>
                          {end.at === "open" ? (
                            <span className="font-semibold text-st-healthy">열림</span>
                          ) : end.at === "lost" ? (
                            <span
                              className="text-ink-3"
                              title="서버가 다시 시작되며 끝을 적지 못한 세션입니다. 마지막 기록까지를 길이로 셉니다."
                            >
                              끝 기록 없음
                            </span>
                          ) : (
                            <span className="tnum text-ink-2">
                              {`${formatClock(end.ms, started).slice(0, -3)}${end.reason ? ` · ${REASONS[end.reason] ?? end.reason}` : ""}`}
                            </span>
                          )}
                        </td>
                        <td data-label="친 명령" className={`${TD} tnum text-right`}>{s.commands}</td>
                        <td data-label="바꾼 요청" className={`${TD} tnum text-right whitespace-nowrap`}>
                          {s.kind !== "kubectl" ? (
                            <span className="text-ink-3">—</span>
                          ) : (
                            <>
                              <span className={s.changes > 0 ? "font-semibold" : ""}>
                                {s.changes}
                              </span>
                              {s.denied > 0 ? (
                                <span className="ml-1 text-xs text-st-error">{`막힘 ${s.denied}`}</span>
                              ) : null}
                            </>
                          )}
                        </td>
                      </tr>
                      {shown ? (
                        <tr className="border-t border-line bg-raised/50">
                          <td colSpan={8} className="px-4 py-3">
                            <SessionLines session={s.session} />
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
      </div>
      <p className="text-xs text-ink-3">
        내 세션만 보입니다. 모든 사람의 기록은 최고 관리자가 감사 기록에서
        봅니다.
      </p>
    </section>
  );
}

const LINE_TAG = {
  command: { text: "명령", tone: "text-ink-2" },
  change: { text: "바꿈", tone: "font-semibold text-st-degraded" },
  denied: { text: "막힘", tone: "font-semibold text-st-error" },
} as const;

function SessionLines({ session }: { session: string }) {
  const q = useQuery(terminalSessionLinesQuery(session));
  if (q.isPending) return <p className="text-sm text-ink-3">불러오는 중</p>;
  if (q.isError)
    return <ErrorState compact error={q.error} onRetry={() => void q.refetch()} />;
  const lines = q.data.lines;
  if (lines.length === 0)
    return <p className="text-sm text-ink-2">이 세션에서 친 명령이 없습니다.</p>;
  return (
    <ol aria-label="세션 기록" className="flex flex-col gap-1">
      {lines.map((l, i) => {
        const at = parseTime(l.at);
        const tag = LINE_TAG[l.type];
        return (
          <li key={i} className="grid grid-cols-[72px_40px_minmax(0,1fr)] items-baseline gap-2 text-sm">
            <span className="tnum text-xs text-ink-3">
              {at === null ? "" : formatClock(at, at)}
            </span>
            <span className={`text-xs ${tag.tone}`}>{tag.text}</span>
            <span className="min-w-0">
              <code
                className={`font-mono text-xs break-all ${l.cancelled ? "text-ink-3 line-through" : "text-ink"}`}
              >
                {l.text || "(빈 줄)"}
              </code>
              {l.cancelled ? <span className="ml-2 text-xs text-ink-3">Ctrl-C 로 버림</span> : null}
              {l.approx ? (
                <span
                  className="ml-2 text-xs text-ink-3"
                  title="탭 완성이나 방향키를 써서 실제로 실행한 줄과 다를 수 있습니다."
                >
                  추정
                </span>
              ) : null}
              {l.type === "denied" && l.reason ? (
                <span className="ml-2 text-xs text-ink-2">{l.reason}</span>
              ) : null}
            </span>
          </li>
        );
      })}
    </ol>
  );
}
