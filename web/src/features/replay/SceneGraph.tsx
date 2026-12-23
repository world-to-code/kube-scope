import { createContext, memo, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { Link } from "react-router";
import { useQuery } from "@tanstack/react-query";
import { Background, BackgroundVariant, Controls, Handle, Position, ReactFlow, ReactFlowProvider, useReactFlow, useStore, type Edge, type EdgeProps, type Node, type NodeProps } from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import { resourceUsageQuery } from "../../api/queries";
import type { Status } from "../../api/types";
import { CloseIcon, FitIcon, WarnIcon } from "../../components/icons";
import { KindBadge } from "../../components/KindBadge";
import { Sparkline } from "../../components/Sparkline";
import { StatusIcon, StatusPill } from "../../components/StatusIcon";
import { STATUS_TEXT } from "../../components/statusClasses";
import { useElementSize } from "../../lib/hooks";
import { kindShape } from "../../lib/kindShape";
import { ShapeLayers } from "../../components/ShapeLayers";
import { KindGlyph } from "../../components/KindGlyph";
import { KIND_SHORT, namespaceLabel, namespaceParam } from "../../lib/kinds";
import { stepLine } from "../../lib/feedText";
import { formatElapsed } from "../../lib/replay";
import { lastAtOrBefore, STAGES, sceneAt, sceneLayoutInput, sceneTimes, type NodeView, type SceneNode, type SceneView } from "../../lib/scene";
import { STATUS_LABEL, isProblem } from "../../lib/status";
import { formatClock, parseTime, toIso } from "../../lib/time";
import { formatUsage, indexUsage, METRIC_LABEL, pointsOf, type UsageMetric, type UsagePoint } from "../../lib/usage";
import { HANDLES, LEFT_HANDLE, TREE_HANDLE, TREE_X, buildLaneEdges, edgePath, type ElbowData } from "../explorer/edges";
import { FRAME_HEADER, LANE_HEADER, laneLayout, type Frame, type Lane } from "../explorer/lanes";
import { NODE_H, NODE_W, fitViewport } from "../explorer/layout";
import { useView } from "./view";

const METRICS: readonly UsageMetric[] = ["cpu", "memory"];
const tone = (s: Status) => `var(--st-${s})`;

type Usage = Record<UsageMetric, { value: number; peak: number } | null>;
interface SceneState {
  view: SceneView;
  usage: ReadonlyMap<string, Usage>;
  selected: string | null;
  select: (uid: string | null) => void;
}
const SceneContext = createContext<SceneState | null>(null);
function useScene(): SceneState {
  const v = useContext(SceneContext);
  if (!v) throw new Error("SceneContext 안에서만 그릴 수 있습니다");
  return v;
}

type ResourceNode = Node<{ node: SceneNode }, "resource">;
type LaneNode = Node<{ lane: Lane }, "lane">;
type FrameNode = Node<{ frame: Frame }, "frame">;
type AnyNode = ResourceNode | LaneNode | FrameNode;

// ---- 리소스 ----

function Shape({ node, v, selected }: { node: SceneNode; v: NodeView; selected: boolean }) {
  const shape = kindShape(node.kind, NODE_W, NODE_H);
  const bad = isProblem(v.status);
  const color = bad || v.status === "terminating" ? tone(v.status) : v.impact ? tone(v.impact) : "var(--ink-3)";
  const burst = v.pulse && v.pulse.kind !== "died" ? (v.pulse.kind === "born" ? "var(--accent)" : tone(v.status)) : null;
  return (
    <svg width={NODE_W} height={NODE_H} viewBox={`0 0 ${NODE_W} ${NODE_H}`} aria-hidden className="absolute inset-0 overflow-visible" strokeLinejoin="round">
      {burst && v.pulse ? (
        <g key={`${v.pulse.kind}${v.pulse.at}`} fill="none" stroke={burst}>
          <path d={shape.body} className="scene-burst" />
          <path d={shape.body} className="scene-burst scene-burst-late" />
        </g>
      ) : null}
      {v.status === "error" || v.status === "degraded" ? <path d={shape.body} fill="none" stroke={color} strokeWidth={14} opacity={0.22} className="shape-pulse" /> : null}
      {selected ? (
        <>
          <path d={shape.body} fill="none" stroke="var(--accent)" strokeWidth={11} />
          <path d={shape.body} fill="none" stroke="var(--bg)" strokeWidth={5} />
        </>
      ) : null}
      <g fill="var(--surface)" stroke={color} color={color} strokeWidth={bad ? 2.5 : v.impact ? 2 : 1.2} strokeDasharray={v.status === "terminating" ? "5 4" : undefined}>
        <ShapeLayers shape={shape} bodyFill={bad ? `var(--st-${v.status}-soft)` : undefined} bodyClass={v.status === "pending" ? "scene-wait" : undefined} dashedBody={v.status !== "terminating"} />
      </g>
    </svg>
  );
}

const usageText = (u: Usage) => METRICS.map((m) => (u[m] ? `${METRIC_LABEL[m]} ${formatUsage(u[m].value, m)}` : "")).filter(Boolean);

const Card = memo(function Card({ node, v, usage, selected, onSelect }: { node: SceneNode; v: NodeView; usage: Usage | undefined; selected: boolean; onSelect: (uid: string | null) => void }) {
  const shape = kindShape(node.kind, NODE_W, NODE_H);
  const bad = isProblem(v.status);
  const alive = v.life === "alive";
  const shown = alive && usage && (usage.cpu || usage.memory) ? usage : null;
  const detail = bad ? v.reason || STATUS_LABEL[v.status] : v.status === "terminating" ? STATUS_LABEL[v.status] : v.impact ? "문제와 이어져 있음" : "";
  const color = bad || v.status === "terminating" ? STATUS_TEXT[v.status] : v.impact ? STATUS_TEXT[v.impact] : "";
  const facts = v.life === "unrecorded" ? "아직 기록 없음" : v.serves === "unknown" ? "Pod 연결 기록 없음" : v.serves !== null ? `Pod ${v.serves}개로 연결` : v.counts ? `준비 ${v.counts.was !== null ? `${v.counts.was} → ` : ""}${v.counts.ready}/${v.counts.desired}` : "";
  // 멀리서 보면 작은 글자는 읽히지 않는다. 종류와 상태, 이름만 크게 남긴다.
  const far = useStore((s) => s.transform[2] < FAR);
  const name = far && node.kind === "Pod" ? `…${node.name.split("-").slice(-1)[0] ?? node.name}` : node.name;
  const label = `${node.kind} ${node.name}, ${STATUS_LABEL[v.status]}${detail ? `, ${detail}` : ""}${v.phase ? `, ${v.phase}` : ""}${facts ? `, ${facts}` : ""}${shown ? `, ${usageText(shown).join(", ")}` : ""}`;
  return (
    <>
      <svg width={NODE_W} height={NODE_H} aria-hidden className="scene-ghost absolute inset-0 overflow-visible" style={{ opacity: v.ghost ? 0.4 : 0 }}>
        <path d={shape.body} fill="none" stroke="var(--ink-3)" strokeWidth={1.2} strokeDasharray="3 6" />
        <text x={NODE_W / 2} y={NODE_H / 2 + 4} textAnchor="middle" fontSize={12} fill="var(--ink-2)">
          {v.ghost ? (node.diedApprox ? "사라짐 (시각 모름)" : "지워짐") : ""}
        </text>
      </svg>
      <div className="scene-node relative h-full w-full" data-life={v.life} data-idle={v.counts?.desired === 0 && v.counts.ready === 0} data-uid={node.uid}>
        <Shape node={node} v={v} selected={selected && alive} />
        <button
          type="button"
          disabled={!alive}
          tabIndex={alive ? 0 : -1}
          aria-hidden={!alive}
          aria-pressed={selected}
          aria-label={label}
          title={label}
          onClick={() => onSelect(selected ? null : node.uid)}
          className="nodrag nopan pointer-events-auto relative block h-full w-full cursor-pointer text-left disabled:pointer-events-none"
        >
          <span
            key={v.pulse?.kind === "status" && v.status === "error" ? v.pulse.at : "still"}
            className={`flex h-full w-full items-center gap-2 ${v.pulse?.kind === "status" && v.status === "error" ? "scene-shake" : ""} ${node.kind === "Deployment" ? "pt-2.5" : node.kind === "ReplicaSet" ? "pt-1" : ""}`}
            style={{ paddingLeft: shape.padL + 2, paddingRight: shape.padR + 2 }}
          >
            <StatusIcon status={v.status} size={far ? 26 : bad ? 22 : 16} decorative />
            <span className="flex min-w-0 flex-1 flex-col justify-center">
              <span className={`flex items-baseline gap-1.5 font-semibold text-ink-3 ${far ? "text-[19px] leading-[22px]" : "text-xs leading-4"}`}>
                <span className="inline-flex shrink-0 items-center gap-1 self-center"><KindGlyph kind={node.kind} size={13} />{KIND_SHORT[node.kind] ?? node.kind}</span>
                {detail ? <span className={`truncate font-bold ${color}`}>{detail}</span> : null}
                {facts && !(far && detail) ? <span className={`tnum shrink-0 ${v.counts?.was != null ? "font-bold text-ink" : "text-ink-2"}`}>{facts}</span> : null}
                {v.phase && v.phase !== detail && alive && !(far && (detail || facts)) ? <span className="shrink-0 text-ink-2">{v.phase}</span> : null}
              </span>
              <span className={`text-ink ${far ? "truncate text-[25px] leading-[28px]" : `text-sm leading-4 ${shown || v.progress !== null ? "truncate" : "line-clamp-2 break-all"}`} ${bad || far ? "font-bold" : "font-medium"}`}>{name}</span>
              {v.progress !== null ? (
                <span className="mt-1 grid grid-cols-5 gap-1" title={STAGES.map((s) => s.label).join(" → ")}>
                  {STAGES.map((s, i) => (
                    <span key={s.phase} className={`h-1 rounded-full transition-colors duration-300 ${i < (v.progress ?? 0) ? "bg-accent" : "bg-line-strong"}`} />
                  ))}
                </span>
              ) : shown && !far ? (
                <span className="mt-0.5 grid grid-cols-2 gap-2">
                  {METRICS.map((m) => {
                    const u = shown[m];
                    return (
                      <span key={m} className="min-w-0">
                        <span className="tnum block truncate text-2xs leading-3.5 text-ink-2">
                          {METRIC_LABEL[m]} <span className="font-bold text-ink">{u ? formatUsage(u.value, m) : "—"}</span>
                        </span>
                        <span className="block h-[3px] overflow-hidden rounded-full bg-sunken">
                          <span className="scene-meter block h-full rounded-full bg-[var(--chart)]" style={{ transform: `scaleX(${u && u.peak > 0 ? u.value / u.peak : 0})` }} />
                        </span>
                      </span>
                    );
                  })}
                </span>
              ) : null}
            </span>
          </span>
        </button>
        {v.note && alive && (!far || v.note.warn) ? (
          <span
            key={`${v.note.at}${v.note.text}`}
            className={`rise-in pointer-events-none absolute ${far ? "-top-7" : "-top-4"} left-5 z-10 flex max-w-[260px] items-center gap-1 rounded-md border bg-surface px-2 py-0.5 font-semibold shadow-[var(--shadow-pop)] ${far ? "text-[17px]" : "text-xs"} ${v.note.warn ? "border-st-degraded text-st-degraded" : "border-line-strong text-ink"}`}
          >
            {v.note.warn ? <WarnIcon width={12} height={12} className="shrink-0" /> : null}
            <span className="truncate">{v.note.text}</span>
          </span>
        ) : null}
      </div>
    </>
  );
});

function ResourceBox({ data }: NodeProps<ResourceNode>) {
  const { view, usage, selected, select } = useScene();
  const { node } = data;
  const v = view.nodes.get(node.uid);
  return (
    <div className="relative h-full w-full">
      <Handle type="target" position={Position.Left} isConnectable={false} />
      <Handle type="source" position={Position.Right} isConnectable={false} />
      <Handle id={LEFT_HANDLE} type="source" position={Position.Left} isConnectable={false} />
      <Handle id={TREE_HANDLE} type="source" position={Position.Bottom} isConnectable={false} style={{ left: TREE_X }} />
      {v ? <Card node={node} v={v} usage={usage.get(node.uid)} selected={selected === node.uid} onSelect={select} /> : null}
    </div>
  );
}

// ---- 상자 ----

const LANE_TITLE: Record<Lane["kind"], string> = { node: "", unassigned: "Node 배정 전이거나 알 수 없음", aside: "Pod 와 이어지지 않은 리소스" };

function LaneBox({ data }: NodeProps<LaneNode>) {
  const { view, selected, select } = useScene();
  const { lane } = data;
  const uid = lane.node?.uid ?? null;
  const v = uid ? view.nodes.get(uid) : undefined;
  const bad = v !== undefined && isProblem(v.status);
  const far = useStore((s) => s.transform[2] < FAR);
  const head = (
    <>
      {v ? <StatusIcon status={v.status} size={20} decorative /> : null}
      <span className="flex min-w-0 flex-1 flex-col text-left">
        {lane.node && !(far && !bad) ? <span className={`truncate font-semibold text-ink-3 ${far ? "text-[17px] leading-5" : "text-xs leading-4"}`}>Node{bad ? `, ${v.reason || STATUS_LABEL[v.status]}` : ""}</span> : null}
        <span className={`truncate font-bold ${far ? "text-[25px] leading-7" : "text-base leading-5"} ${lane.node ? "text-ink" : "text-ink-2"}`}>{lane.node?.name ?? LANE_TITLE[lane.kind]}</span>
      </span>
    </>
  );
  const headClass = "flex w-full shrink-0 items-center gap-2 rounded-t-[10px] border-b px-4";
  return (
    <div
      className={`relative flex h-full w-full flex-col rounded-xl border-2 transition-[border-color,opacity] duration-500 ${lane.node ? "border-ink-3 bg-sunken" : "border-dashed border-line-strong"}`}
      style={{ ...(uid && uid === selected ? { borderColor: "var(--accent)" } : bad ? { borderColor: tone(v.status) } : {}), opacity: v && v.life !== "alive" ? 0.25 : 1 }}
    >
      {uid ? (
        <button type="button" onClick={() => select(uid === selected ? null : uid)} className={`nodrag nopan pointer-events-auto cursor-pointer border-line-strong bg-raised ${headClass}`} style={{ height: LANE_HEADER - 4 }}>
          {head}
        </button>
      ) : (
        <div className={`border-line ${headClass}`} style={{ height: LANE_HEADER - 4 }}>
          {head}
        </div>
      )}
    </div>
  );
}

function FrameBox({ data }: NodeProps<FrameNode>) {
  return (
    <div className="h-full w-full rounded-2xl border-2 border-line-strong bg-surface/40">
      <div className="flex items-center gap-2 px-6 text-2xl font-bold text-ink-2" style={{ height: FRAME_HEADER - 12 }}>
        {/* 박스는 네임스페이스다. 이름이 종류(ingress 등)와 같아도 헷갈리지 않게 적는다 */}
        {data.frame.namespace ? <span className="text-sm font-semibold text-ink-3">네임스페이스</span> : null}
        {namespaceLabel(data.frame.namespace)}
      </div>
    </div>
  );
}

// ---- 선 ----

function SceneEdge({ id, sourceX, sourceY, targetX, targetY, style, data }: EdgeProps<Edge<ElbowData>>) {
  const link = useScene().view.links.get(id);
  if (!link) return null;
  const d = edgePath(sourceX, sourceY, targetX, targetY, data);
  return (
    <g fill="none" data-link={id} data-on={link.on}>
      {link.maybe ? <path d={d} data-maybe="true" stroke="var(--ink-3)" strokeWidth={1.2} strokeDasharray="2 6" opacity={0.6} /> : null}
      <g className="scene-link" style={{ opacity: link.on ? 1 : 0 }}>
        <path d={d} style={style} />
        {link.on && link.impact ? <path d={d} className="scene-flow" stroke={tone(link.impact)} strokeWidth={4} strokeLinecap="round" /> : null}
      </g>
      {link.pulse?.kind === "on" ? <path key={link.pulse.at} d={d} pathLength={1} className="scene-draw" stroke="var(--accent)" strokeWidth={4} /> : null}
      {link.pulse?.kind === "off" ? <path key={link.pulse.at} d={d} className="scene-cut" stroke="var(--st-terminating)" strokeWidth={4} /> : null}
    </g>
  );
}

const NODE_TYPES = { resource: ResourceBox, lane: LaneBox, frame: FrameBox };
const EDGE_TYPES = { elbow: SceneEdge };
/** 그림 아래의 설명이 차지하는 높이 */
const CAPTION_H = 64;
/** 이 배율보다 작으면 상자의 글자를 키운다. */
const FAR = 0.68;
/** 전체를 맞춘 배율이 이보다 작으면 전체 대신 지금 단계의 리소스를 따라간다. */
const FOLLOW_BELOW = 0.34;
const FOLLOW_ZOOM = 0.5;
const FIT = { padding: 26, minZoom: 0.2, maxZoom: 1.1 };

// ---- 고른 리소스 ----

function Inspector({ node, v, series, onClose }: { node: SceneNode; v: NodeView; series: { points: Record<UsageMetric, UsagePoint[]>; from: number; to: number; step: number } | null; onClose: () => void }) {
  const { cursor, refTime, objectUid, patch, seek } = useView();
  const { usage } = useScene();
  const now = usage.get(node.uid);
  const search = new URLSearchParams({ namespace: namespaceParam(node.namespace), at: toIso(cursor), uid: node.uid, focus: node.uid });
  const changes = node.points.filter((p, i) => i === 0 || p.status !== node.points[i - 1]?.status || p.reason !== node.points[i - 1]?.reason);
  const filtered = objectUid === node.uid;
  return (
    <aside aria-label="고른 리소스" className="rise-in absolute top-3 right-3 bottom-3 z-10 flex h-fit max-h-[calc(100%-24px)] w-[280px] max-w-[calc(100%-24px)] flex-col gap-2.5 overflow-y-auto rounded-lg border border-line-strong bg-surface p-3 text-sm shadow-[var(--shadow-pop)]">
      <div className="flex items-start gap-2">
        <span className="min-w-0 flex-1">
          <KindBadge kind={node.kind} />
          <span className="mt-1 block font-bold break-all text-ink">{node.name}</span>
        </span>
        <button type="button" onClick={onClose} aria-label="닫기" className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-ink-2 hover:bg-raised">
          <CloseIcon width={15} height={15} />
        </button>
      </div>
      {v.life === "alive" ? (
        <span className="self-start">
          <StatusPill status={v.status} reason={v.reason} />
        </span>
      ) : <span className="text-ink-2">{v.life === "gone" ? (node.diedApprox ? "이 시각에는 없습니다. 수집이 끊긴 사이에 사라져 정확한 시각은 모릅니다" : "이 시각에는 지워졌습니다") : v.life === "unrecorded" ? "이 시각의 기록이 없습니다. 이 전부터 있었습니다" : "이 시각에는 아직 없습니다"}</span>}
      {node.inferred ? <p className="text-xs text-ink-2">종료를 시작한 때는 Killing 이벤트로 판단했습니다 (그때는 종료 상태를 기록하지 않았습니다).</p> : null}
      {node.stages.some((s) => s !== null) ? (
        <ol aria-label="Pod 가 뜬 과정" className="grid grid-cols-5 gap-1 text-center text-2xs text-ink-3">
          {STAGES.map((s, i) => {
            const at = node.stages[i] ?? null;
            return (
              <li key={s.phase} className={at !== null && at <= cursor ? "font-bold text-ink" : ""}>
                <span className={`mb-1 block h-1 rounded-full ${at !== null && at <= cursor ? "bg-accent" : "bg-line-strong"}`} />
                {s.label}
                <span className="tnum block font-normal text-ink-3">{at === null ? "기록 없음" : formatClock(at, refTime)}</span>
              </li>
            );
          })}
        </ol>
      ) : null}
      {series
        ? METRICS.map((m) => (
            <div key={m} className="flex items-center gap-2">
              <span className="w-[76px] shrink-0">
                <span className="block text-xs text-ink-3">{METRIC_LABEL[m]}</span>
                <span className="tnum font-bold text-ink">{now?.[m] ? formatUsage(now[m].value, m) : "—"}</span>
              </span>
              <span className="relative">
                <Sparkline points={series.points[m]} from={series.from} to={series.to} step={series.step} width={168} height={34} />
                <span className="absolute inset-y-0 w-px bg-accent" style={{ left: 2 + Math.min(1, Math.max(0, (cursor - series.from) / (series.to - series.from))) * 164 }} />
              </span>
            </div>
          ))
        : null}
      {changes.length > 0 ? (
        <div>
          <p className="mb-1 text-xs font-semibold text-ink-3">상태 변화</p>
          <ol className="flex max-h-40 flex-col overflow-y-auto">
            {changes.map((p) => (
              <li key={p.t}>
                <button type="button" onClick={() => seek(p.t)} className={`flex w-full items-center gap-2 rounded px-1 py-0.5 text-left text-xs hover:bg-raised ${p.t > cursor ? "opacity-50" : ""}`}>
                  <span className="tnum shrink-0 text-ink-2">{formatClock(p.t, refTime)}</span>
                  <StatusIcon status={p.status} size={13} decorative />
                  <span className={`truncate font-semibold ${STATUS_TEXT[p.status]}`}>{p.reason || STATUS_LABEL[p.status]}</span>
                </button>
              </li>
            ))}
          </ol>
        </div>
      ) : null}
      <div className="flex flex-wrap gap-2 text-xs">
        {node.member ? (
          <button type="button" aria-pressed={filtered} onClick={() => patch({ obj: filtered ? null : node.uid })} className="rounded-md border border-line-strong px-2 py-1 font-semibold text-ink hover:bg-raised">
            {filtered ? "단계 모두 보기" : "이 리소스의 단계만"}
          </button>
        ) : null}
        <Link to={{ pathname: "/explore", search: `?${search.toString()}` }} className="rounded-md border border-line-strong px-2 py-1 font-semibold text-ink hover:bg-raised">
          이 시각의 상세 보기
        </Link>
      </div>
    </aside>
  );
}

// ---- 전체 ----

/** 사용량은 배율이 다른 시간(30초마다)으로 바뀌므로 관계와 따로 계산한다. */
function useUsageAt() {
  const { story, win, live, cursor } = useView();
  const minutes = Math.min(2880, Math.max(5, Math.ceil((win.to - win.from) / 60_000)));
  const query = useQuery({ ...resourceUsageQuery(story.workload.uid, live ? null : toIso(win.to), minutes), retry: false });
  const index = useMemo(() => {
    const u = indexUsage(query.data);
    if (!u) return null;
    const pods = new Map([...u.pods].map(([uid, p]) => [uid, { cpu: pointsOf(p, "cpu"), memory: pointsOf(p, "memory") }]));
    const keep = Math.max(u.step, 30) * 2500;
    const times = [...new Set([...pods.values()].flatMap((p) => p.cpu.flatMap((x) => [x.t, x.t + keep])))].sort((a, b) => a - b);
    return { ...u, series: pods, times, keep };
  }, [query.data]);
  const at = index ? (index.times[lastAtOrBefore(index.times, cursor)] ?? null) : null;
  const usage = useMemo(() => {
    const out = new Map<string, Usage>();
    if (!index || at === null) return out;
    for (const [uid, s] of index.series) {
      const value = (m: UsageMetric) => {
        const p = s[m][lastAtOrBefore(s[m].map((x) => x.t), at)];
        return p && at - p.t < index.keep ? { value: p.v, peak: s[m].reduce((a, x) => Math.max(a, x.v), 0) } : null;
      };
      out.set(uid, { cpu: value("cpu"), memory: value("memory") });
    }
    return out;
  }, [index, at]);
  return { index, usage };
}

function Inner({ inPage }: { inPage: boolean }) {
  const { story, scene, cursor, until, refTime, currentIndex, steps, reduced, playMs } = useView();
  const flow = useReactFlow<AnyNode, Edge>();
  const [selected, setSelected] = useState<string | null>(null);

  // 배치는 구간 전체에 나온 것으로 한 번만 한다. 재생하는 동안 자리가 움직이지 않는다.
  const { nodes, edges, corners } = useMemo(() => {
    const input = sceneLayoutInput(scene);
    const base = laneLayout(input.nodes, input.edges);
    const alias = <T,>(m: ReadonlyMap<string, T>) => new Map([...m, ...[...scene.slotOf].flatMap(([uid, slot]): [string, T][] => (m.has(slot) ? [[uid, m.get(slot) as T]] : []))]);
    const layout = { ...base, positions: alias(base.positions), gutters: alias(base.gutters), exits: alias(base.exits) };
    const boxes: AnyNode[] = [
      ...layout.frames.map((frame): FrameNode => ({ id: frame.id, type: "frame", position: { x: frame.x, y: frame.y }, width: frame.width, height: frame.height, zIndex: -2, style: { pointerEvents: "none" }, data: { frame } })),
      ...layout.lanes.map((lane): LaneNode => ({ id: lane.id, type: "lane", position: { x: lane.x, y: lane.y }, width: lane.width, height: lane.height, zIndex: -1, style: { pointerEvents: "none" }, data: { lane } })),
    ];
    const items = scene.nodes.flatMap((node): AnyNode[] => {
      const pos = layout.positions.get(node.uid);
      return pos && node.kind !== "Node" ? [{ id: node.uid, type: "resource", position: pos, width: NODE_W, height: NODE_H, handles: HANDLES, style: { pointerEvents: "none" }, data: { node } }] : [];
    });
    return {
      nodes: [...boxes, ...items],
      edges: buildLaneEdges(scene.links, layout, new Map(scene.nodes.map((n) => [n.uid, n.kind]))),
      corners: [...layout.positions.values(), ...[...layout.lanes, ...layout.frames].flatMap((l) => [{ x: l.x, y: l.y }, { x: l.x + l.width - NODE_W, y: l.y + l.height - NODE_H }])],
    };
  }, [scene]);

  const times = useMemo(() => sceneTimes(scene, story.steps, until), [scene, story.steps, until]);
  // 다음에 바뀔 시각까지는 같은 그림이라 다시 계산하지 않는다.
  const moment = times[lastAtOrBefore(times, cursor)] ?? scene.start;
  const view = useMemo(() => sceneAt(scene, story.steps, moment, until), [scene, story.steps, moment, until]);
  const { index, usage } = useUsageAt();

  const paneRef = useRef<HTMLDivElement>(null);
  const size = useElementSize(paneRef);
  const moved = useRef(false);
  const fit = useCallback(
    (duration?: number) => {
      const pane = paneRef.current;
      const vp = pane ? fitViewport(corners, { width: pane.clientWidth, height: Math.max(120, pane.clientHeight - CAPTION_H) }, FIT) : null;
      if (vp) void flow.setViewport(vp, { duration });
    },
    [flow, corners],
  );
  const followed = steps[currentIndex]?.object.uid ?? story.workload.uid;
  const look = useCallback(
    (duration?: number) => {
      const pane = paneRef.current;
      if (!pane || pane.clientWidth === 0) return;
      const height = Math.max(120, pane.clientHeight - CAPTION_H);
      const whole = fitViewport(corners, { width: pane.clientWidth, height }, FIT);
      const at = nodes.find((n) => n.id === followed) ?? nodes.find((n) => n.id === story.workload.uid);
      if (!whole || whole.zoom >= FOLLOW_BELOW || !at) {
        if (whole) void flow.setViewport(whole, { duration });
        return;
      }
      void flow.setViewport({ x: pane.clientWidth / 2 - (at.position.x + NODE_W / 2) * FOLLOW_ZOOM, y: height / 2 - (at.position.y + NODE_H / 2) * FOLLOW_ZOOM, zoom: FOLLOW_ZOOM }, { duration });
    },
    [flow, corners, nodes, followed, story.workload.uid],
  );
  // 사용자가 직접 옮긴 뒤에는 시야를 건드리지 않는다. 따라갈 리소스가 바뀔 때만 미끄러지고, 크기가 바뀌면 바로 맞춘다.
  const lookedAt = useRef("");
  useEffect(() => {
    if (moved.current) return;
    const slide = lookedAt.current !== "" && lookedAt.current !== followed && !reduced;
    lookedAt.current = followed;
    look(slide ? 300 : undefined);
  }, [look, followed, reduced, size?.width, size?.height]);

  const state = useMemo<SceneState>(() => ({ view, usage, selected, select: setSelected }), [view, usage, selected]);
  const chosen = selected ? scene.nodes.find((n) => n.uid === selected) : undefined;
  const chosenView = selected ? view.nodes.get(selected) : undefined;
  const series = selected ? index?.series.get(selected) : undefined;
  const step = steps[currentIndex];
  const stepAt = parseTime(step?.at);
  const alive = [...view.nodes.values()].filter((v) => v.life === "alive");
  const bad = alive.filter((v) => v.status === "error" || v.status === "degraded").length;

  return (
    <SceneContext.Provider value={state}>
      <div ref={paneRef} className="relative h-full w-full bg-bg" data-testid="scene">
        <ReactFlow<AnyNode, Edge>
          nodes={nodes}
          edges={edges}
          nodeTypes={NODE_TYPES}
          edgeTypes={EDGE_TYPES}
          onMoveStart={(e) => {
            if (e) moved.current = true;
          }}
          zoomOnDoubleClick={false}
          nodesDraggable={false}
          nodesConnectable={false}
          nodesFocusable={false}
          edgesFocusable={false}
          elementsSelectable={false}
          // 한 줄로 쌓은 화면에서는 그림 위에서 굴려도 페이지가 내려가야 한다. 배율은 단추로 바꾼다.
          preventScrolling={!inPage}
          zoomOnScroll={!inPage}
          minZoom={0.1}
          maxZoom={1.75}
          attributionPosition="bottom-left"
          aria-label="재연 시각의 관계 그림"
        >
          <Background variant={BackgroundVariant.Dots} gap={26} size={1.2} color="var(--line)" />
          <Controls showInteractive={false} showFitView={false} position="bottom-right" aria-label="확대/축소" />
        </ReactFlow>
        <div className="pointer-events-none absolute top-3 left-3 z-[6] flex flex-wrap items-center gap-2 text-xs font-bold">
          <span className={`tnum rounded-md border px-2 py-1 transition-colors duration-500 ${bad > 0 ? "border-st-error bg-st-error-soft text-st-error" : "border-line bg-surface text-st-healthy"}`}>{bad > 0 ? `오류·저하 ${bad}` : "오류·저하 없음"}</span>
          {bad > 0 ? (
            <span className="rounded-md border border-line bg-surface px-2 py-1 font-semibold text-ink-2" title="설정상 이어진 곳입니다. 원인이나 실제 영향을 뜻하지는 않습니다.">
              색 선은 문제와 이어진 곳
            </span>
          ) : null}
          <button
            type="button"
            onClick={() => {
              moved.current = true;
              fit(250);
            }}
            className="pointer-events-auto inline-flex items-center gap-1 rounded-md border border-line bg-surface px-2 py-1 text-ink hover:bg-raised"
          >
            <FitIcon width={12} height={12} />
            전체 보기
          </button>
        </div>
        {step && stepAt !== null ? (
          <div className="pointer-events-none absolute inset-x-14 bottom-3 z-[6] flex justify-center" data-testid="scene-caption">
            <div key={currentIndex} className={`rise-in max-w-full rounded-lg border bg-surface px-3 py-1.5 text-sm shadow-[var(--shadow-pop)] ${step.severity === "WARN" || step.status === "error" ? "border-st-error" : "border-line-strong"}`}>
              <p className="line-clamp-2">
              <span className="tnum mr-2 rounded bg-raised px-1.5 text-xs font-bold text-ink-2">
                {currentIndex + 1}/{steps.length}
              </span>
              <span className="tnum mr-2 text-ink-2">{formatClock(stepAt, refTime)}</span>
              <span className="mr-1.5 font-bold text-ink">{stepLine(step).object.name}</span>
              <span className="text-ink">{stepLine(step).text}</span>
              </p>
            </div>
          </div>
        ) : null}
        {!step && steps.length > 0 ? (
          <div className="pointer-events-none absolute inset-x-14 bottom-3 z-[6] flex justify-center">
            <p className="max-w-full rounded-lg border border-line-strong bg-surface px-3 py-1.5 text-sm text-ink-2 shadow-[var(--shadow-pop)]">
              재생하면 <span className="font-bold text-ink">{steps.length.toLocaleString("ko-KR")}단계</span>를 약 {formatElapsed(Math.max(1000, playMs))} 동안 차례로 보여 줍니다
            </p>
          </div>
        ) : null}
        {chosen && chosenView ? (
          <Inspector key={chosen.uid} node={chosen} v={chosenView} series={series && index ? { points: series, from: index.from, to: index.to, step: index.step } : null} onClose={() => setSelected(null)} />
        ) : null}
      </div>
    </SceneContext.Provider>
  );
}

export default function SceneGraph({ inPage }: { inPage: boolean }) {
  return (
    <ReactFlowProvider>
      <Inner inPage={inPage} />
    </ReactFlowProvider>
  );
}
