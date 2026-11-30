import { memo, useCallback, useEffect, useMemo, useRef } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  Background,
  BackgroundVariant,
  Controls,
  Handle,
  MiniMap,
  Position,
  ReactFlow,
  ReactFlowProvider,
  useReactFlow,
  type Edge,
  type Node,
  type NodeProps,
} from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import { graphQuery } from "../../api/queries";
import type { EdgeType, GraphEdge, GraphNode, Kind, Status } from "../../api/types";
import { ChevronLeftIcon, ChevronRightIcon, FitIcon, WarnIcon } from "../../components/icons";
import { EmptyState, ErrorState, SkeletonBlock, Toggle } from "../../components/States";
import { StatusIcon } from "../../components/StatusIcon";
import { STATUS_BG, STATUS_SOFT_BG, STATUS_TEXT } from "../../components/statusClasses";
import { edgeId, filterGraph, problemChains, problemOrder, structureKey } from "../../lib/graph";
import { KIND_FAMILY, KIND_SHORT, type KindFamily } from "../../lib/kinds";
import { useUrlState } from "../../lib/params";
import { STATUS_LABEL, isProblem } from "../../lib/status";
import { fitViewport, focusViewport, isNodeVisible, layoutEdges, type Positions } from "./layout";
import { NODE_H, NODE_W } from "./layout";
import { useMoments } from "../../lib/useMoments";
import { useGraphLayout } from "./useGraphLayout";

interface KData extends Record<string, unknown> {
  kind: Kind;
  name: string;
  namespace: string;
  status: Status;
  reason: string;
  /** 스스로는 멀쩡하지만 아래에 문제가 있으면, 그 아래에서 가장 나쁜 상태 */
  chain: Status | null;
  /** 보는 시점 무렵(또는 고른 구간)의 경고 이벤트 건수. 경고는 상태를 바꾸지 않을 수 있어 따로 표시한다 */
  warnings: number;
}
type KNode = Node<KData, "k8s">;

// 종류 계열마다 모서리 모양이 다르다 (색은 상태에만 쓴다).
const FAMILY_SHAPE: Record<KindFamily, string> = {
  workload: "rounded-lg",
  pod: "rounded-[22px]",
  network: "rounded-lg rounded-l-[26px]",
  config: "rounded-lg border-dotted",
  storage: "rounded-none",
  node: "rounded-none",
};
const STATUS_BORDER: Record<Status, string> = {
  error: "border-st-error",
  degraded: "border-st-degraded",
  pending: "border-st-pending",
  terminating: "border-st-terminating",
  healthy: "border-line-strong",
  unknown: "border-line-strong",
};
const CHAIN_TEXT = "아래에 문제 있음";

function WarnBadge({ n }: { n: number }) {
  if (n === 0) return null;
  return (
    <span title={`이 무렵 경고 이벤트 ${n}건`} className="tnum absolute -top-2.5 -right-2 z-10 inline-flex h-6 items-center gap-1 rounded-full border-2 border-st-degraded bg-surface px-1.5 text-xs font-bold text-st-degraded">
      <WarnIcon width={12} height={12} />
      {n}
    </span>
  );
}

const K8sNode = memo(function K8sNode({ data, selected }: NodeProps<KNode>) {
  const bad = isProblem(data.status);
  const title = `${data.kind} ${data.namespace ? `${data.namespace}/` : ""}${data.name}, ${STATUS_LABEL[data.status]}${data.reason ? ` (${data.reason})` : ""}`;
  const shape = FAMILY_SHAPE[KIND_FAMILY[data.kind]];
  const ring = selected ? "outline-[3px] outline-offset-[5px] outline-accent outline-solid" : "";
  const handles = (
    <>
      <Handle type="target" position={Position.Left} isConnectable={false} />
      <Handle type="source" position={Position.Right} isConnectable={false} />
    </>
  );

  if (bad) {
    // 문제 리소스: 상태색으로 채운 띠, 굵은 이름, 이유를 글로, 바깥에 후광.
    return (
      <>
      <WarnBadge n={data.warnings} />
      <div title={title} className={`halo ${data.status === "error" ? "halo-strong" : ""} flex h-full w-full overflow-hidden border-2 ${shape} ${STATUS_BORDER[data.status]} ${STATUS_TEXT[data.status]} ${STATUS_SOFT_BG[data.status]} ${ring}`}>
        {handles}
        <span className={`flex w-10 shrink-0 items-center justify-center ${STATUS_BG[data.status]}`}>
          <StatusIcon status={data.status} size={22} className="!text-surface" />
        </span>
        <span className="flex min-w-0 flex-1 flex-col justify-center py-1 pr-3 pl-2.5">
          <span className="line-clamp-2 text-sm leading-[17px] font-bold break-all text-ink">
            <span className="mr-1.5 text-xs font-semibold text-ink-2">{KIND_SHORT[data.kind] ?? data.kind}</span>
            {data.name}
          </span>
          <span className="truncate text-sm leading-[18px] font-bold">{data.reason || STATUS_LABEL[data.status]}</span>
        </span>
      </div>
      </>
    );
  }

  const chain = data.chain;
  return (
    <div
      data-warnings={data.warnings || undefined}
      title={chain ? `${title}. ${CHAIN_TEXT}` : title}
      className={`flex h-full w-full items-center gap-2.5 px-3 ${shape} ${
        chain ? `border-2 bg-surface ${STATUS_BORDER[chain]}` : data.status === "terminating" ? `border border-dashed bg-surface ${STATUS_BORDER[data.status]}` : "border border-line bg-surface"
      } ${ring}`}
    >
      {handles}
      <WarnBadge n={data.warnings} />
      <StatusIcon status={data.status} size={chain ? 16 : 14} className={chain || data.status !== "healthy" ? "" : "opacity-60"} />
      <span className="flex min-w-0 flex-1 flex-col justify-center">
        <span className={`line-clamp-2 text-sm leading-[18px] break-all ${chain ? "font-bold text-ink" : "font-medium text-ink-2"}`}>
          <span className="mr-1.5 text-xs font-semibold text-ink-3">{KIND_SHORT[data.kind] ?? data.kind}</span>
          {data.name}
        </span>
        {chain ? <span className={`truncate text-xs font-semibold ${STATUS_TEXT[chain]}`}>{CHAIN_TEXT}</span> : data.status === "terminating" || data.status === "unknown" ? <span className={`truncate text-xs font-medium ${STATUS_TEXT[data.status]}`}>{STATUS_LABEL[data.status]}</span> : null}
      </span>
    </div>
  );
});

const NODE_TYPES = { k8s: K8sNode };
const HANDLES: KNode["handles"] = [
  { type: "target", position: Position.Left, x: 0, y: NODE_H / 2, width: 1, height: 1 },
  { type: "source", position: Position.Right, x: NODE_W, y: NODE_H / 2, width: 1, height: 1 },
];

const EDGE_STYLE: Record<EdgeType, { stroke: string; strokeWidth: number; strokeDasharray?: string; opacity?: number }> = {
  owns: { stroke: "var(--line-strong)", strokeWidth: 1.5 },
  selects: { stroke: "var(--line-strong)", strokeWidth: 1.5, strokeDasharray: "6 5" },
  runsOn: { stroke: "var(--ink-3)", strokeWidth: 1.5, strokeDasharray: "2 5" },
  binds: { stroke: "var(--line-strong)", strokeWidth: 1.5, strokeDasharray: "12 4 2 4" },
};
const EDGE_LABEL: Record<EdgeType, string> = {
  owns: "소유",
  selects: "Service 가 Pod 선택",
  runsOn: "Pod 이 Node 에서 실행 (고른 리소스만)",
  binds: "PVC 와 PV 연결",
};
const EDGE_TYPES_ORDER: readonly EdgeType[] = ["owns", "selects", "runsOn", "binds"];

/**
 * 갱신마다 노드 객체를 새로 만들면 React Flow 가 전부 다시 그린다.
 * uid 별로 이전 객체를 기억해 두고, 위치·상태·선택이 그대로면 같은 객체를 돌려준다.
 * 전부 그대로면 배열 자체도 이전 것을 돌려준다.
 */
/* eslint-disable react-hooks/refs -- 이전 결과와 비교하려는 캐시다. 같은 입력이면 같은 출력이라 렌더 결과에는 영향이 없다. */
function useStableNodes(nodes: readonly GraphNode[], positions: Positions, selectedUid: string | null, chains: ReadonlyMap<string, Status>, warnings: ReadonlyMap<string, number>): KNode[] {
  const cache = useRef<{ byId: Map<string, KNode>; list: KNode[] }>({ byId: new Map(), list: [] });
  return useMemo(() => {
    const prev = cache.current;
    const byId = new Map<string, KNode>();
    const list: KNode[] = [];
    let changed = false;
    for (const n of nodes) {
      const pos = positions.get(n.uid);
      if (!pos) continue; // 새 배치를 기다리는 노드
      const selected = n.uid === selectedUid;
      const chain = chains.get(n.uid) ?? null;
      const warned = warnings.get(n.uid) ?? 0;
      const old = prev.byId.get(n.uid);
      let node: KNode;
      if (
        old &&
        old.position.x === pos.x &&
        old.position.y === pos.y &&
        old.selected === selected &&
        old.data.status === n.status &&
        old.data.reason === n.reason &&
        old.data.chain === chain &&
        old.data.warnings === warned &&
        old.data.name === n.name
      ) {
        node = old;
      } else {
        changed = true;
        node = {
          id: n.uid,
          type: "k8s",
          position: { x: pos.x, y: pos.y },
          width: NODE_W,
          height: NODE_H,
          handles: HANDLES,
          sourcePosition: Position.Right,
          targetPosition: Position.Left,
          selected,
          zIndex: isProblem(n.status) ? 2 : 0,
          data: { kind: n.kind, name: n.name, namespace: n.namespace, status: n.status, reason: n.reason, chain, warnings: warned },
        };
      }
      byId.set(n.uid, node);
      list.push(node);
    }
    if (!changed && list.length === prev.list.length && list.every((n, i) => n === prev.list[i])) return prev.list;
    cache.current = { byId, list };
    return list;
  }, [nodes, positions, selectedUid, chains, warnings]);
}
/* eslint-enable react-hooks/refs */

function buildEdges(edges: readonly GraphEdge[], positions: Positions): Edge[] {
  const out: Edge[] = [];
  for (const e of edges) {
    if (!positions.has(e.source) || !positions.has(e.target)) continue;
    out.push({ id: edgeId(e), source: e.source, target: e.target, style: EDGE_STYLE[e.type], focusable: false, selectable: false, data: { type: e.type } });
  }
  return out;
}

function highlight(e: Edge): Edge {
  return { ...e, zIndex: 5, style: { ...e.style, stroke: "var(--accent)", strokeWidth: 2.2, opacity: 1 } };
}

function Legend() {
  return (
    <details className="absolute top-2 left-2 z-10 rounded-md border border-line bg-surface text-xs text-ink-2 shadow-pop">
      <summary className="cursor-pointer px-2.5 py-1.5 text-sm font-semibold text-ink select-none">범례</summary>
      <div className="flex flex-col gap-1.5 border-t border-line px-3 py-2">
      {EDGE_TYPES_ORDER.map((t) => (
        <span key={t} className="inline-flex items-center gap-2 whitespace-nowrap">
          <svg width="30" height="8" aria-hidden>
            <line x1="1" x2="29" y1="4" y2="4" {...EDGE_STYLE[t]} stroke="var(--ink-2)" strokeWidth={1.8} />
          </svg>
          {EDGE_LABEL[t]}
        </span>
      ))}
      <span className="inline-flex items-center gap-2 whitespace-nowrap">
        <svg width="30" height="8" aria-hidden>
          <line x1="1" x2="29" y1="4" y2="4" stroke="var(--st-error)" strokeWidth={3} />
        </svg>
        문제까지 이어지는 소유 관계
      </span>
      <span className="inline-flex items-center gap-2 whitespace-nowrap">
        <span className="inline-flex w-[30px] justify-center text-st-degraded">
          <WarnIcon width={13} height={13} />
        </span>
        숫자: 보는 시점 무렵의 경고 이벤트 수
      </span>
      </div>
    </details>
  );
}

const STATUS_VAR: Record<Status, string> = {
  error: "var(--st-error)",
  degraded: "var(--st-degraded)",
  pending: "var(--st-pending)",
  terminating: "var(--st-terminating)",
  healthy: "var(--st-healthy)",
  unknown: "var(--st-unknown)",
};

const MINIMAP_COLOR: Record<Status, string> = {
  error: "var(--st-error)",
  degraded: "var(--st-degraded)",
  pending: "var(--st-pending)",
  terminating: "var(--st-terminating)",
  healthy: "var(--line-strong)",
  unknown: "var(--line)",
};
const minimapColor = (n: KNode) => MINIMAP_COLOR[n.data.status];
const PRO_OPTIONS = { hideAttribution: false };
const AUTO_FIT = { padding: 28, minZoom: 0.95, maxZoom: 1.1 };
const FULL_FIT = { padding: 28, minZoom: 0.04, maxZoom: 1 };

function GraphInner() {
  const [url, update] = useUrlState();
  const query = useQuery(graphQuery(url.namespace, url.at, url.problemsOnly));
  const flow = useReactFlow<KNode, Edge>();

  const rawNodes = query.data?.nodes;
  const rawEdges = query.data?.edges;
  const filtered = useMemo(
    () => filterGraph(rawNodes ?? [], rawEdges ?? [], { hideEmptyReplicaSets: !url.showEmptyRs, hideIsolated: !url.showIsolated }),
    [rawNodes, rawEdges, url.showEmptyRs, url.showIsolated],
  );
  // 배치와 "구조 키" 에는 runsOn 을 넣지 않는다 (layoutEdges 설명 참고). Pod 이 스케줄돼도 다시 배치하지 않는다.
  const structural = useMemo(() => layoutEdges(filtered.edges), [filtered.edges]);
  const key = useMemo(() => structureKey(filtered.nodes, structural), [filtered.nodes, structural]);
  const layout = useGraphLayout(key, filtered.nodes, structural);

  const chains = useMemo(() => problemChains(filtered.nodes, filtered.edges), [filtered.nodes, filtered.edges]);
  const problems = useMemo(() => problemOrder(filtered.nodes), [filtered.nodes]);
  const around = useMoments();
  const nodes = useStableNodes(filtered.nodes, layout.positions, url.uid, chains, around.warnings);
  const warnTotal = useMemo(() => [...around.warnings.values()].reduce((a, b) => a + b, 0), [around.warnings]);

  // 간선은 배치(=구조)가 바뀔 때만 다시 만든다. 선택된 노드에 닿은 간선만 굵게 바꾼다.
  // eslint-disable-next-line react-hooks/exhaustive-deps -- 구조 키가 같으면 간선 집합도 같다
  const baseEdges = useMemo(() => buildEdges(structural, layout.positions), [layout.key, layout.positions]);
  const allEdges = filtered.edges;
  const statusOf = useMemo(() => new Map(filtered.nodes.map((n) => [n.uid, n.status])), [filtered.nodes]);
  const edges = useMemo(() => {
    const uid = url.uid;
    const out = baseEdges.map((e) => {
      if (uid && (e.source === uid || e.target === uid)) return highlight(e);
      // 문제 리소스까지 내려가는 소유 관계는 그 상태색으로 굵게 그린다.
      if (e.data?.type !== "owns") return e;
      const target = statusOf.get(e.target);
      const tone = target !== undefined && isProblem(target) ? target : chains.get(e.target);
      return tone ? { ...e, zIndex: 3, style: { ...e.style, stroke: STATUS_VAR[tone], strokeWidth: 3 } } : e;
    });
    if (!uid) return out;
    // Pod → Node 는 고른 리소스의 것만 그린다 (전부 그리면 Node 로 선이 수백 개 몰린다).
    const runsOn = allEdges.filter((e) => e.type === "runsOn" && (e.source === uid || e.target === uid));
    for (const e of buildEdges(runsOn, layout.positions)) out.push(highlight(e));
    return out;
  }, [baseEdges, allEdges, layout.positions, url.uid, statusOf, chains]);

  // --- 화면 맞춤: 범위(네임스페이스/필터)가 바뀐 뒤 첫 배치에서만 자동으로 맞춘다. 갱신 때는 사용자의 시야를 건드리지 않는다.
  const scopeToken = `${url.namespace ?? ""}|${url.problemsOnly}|${url.showEmptyRs}|${url.showIsolated}`;
  const fitted = useRef<string | null>(null);
  const clickedInGraph = useRef<string | null>(null);
  const hasNodes = nodes.length > 0;
  const selectedUid = url.uid;

  const paneRef = useRef<HTMLDivElement>(null);
  // 고른 리소스의 소유자들이 놓인 자리 (시야를 잡을 때 같이 보이게 한다).
  const chainPositions = useCallback(
    (uid: string) => {
      const out: Array<{ x: number; y: number }> = [];
      let cur = uid;
      for (let depth = 0; depth < 6; depth += 1) {
        const up = allEdges.find((e) => e.type === "owns" && e.target === cur);
        if (!up) break;
        const pos = layout.positions.get(up.source);
        if (pos) out.push(pos);
        cur = up.source;
      }
      return out;
    },
    [allEdges, layout.positions],
  );
  // React Flow 의 fitView 는 노드 변경 콜백에 기대므로(여기서는 노드를 직접 관리한다) 시야를 직접 계산한다.
  const fitTo = useCallback(
    (opts: { padding: number; minZoom: number; maxZoom: number }, duration?: number) => {
      const pane = paneRef.current;
      if (!pane) return null;
      const size = { width: pane.clientWidth, height: pane.clientHeight };
      const vp = fitViewport(layout.positions.values(), size, opts);
      if (vp) void flow.setViewport(vp, { duration });
      return vp ? { vp, size } : null;
    },
    [flow, layout.positions],
  );

  useEffect(() => {
    if (!hasNodes || layout.pending || fitted.current === scopeToken) return;
    const id = requestAnimationFrame(() => {
      fitted.current = scopeToken;
      const fit = fitTo(AUTO_FIT);
      // 큰 그래프는 글자가 읽히는 배율까지만 줄인다. 그래서 고른 리소스가 화면 밖이면 그쪽으로 옮긴다.
      const target = selectedUid ? layout.positions.get(selectedUid) : undefined;
      if (fit && target && selectedUid && !isNodeVisible(target, fit.vp, fit.size)) {
        void flow.setViewport(focusViewport(target, chainPositions(selectedUid), fit.size, fit.vp.zoom));
      }
    });
    return () => cancelAnimationFrame(id);
  }, [hasNodes, layout.pending, layout.positions, scopeToken, selectedUid, flow, fitTo, chainPositions]);

  // 목록·피드에서 고른 리소스로 시야를 옮긴다 (그래프 안에서 누른 것은 이미 보이므로 그대로 둔다).
  const centeredFor = useRef<string | null>(selectedUid);
  useEffect(() => {
    if (centeredFor.current === selectedUid) return;
    centeredFor.current = selectedUid;
    if (!selectedUid || clickedInGraph.current === selectedUid) return;
    const target = layout.positions.get(selectedUid);
    const pane = paneRef.current;
    if (target && pane) {
      const size = { width: pane.clientWidth, height: pane.clientHeight };
      void flow.setViewport(focusViewport(target, chainPositions(selectedUid), size, Math.max(flow.getZoom(), 1)), { duration: 250 });
    }
  }, [selectedUid, layout.positions, flow, chainPositions]);

  const onNodeClick = useCallback(
    (_: unknown, node: KNode) => {
      clickedInGraph.current = node.id;
      update({ uid: node.id }, { replace: false });
    },
    [update],
  );

  const fitAll = useCallback(() => void fitTo(FULL_FIT, 250), [fitTo]);

  // "문제 N건": 누를 때마다 다음(또는 이전) 문제 리소스를 고르고 그쪽으로 시야를 옮긴다.
  const problemIndex = problems.findIndex((n) => n.uid === selectedUid);
  const cycleProblem = useCallback(
    (dir: 1 | -1) => {
      if (problems.length === 0) return;
      const next = problemIndex < 0 ? (dir > 0 ? 0 : problems.length - 1) : (problemIndex + dir + problems.length) % problems.length;
      const target = problems[next];
      if (!target) return;
      clickedInGraph.current = null;
      update({ uid: target.uid }, { replace: selectedUid !== null && problemIndex >= 0 });
    },
    [problems, problemIndex, selectedUid, update],
  );

  const hiddenTotal = filtered.hiddenReplicaSets + filtered.hiddenIsolated;

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex min-h-12 shrink-0 flex-wrap items-center gap-x-5 gap-y-1.5 border-b border-line bg-surface px-5 py-2">
        {query.data ? (
          problems.length > 0 ? (
            <div className="flex items-center overflow-hidden rounded-md border-2 border-st-error text-st-error" role="group" aria-label="문제 리소스 차례로 보기">
              <button type="button" onClick={() => cycleProblem(-1)} aria-label="이전 문제 리소스" title="이전 문제 리소스" className="inline-flex h-8 w-8 items-center justify-center hover:bg-st-error-soft">
                <ChevronLeftIcon width={15} height={15} />
              </button>
              <button type="button" onClick={() => cycleProblem(1)} title="누를 때마다 다음 문제 리소스로 이동합니다" className="tnum inline-flex h-8 items-center gap-2 border-x-2 border-st-error bg-st-error-soft px-3 text-sm font-bold">
                문제 {problems.length.toLocaleString("ko-KR")}건
                {problemIndex >= 0 ? (
                  <span className="font-semibold">
                    {problemIndex + 1}번째 보는 중
                  </span>
                ) : (
                  <span className="font-semibold">차례로 보기</span>
                )}
              </button>
              <button type="button" onClick={() => cycleProblem(1)} aria-label="다음 문제 리소스" title="다음 문제 리소스" className="inline-flex h-8 w-8 items-center justify-center hover:bg-st-error-soft">
                <ChevronRightIcon width={15} height={15} />
              </button>
            </div>
          ) : (
            <span className="inline-flex h-8 items-center gap-2 rounded-md bg-st-healthy-soft px-3 text-sm font-bold text-st-healthy">
              <StatusIcon status="healthy" size={16} decorative />
              {url.at === null ? "문제 없음" : "이 시각에 문제 상태인 리소스 없음"}
            </span>
          )
        ) : null}
        {warnTotal > 0 ? (
          <span className="inline-flex h-8 items-center gap-2 rounded-md bg-st-degraded-soft px-3 text-sm font-bold text-st-degraded" title="경고 이벤트는 리소스의 상태를 바꾸지 않을 수 있습니다. 그래프에서는 숫자 표시로, 아래 목록에서는 내용으로 볼 수 있습니다.">
            <WarnIcon width={15} height={15} />
            {url.clip ? "이 구간" : "이 무렵"} 경고 {warnTotal.toLocaleString("ko-KR")}건
          </span>
        ) : null}
        <Toggle checked={url.problemsOnly} onChange={(v) => update({ problemsOnly: v })} title="오류·저하·대기 상태인 리소스와 그 소유자만 봅니다">
          문제 있는 것만
        </Toggle>
        <Toggle checked={!url.showEmptyRs} onChange={(v) => update({ showEmptyRs: !v })} title="Pod 이 없는 ReplicaSet (지난 롤아웃의 흔적) 을 숨깁니다">
          빈 ReplicaSet 숨기기
        </Toggle>
        <Toggle checked={!url.showIsolated} onChange={(v) => update({ showIsolated: !v })} title="다른 리소스와 관계가 없는 것 (ConfigMap 등) 을 숨깁니다. 문제 상태인 것은 항상 보입니다">
          관계 없는 리소스 숨기기
        </Toggle>
        <span className="tnum ml-auto flex items-center gap-3 text-xs text-ink-3">
          {query.data ? (
            <span>
              리소스 {filtered.nodes.length.toLocaleString("ko-KR")}개, 관계 {filtered.edges.length.toLocaleString("ko-KR")}개
              {hiddenTotal > 0 ? `, 숨김 ${hiddenTotal.toLocaleString("ko-KR")}개` : ""}
            </span>
          ) : null}
          {layout.pending && hasNodes ? <span role="status">배치 다시 계산 중…</span> : null}
          {query.isError && query.data ? <span className="font-semibold text-st-error">갱신 실패, 이전 결과 표시 중</span> : null}
          <button type="button" onClick={fitAll} className="inline-flex h-8 items-center gap-1.5 rounded-md border border-line-strong px-2.5 text-sm font-semibold text-ink hover:bg-raised">
            <FitIcon width={14} height={14} />
            전체 보기
          </button>
        </span>
      </div>
      {query.data?.truncated ? (
        <p className="shrink-0 border-b border-line bg-st-degraded-soft px-5 py-2 text-sm font-medium text-st-degraded">
          리소스가 2,000개를 넘어 일부만 그렸습니다. 네임스페이스를 고르거나 '문제 있는 것만' 을 켜서 범위를 좁히세요.
        </p>
      ) : null}
      <div ref={paneRef} className="relative min-h-0 flex-1 bg-bg">
        {query.isPending ? (
          <div className="p-4">
            <SkeletonBlock className="h-40 w-full" />
          </div>
        ) : query.isError && !query.data ? (
          <ErrorState error={query.error} onRetry={() => void query.refetch()} />
        ) : filtered.nodes.length === 0 ? (
          url.problemsOnly ? (
            <EmptyState
              title="문제 있는 리소스가 없습니다"
              hint="이 시점에는 오류·저하·대기 상태인 리소스가 없습니다."
              action={
                <button type="button" onClick={() => update({ problemsOnly: false })} className="inline-flex h-9 items-center rounded-md border border-line-strong bg-surface px-3 text-sm font-bold hover:bg-raised">
                  전체 리소스 보기
                </button>
              }
            />
          ) : (
            <EmptyState
              title="그릴 관계가 없습니다"
              hint={hiddenTotal > 0 ? `숨긴 리소스가 ${hiddenTotal}개 있습니다. 위의 숨기기 스위치를 꺼 보세요.` : "이 시점에 수집된 리소스가 없습니다."}
            />
          )
        ) : !hasNodes ? (
          <div className="flex h-full items-center justify-center text-base text-ink-2" role="status">
            그래프 배치를 계산하는 중…
          </div>
        ) : (
          <ReactFlow<KNode, Edge>
            nodes={nodes}
            edges={edges}
            nodeTypes={NODE_TYPES}
            onNodeClick={onNodeClick}
            nodesDraggable={false}
            nodesConnectable={false}
            nodesFocusable
            edgesFocusable={false}
            elementsSelectable
            onlyRenderVisibleElements
            minZoom={0.04}
            maxZoom={1.75}
            proOptions={PRO_OPTIONS}
            attributionPosition="top-right"
            aria-label="리소스 관계 그래프"
          >
            <Background variant={BackgroundVariant.Dots} gap={26} size={1.2} color="var(--line)" />
            <Controls showInteractive={false} showFitView={false} position="bottom-right" aria-label="확대/축소" />
            {nodes.length > 60 ? <MiniMap<KNode> pannable zoomable position="bottom-left" nodeColor={minimapColor} nodeStrokeWidth={0} maskColor="color-mix(in srgb, var(--bg) 70%, transparent)" bgColor="var(--surface)" style={{ width: 200, height: 128 }} ariaLabel="미니맵" /> : null}
          </ReactFlow>
        )}
        <Legend />
      </div>
    </div>
  );
}

export default function GraphView() {
  return (
    <ReactFlowProvider>
      <GraphInner />
    </ReactFlowProvider>
  );
}
