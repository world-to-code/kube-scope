// 그래프 배치는 수백 ms ~ 수 초가 걸릴 수 있어 메인 스레드 밖에서 돈다.
import ELK from "elkjs/lib/elk.bundled.js";
import { NODE_H, NODE_W, fallbackLayout, type LayoutRequest, type LayoutResponse } from "./layout";

const elk = new ELK();

const OPTIONS: Record<string, string> = {
  "elk.algorithm": "layered",
  "elk.direction": "RIGHT",
  "elk.spacing.nodeNode": "16",
  "elk.layered.spacing.nodeNodeBetweenLayers": "72",
  "elk.spacing.componentComponent": "40",
  "elk.layered.considerModelOrder.strategy": "NODES_AND_EDGES",
  "elk.layered.considerModelOrder.components": "MODEL_ORDER",
  "elk.layered.nodePlacement.strategy": "LINEAR_SEGMENTS",
  "elk.layered.crossingMinimization.strategy": "LAYER_SWEEP",
  "elk.separateConnectedComponents": "true",
  "elk.aspectRatio": "1.7",
  "elk.edgeRouting": "POLYLINE",
};

interface WorkerScope {
  onmessage: ((e: MessageEvent<LayoutRequest>) => void) | null;
  postMessage: (msg: LayoutResponse) => void;
}
const scope = self as unknown as WorkerScope;

scope.onmessage = (e) => {
  const req = e.data;
  elk
    .layout({
      id: "root",
      layoutOptions: OPTIONS,
      children: req.nodes.map((n) => ({ id: n.id, width: NODE_W, height: NODE_H })),
      edges: req.edges.map((edge, i) => ({ id: `e${i}`, sources: [edge.source], targets: [edge.target] })),
    })
    .then((res) => {
      const positions: LayoutResponse["positions"] = (res.children ?? []).map((c) => [c.id, Math.round(c.x ?? 0), Math.round(c.y ?? 0)]);
      scope.postMessage({ id: req.id, positions });
    })
    .catch((err: unknown) => {
      scope.postMessage({ id: req.id, positions: fallbackLayout(req.nodes), error: err instanceof Error ? err.message : String(err) });
    });
};
