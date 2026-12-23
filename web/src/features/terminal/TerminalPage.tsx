import { lazy, Suspense, useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "react-router";
import { ApiError, api } from "../../api/client";
import {
  clusterInfoQuery,
  namespacesQuery,
  terminalSessionsQuery,
} from "../../api/queries";
import type { TerminalOpenResult, TerminalSession } from "../../api/types";
import type { TerminalScreenProps } from "../../components/TerminalScreen";
import { EmptyState } from "../../components/States";
import { CLUSTER_NAMESPACE_PARAM } from "../../lib/kinds";
import { useUrlState } from "../../lib/params";
import { endText } from "../../lib/terminal";
import { formatFull, parseTime } from "../../lib/time";
import { useUnsaved } from "../../lib/unsaved";
import { NodeShellPanel } from "../inspect/NodeShellPanel";
import { BUTTON, FIELD, PRIMARY } from "../access/parts";

const TerminalScreen = lazy<React.ComponentType<TerminalScreenProps>>(
  () => import("../../components/TerminalScreen"),
);

type Target =
  { kind: "kubectl"; namespace: string } | { kind: "node"; node: string };
type Tab = Target & { id: number };

/** 터미널: 클러스터(kubectl)나 노드를 골라 브라우저에서 셸을 연다. 연 세션은 탭으로 둔다. */
export default function TerminalPage() {
  const [url] = useUrlState();
  const [tabs, setTabs] = useState<Tab[]>([]);
  const [active, setActive] = useState<number | null>(null);
  const [next, setNext] = useState(1);
  const start =
    url.namespace && url.namespace !== CLUSTER_NAMESPACE_PARAM
      ? url.namespace
      : "default";
  const [namespace, setNamespace] = useState(start);
  const namespaces = useQuery(namespacesQuery(null));
  const cluster = useQuery(clusterInfoQuery(null));
  useUnsaved(tabs.length > 0, "열린 터미널이 모두 닫힙니다. 이동할까요?");

  const add = (tab: Target) => {
    const t: Tab = { ...tab, id: next };
    setTabs((v) => [...v, t]);
    setActive(t.id);
    setNext(next + 1);
  };
  const close = (id: number) => {
    setTabs((v) => {
      const rest = v.filter((t) => t.id !== id);
      if (active === id) setActive(rest.at(-1)?.id ?? null);
      return rest;
    });
  };
  const nodes = (cluster.data?.nodes ?? []).map((n) => n.node.name).sort();

  return (
    <div className="flex h-full min-h-0 flex-col gap-4 overflow-y-auto p-4 md:p-6">
      <header className="flex flex-col gap-1">
        <h1 className="text-xl font-bold">터미널</h1>
        <p className="text-ink-2">
          클러스터 안에서 kubectl 을 칩니다. kubeconfig 나 토큰은 필요 없고,
          당신의 쿠버네티스 신원과 KubeScope 권한으로 실행합니다. 친 줄과 바꾸는
          요청은 감사 기록에 남습니다.
        </p>
      </header>

      <div className="grid min-h-0 flex-1 gap-4 lg:grid-cols-[260px_minmax(0,1fr)]">
        <aside aria-label="대상" className="flex flex-col gap-4">
          <section className="flex flex-col gap-2 rounded-lg border border-line bg-surface p-3">
            <h2 className="font-bold">클러스터 (kubectl)</h2>
            <label className="flex flex-col gap-1 text-sm text-ink-2">
              기본 네임스페이스
              <select
                value={namespace}
                onChange={(e) => setNamespace(e.target.value)}
                className={FIELD}
              >
                {[
                  ...new Set([
                    namespace,
                    "default",
                    ...(namespaces.data?.items ?? []).map((n) => n.namespace),
                  ]),
                ]
                  .sort()
                  .map((n) => (
                    <option key={n} value={n}>
                      {n}
                    </option>
                  ))}
              </select>
            </label>
            <button
              type="button"
              onClick={() => add({ kind: "kubectl", namespace })}
              className={PRIMARY}
            >
              kubectl 터미널 열기
            </button>
          </section>

          <section className="flex flex-col gap-2 rounded-lg border border-line bg-surface p-3">
            <h2 className="font-bold">노드</h2>
            <p className="text-sm text-ink-2">
              노드의 root 셸입니다. 승인된 요청이 있어야 열리고, 승인 한 번에 한
              번, 30분까지입니다.
            </p>
            {nodes.length === 0 ? (
              <p className="text-sm text-ink-3">수집한 노드가 없습니다.</p>
            ) : (
              <ul className="flex flex-col gap-1">
                {nodes.map((n) => (
                  <li
                    key={n}
                    className="flex items-center justify-between gap-2"
                  >
                    <span className="truncate font-mono text-sm">{n}</span>
                    <button
                      type="button"
                      onClick={() => add({ kind: "node", node: n })}
                      className={BUTTON}
                    >
                      셸
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </aside>

        <section
          aria-label="세션"
          className="flex min-h-[32rem] min-w-0 flex-col rounded-lg border border-line bg-surface"
        >
          {tabs.length === 0 ? (
            <div className="p-6">
              <EmptyState
                title="열린 터미널이 없습니다"
                hint="왼쪽에서 kubectl 터미널을 열거나 노드를 고르세요. 여러 개를 열어 탭으로 오갈 수 있습니다."
              />
            </div>
          ) : (
            <>
              <div
                role="tablist"
                aria-label="열린 터미널"
                className="flex flex-wrap gap-1 border-b border-line p-2"
              >
                {tabs.map((t) => (
                  <span
                    key={t.id}
                    className={`inline-flex items-center rounded-md ${t.id === active ? "bg-raised" : ""}`}
                  >
                    <button
                      type="button"
                      role="tab"
                      aria-selected={t.id === active}
                      onClick={() => setActive(t.id)}
                      className="h-8 px-2.5 font-mono text-sm font-semibold"
                    >
                      {t.kind === "kubectl"
                        ? `kubectl · ${t.namespace}`
                        : `node · ${t.node}`}
                    </button>
                    <button
                      type="button"
                      aria-label="이 터미널 닫기"
                      onClick={() => close(t.id)}
                      className="h-8 px-2 text-ink-3 hover:text-ink"
                    >
                      ×
                    </button>
                  </span>
                ))}
              </div>
              {tabs.map((t) => (
                <div
                  key={t.id}
                  role="tabpanel"
                  hidden={t.id !== active}
                  className="min-h-0 flex-1 p-2"
                >
                  {t.kind === "kubectl" ? (
                    <KubectlSession namespace={t.namespace} />
                  ) : (
                    <NodeShellPanel name={t.node} onClose={() => close(t.id)} fill />
                  )}
                </div>
              ))}
            </>
          )}
        </section>
      </div>

      <RecentSessions />
    </div>
  );
}

type Session =
  | { at: "opening" }
  | { at: "open"; pod: TerminalOpenResult; ready: boolean }
  | { at: "ended"; reason: string }
  | { at: "failed"; message: string; ask: boolean };

function KubectlSession({ namespace }: { namespace: string }) {
  const [state, setState] = useState<Session>({ at: "opening" });
  const [attempt, setAttempt] = useState(0);
  const queryClient = useQueryClient();

  useEffect(() => {
    let gone = false;
    api.openTerminal().then(
      (pod) => !gone && setState({ at: "open", pod, ready: false }),
      (e: unknown) => {
        if (gone) return;
        if (e instanceof ApiError && e.status === 404 && e.code !== "not_found")
          setState({
            at: "failed",
            message:
              "이 KubeScope 는 kubectl 터미널을 켜지 않았습니다. 관리자가 Helm 값 terminal.enabled 와 terminal.image 를 정해야 합니다.",
            ask: false,
          });
        else
          setState({
            at: "failed",
            message: e instanceof ApiError ? e.message : "열지 못했습니다.",
            ask: e instanceof ApiError && e.code === "forbidden",
          });
      },
    );
    return () => {
      gone = true;
    };
  }, [attempt]);
  const retry = () => {
    setState({ at: "opening" });
    setAttempt((n) => n + 1);
  };

  if (state.at === "open") {
    return (
      <div className="flex h-full min-h-0 flex-col gap-2">
        <p role="status" className="text-sm text-ink-2">
          {state.ready
            ? `작업 Pod ${state.pod.pod} · 기본 네임스페이스 ${namespace} · 친 줄을 기록하는 중`
            : "작업 Pod 에 연결하는 중"}
        </p>
        <div className="min-h-[24rem] flex-1 overflow-hidden rounded-md bg-[#12151c] p-2">
          <Suspense fallback={null}>
            <TerminalScreen
              key={attempt}
              target={{
                namespace: state.pod.namespace,
                name: state.pod.pod,
                uid: state.pod.uid,
                container: state.pod.container,
                context: namespace,
              }}
              onReady={() =>
                setState((s) => (s.at === "open" ? { ...s, ready: true } : s))
              }
              onEnd={(reason) => {
                setState({ at: "ended", reason });
                void queryClient.invalidateQueries({
                  queryKey: terminalSessionsQuery().queryKey,
                });
              }}
            />
          </Suspense>
        </div>
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-3 p-2">
      {state.at === "opening" ? (
        <p role="status">
          작업 Pod 를 준비하는 중입니다. 처음이면 이미지를 받느라 20초쯤
          걸립니다.
        </p>
      ) : state.at === "ended" ? (
        <p role="status">{endText(state.reason)}</p>
      ) : (
        <p role="alert" className="font-semibold break-words text-st-error">
          {state.message}
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        {state.at !== "opening" ? (
          <button type="button" onClick={retry} className={BUTTON}>
            다시 열기
          </button>
        ) : null}
        {state.at === "failed" && state.ask ? (
          <Link
            to={{ pathname: "/access", search: "?view=requests" }}
            className={BUTTON}
          >
            권한 요청
          </Link>
        ) : null}
      </div>
    </div>
  );
}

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

function RecentSessions() {
  const q = useQuery(terminalSessionsQuery());
  const rows: TerminalSession[] = q.data?.sessions ?? [];
  if (q.isError || rows.length === 0) return null;
  const when = (v?: string) => {
    const t = parseTime(v);
    return t === null ? "" : formatFull(t);
  };
  return (
    <section aria-label="최근 세션" className="flex flex-col gap-2">
      <h2 className="font-bold">내 최근 kubectl 세션</h2>
      <div className="overflow-x-auto rounded-lg border border-line">
        <table className="w-full text-sm">
          <thead className="bg-raised">
            <tr>
              <th className="px-3 py-2 text-left text-xs font-bold text-ink-2">
                시작
              </th>
              <th className="px-3 py-2 text-left text-xs font-bold text-ink-2">
                끝
              </th>
              <th className="px-3 py-2 text-right text-xs font-bold text-ink-2">
                친 명령
              </th>
              <th className="px-3 py-2 text-right text-xs font-bold text-ink-2">
                바꾼 요청
              </th>
            </tr>
          </thead>
          <tbody>
            {rows.map((s) => (
              <tr key={s.session} className="border-t border-line">
                <td className="tnum px-3 py-2 whitespace-nowrap">
                  {when(s.started)}
                </td>
                <td className="tnum px-3 py-2 whitespace-nowrap text-ink-2">
                  {s.ended
                    ? `${when(s.ended)}${s.reason ? ` · ${REASONS[s.reason] ?? s.reason}` : ""}`
                    : "열림"}
                </td>
                <td className="tnum px-3 py-2 text-right">{s.commands}</td>
                <td className="tnum px-3 py-2 text-right">{s.changes}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="text-xs text-ink-3">
        친 명령과 요청 하나하나는 관리자가 감사 기록에서 봅니다.
      </p>
    </section>
  );
}
