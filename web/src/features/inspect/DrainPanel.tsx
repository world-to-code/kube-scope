import { useEffect, useRef, useState } from "react";
import { useQueries } from "@tanstack/react-query";
import { ApiError, api } from "../../api/client";
import { schedulingQuery } from "../../api/queries";
import { DialogActions } from "../../components/CenterDialog";
import type { DrainPod, DrainResponse, DrainResult, ResourceRef, SchedulingResponse } from "../../api/types";

type State =
  | { at: "checking" }
  | { at: "ready"; data: DrainResponse }
  | { at: "running"; data: DrainResponse }
  | { at: "done"; data: DrainResponse }
  | { at: "failed"; message: string };

const BUTTON = "inline-flex h-9 items-center rounded-md border border-line-strong bg-surface px-3 text-sm font-bold text-ink hover:bg-raised disabled:opacity-50";
const PRIMARY = "inline-flex h-9 items-center rounded-md bg-primary px-3.5 text-sm font-bold text-primary-ink hover:opacity-90 disabled:opacity-50";

const RESULT: Record<DrainResult, readonly [string, string]> = {
  ok: ["옮길 수 있음", "text-st-healthy"],
  blocked: ["PDB 가 막음", "text-st-degraded"],
  forbidden: ["권한 없음", "text-st-error"],
  policy: ["정책이 막음", "text-st-error"],
  gone: ["이미 없음", "text-ink-3"],
  error: ["확인 못 함", "text-st-error"],
  left: ["시간이 모자라 남음", "text-st-degraded"],
  skipped: ["고르지 않음", "text-ink-3"],
};
const DONE: Partial<Record<DrainResult, string>> = { ok: "옮김" };
const STAY: Record<Exclude<DrainPod["group"], "move">, string> = { daemonset: "DaemonSet", static: "정적 Pod", finished: "끝난 Pod" };

const messageOf = (e: unknown, fallback: string) => (e instanceof ApiError ? e.message : fallback);

/** 갈 곳을 미리 계산하는 Pod 수 상한 (Pod 마다 배정 설명을 한 번씩 묻는다) */
const DEST_MAX = 20;

type Dest = { at: "loading" } | { at: "none" } | { at: "unknown" } | { at: "nodes"; names: string[]; unsure: boolean };

/** 비우는 노드를 뺀 노드 가운데 배정 조건(요청·taint·선택자)을 통과하는 곳. 모르는 조건이 있는 노드는 "확인 필요" 로. */
function destinationOf(sched: SchedulingResponse | undefined, drained: string, failed: boolean): Dest {
  if (failed) return { at: "unknown" };
  if (!sched) return { at: "loading" };
  const others = sched.nodes.filter((n) => n.node.name !== drained && !n.current);
  const passed = others.filter((n) => n.result === "passed").map((n) => n.node.name);
  const unsure = others.filter((n) => n.result === "unknown").map((n) => n.node.name);
  if (passed.length > 0) return { at: "nodes", names: passed, unsure: false };
  if (unsure.length > 0) return { at: "nodes", names: unsure, unsure: true };
  return { at: "none" };
}

function DestText({ d }: { d: Dest | undefined }) {
  if (!d) return <span className="text-ink-3">계산 안 함</span>;
  switch (d.at) {
    case "loading":
      return <span className="text-ink-3">계산 중</span>;
    case "unknown":
      return <span className="text-ink-3">확인 못 함</span>;
    case "none":
      return <span className="font-semibold text-st-error">갈 곳 없음</span>;
    case "nodes":
      return (
        <span className={d.unsure ? "text-st-degraded" : "text-ink-2"} title={d.names.join("\n")}>
          {d.names[0]}
          {d.names.length > 1 ? ` 외 ${d.names.length - 1}` : ""}
          {d.unsure ? " (확인 필요)" : ""}
        </span>
      );
  }
}

/** 노드를 비운다: 미리 보기(dry-run)로 Pod 마다 옮길 수 있는지 보고, 한 번 더 눌러야 옮긴다. */
export function DrainPanel({ target, onClose }: { target: ResourceRef; onClose: () => void }) {
  const [state, setState] = useState<State>({ at: "checking" });
  const [unmanaged, setUnmanaged] = useState(false);
  const [localData, setLocalData] = useState(false);
  const request = useRef<AbortController | null>(null);
  const { name, uid } = target;

  useEffect(() => {
    request.current?.abort();
    const mine = new AbortController();
    request.current = mine;
    api
      .drainNode({ name, uid, preview: true, unmanaged, localData }, mine.signal)
      .then((data) => !mine.signal.aborted && setState({ at: "ready", data }))
      .catch((e: unknown) => !mine.signal.aborted && setState({ at: "failed", message: messageOf(e, "확인하지 못했습니다.") }));
    return () => mine.abort();
  }, [name, uid, unmanaged, localData]);

  const run = async (data: DrainResponse) => {
    setState({ at: "running", data });
    try {
      // 실행은 취소하지 않는다. 취소해도 서버는 끝까지 한다
      setState({ at: "done", data: await api.drainNode({ name, uid, unmanaged, localData }) });
    } catch (e) {
      setState({ at: "failed", message: messageOf(e, "어디까지 옮겼는지 확인하지 못했습니다. 노드의 Pod 를 다시 보세요.") });
    }
  };

  const preview = state.at === "ready" || state.at === "running" ? state.data : null;
  const asking = (preview?.pods ?? []).filter((p) => p.group === "move" && p.result !== "gone").slice(0, DEST_MAX);
  const sched = useQueries({ queries: asking.map((p) => ({ ...schedulingQuery(p.uid, null), staleTime: 60_000 })) });
  const dests = new Map(asking.map((p, i) => [p.uid, destinationOf(sched[i]?.data, name, Boolean(sched[i]?.error))]));

  if (state.at === "checking") return <p className="text-sm">노드의 Pod 마다 옮길 수 있는지 확인하는 중입니다. 아직 바꾸지 않았습니다.</p>;
  if (state.at === "failed")
    return (
      <>
        <p role="alert" className="font-semibold break-words text-st-error">
          {state.message}
        </p>
        <DialogActions>
          <button type="button" onClick={onClose} className={BUTTON}>
            닫기
          </button>
        </DialogActions>
      </>
    );

  const { data } = state;
  const done = state.at === "done";
  const move = data.pods.filter((p) => p.group === "move");
  const stay = data.pods.filter((p) => p.group !== "move");
  const hidden = Object.values(data.hidden).reduce((a, b) => a + (b ?? 0), 0);
  const moved = move.filter((p) => p.result === "ok").length + (data.hidden.ok ?? 0);
  const stuck = move.length + hidden - moved - move.filter((p) => p.result === "skipped" || p.result === "gone").length - (data.hidden.skipped ?? 0) - (data.hidden.gone ?? 0);
  // 미리 보기에서 옮길 수 있다고 나온 수 (볼 권한 없는 것 포함)
  const willMove = move.filter((p) => p.result === "ok").length + (data.hidden.ok ?? 0);
  const stays = Object.entries(STAY)
    .map(([g, label]) => [label, stay.filter((p) => p.group === g).length] as const)
    .filter(([, n]) => n > 0);

  return (
    <div className="flex flex-col gap-3">
      <p className="break-all">
        {done ? (
          <>
            <b>{name}</b> 에서 {moved}개를 옮겼습니다.{stuck > 0 ? ` ${stuck}개는 옮기지 못했습니다.` : ""}
          </>
        ) : (
          <>
            <b>{name}</b> 에 새 Pod 배치를 멈추고{data.unschedulable ? "(이미 멈춰 있음)" : ""}, 아래 Pod 를 다른 노드로 옮깁니다.
          </>
        )}
      </p>
      {move.length > 0 ? (
        <ul aria-label="옮길 Pod" className="flex flex-col divide-y divide-line rounded-md border border-line bg-surface">
          {move.map((p) => {
            const [text, tone] = RESULT[p.result ?? "skipped"];
            return (
              <li key={p.uid} className="grid gap-x-3 px-3 py-1.5 sm:grid-cols-[minmax(0,1fr)_minmax(0,0.7fr)_minmax(0,0.7fr)_auto]">
                <span className="truncate font-semibold">
                  {p.namespace}/{p.name}
                </span>
                <span className="truncate text-xs leading-5 text-ink-3">
                  {p.owner ?? "관리자 없음"}
                  {p.localData ? " · 로컬 데이터" : ""}
                </span>
                <span className="truncate text-xs leading-5">{done ? null : <><span className="sr-only">갈 곳 </span><DestText d={dests.get(p.uid)} /></>}</span>
                <span className={`text-xs leading-5 font-semibold ${tone}`}>{done ? (DONE[p.result ?? "skipped"] ?? text) : text}</span>
              </li>
            );
          })}
        </ul>
      ) : (
        <p className="text-ink-2">옮길 Pod 가 없습니다.</p>
      )}
      <ul className="flex list-disc flex-col gap-1 pl-5 text-ink-2">
        {hidden > 0 ? <li>볼 권한이 없는 Pod {hidden}개도 옮깁니다.</li> : null}
        {stays.length > 0 ? <li>{stays.map(([label, n]) => `${label} ${n}개`).join(", ")}는 노드에 남습니다.</li> : null}
        {data.omitted > 0 ? <li>Pod 가 많아 {data.omitted}개는 이번에 다루지 않습니다. 끝난 뒤 다시 비우세요.</li> : null}
        {move.some((p) => p.result === "blocked") ? <li>PDB 가 막은 Pod 는 다른 Pod 가 준비되면 다시 비울 때 옮겨집니다.</li> : null}
        {!done && move.length > 0 ? <li>갈 곳은 Pod 마다 따로 계산했습니다(요청·taint·노드 선택자). 여러 Pod 가 한 노드로 몰리면 자리가 모자랄 수 있습니다.{move.length > DEST_MAX ? ` 앞의 ${DEST_MAX}개만 계산했습니다.` : ""}</li> : null}
      </ul>
      {!done && (move.some((p) => p.unmanaged) || unmanaged) ? (
        <label className="flex items-center gap-2">
          <input type="checkbox" checked={unmanaged} onChange={(e) => {
              setState({ at: "checking" });
              setUnmanaged(e.target.checked);
            }} />
          관리자 없는 Pod 도 옮기기 (다시 생기지 않습니다)
        </label>
      ) : null}
      {!done && (move.some((p) => p.localData) || localData) ? (
        <label className="flex items-center gap-2">
          <input type="checkbox" checked={localData} onChange={(e) => {
              setState({ at: "checking" });
              setLocalData(e.target.checked);
            }} />
          로컬 데이터(emptyDir)가 있는 Pod 도 옮기기 (데이터가 사라집니다)
        </label>
      ) : null}
      <DialogActions>
        {done ? null : (
          <button type="button" disabled={state.at === "running"} onClick={() => void run(data)} className={PRIMARY}>
            {state.at === "running" ? "옮기는 중" : willMove > 0 ? `${willMove}개 옮기고 비우기` : "새 배치만 멈추기"}
          </button>
        )}
        <button type="button" disabled={state.at === "running"} onClick={onClose} className={BUTTON}>
          {done ? "닫기" : "취소"}
        </button>
      </DialogActions>
    </div>
  );
}
