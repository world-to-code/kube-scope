import { useEffect, useState } from "react";
import type { GraphEdge, GraphNode } from "../../api/types";
import { fallbackLayout, toLayoutInput, type LayoutResponse, type Positions } from "./layout";

interface LayoutState {
  key: string;
  positions: Positions;
}

const EMPTY: LayoutState = { key: "", positions: new Map() };

let worker: Worker | null = null;
let workerBroken = false;
let seq = 0;

function getWorker(): Worker | null {
  if (workerBroken || typeof Worker === "undefined") return null;
  if (!worker) {
    try {
      worker = new Worker(new URL("./layout.worker.ts", import.meta.url), { type: "module" });
    } catch {
      workerBroken = true;
      return null;
    }
  }
  return worker;
}

function toMap(positions: LayoutResponse["positions"]): Positions {
  const m = new Map<string, { x: number; y: number }>();
  for (const [id, x, y] of positions) m.set(id, { x, y });
  return m;
}

/**
 * `key`(노드·간선 집합)가 바뀔 때만 배치를 다시 계산한다. 상태만 바뀐 갱신에서는 아무 일도 하지 않는다.
 * 새 배치가 올 때까지는 이전 배치를 그대로 돌려줘 화면이 비지 않는다.
 */
export function useGraphLayout(key: string, nodes: readonly GraphNode[], edges: readonly GraphEdge[]): LayoutState & { pending: boolean } {
  const [state, setState] = useState<LayoutState>(EMPTY);

  useEffect(() => {
    if (nodes.length === 0) return;
    const input = toLayoutInput(nodes, edges);
    const w = getWorker();
    if (!w) {
      const id = window.setTimeout(() => setState({ key, positions: toMap(fallbackLayout(input.nodes)) }), 0);
      return () => window.clearTimeout(id);
    }
    seq += 1;
    const id = seq;
    const onMessage = (e: MessageEvent<LayoutResponse>) => {
      if (e.data.id !== id) return;
      setState({ key, positions: toMap(e.data.positions) });
    };
    const onError = () => {
      workerBroken = true;
      setState({ key, positions: toMap(fallbackLayout(input.nodes)) });
    };
    w.addEventListener("message", onMessage);
    w.addEventListener("error", onError);
    w.postMessage({ id, ...input });
    return () => {
      w.removeEventListener("message", onMessage);
      w.removeEventListener("error", onError);
    };
    // key 가 nodes/edges 의 구조를 대표한다. 상태만 바뀐 새 배열로는 다시 돌지 않는다.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  return { ...state, pending: nodes.length > 0 && state.key !== key };
}
