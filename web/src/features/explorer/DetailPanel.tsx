import { Fragment, memo, useCallback, useMemo, useState, type ReactElement, type ReactNode } from "react";
import { Link, useSearchParams } from "react-router";
import { useQuery } from "@tanstack/react-query";
import { ApiError } from "../../api/client";
import { quarantineQuery, resourceDetailQuery } from "../../api/queries";
import { AskAbout } from "../channels/AskAbout";
import { TargetFixes } from "../fixes/TargetFixes";
import { incidentsLink, workloadOf } from "../../lib/recordLinks";
import { useFixesVisible } from "../../lib/useFixesVisible";
import type { EdgeType, RelatedResource, Resource, ResourceRef } from "../../api/types";
import { ChevronRightIcon, CloseIcon, FileIcon, GraphIcon, IncidentIcon, LogsIcon, MoreIcon, ReplayIcon, ShieldIcon, WarnIcon } from "../../components/icons";
import { KindGlyph } from "../../components/KindGlyph";
import { EmptyState, ErrorState, SkeletonBlock, SkeletonRows } from "../../components/States";
import { StatusIcon, StatusPill } from "../../components/StatusIcon";
import { STATUS_SOFT_BG, STATUS_TEXT } from "../../components/statusClasses";
import { TimeText } from "../../components/TimeText";
import { containerLines, detailBlocks, type ContainerLine, type DetailBlock, type EndpointRow } from "../../lib/detail";
import { OLD_REPLICA_SETS, isOldReplicaSet, withoutOld } from "../../lib/oldReplicaSets";
import { UNLINKED_KINDS } from "../../lib/graph";
import { kindLabel, namespaceLabel, namespaceParam } from "../../lib/kinds";
import { carrySearch, useUrlState, withView } from "../../lib/params";
import { canReplay, readVia, replaySearch } from "../../lib/replay";
import { summaryFacts } from "../../lib/resourceTable";
import { useStoredFlag } from "../../lib/storage";
import { parseTime, toIso } from "../../lib/time";
import { USAGE_KINDS } from "../../lib/usage";
import { useLiveValues } from "../../lib/useLiveValues";
import { useRefTime } from "../../lib/useRefTime";
import { explainReason } from "../../lib/problems";
import { STATUS_LABEL, isProblem } from "../../lib/status";
import { ConfigValueView } from "./ConfigValue";
import { containerNames } from "../../lib/containers";
import { DELETE_KINDS } from "../../lib/changeKinds";
import { DeleteAction } from "../inspect/DeleteAction";
import { WorkloadActions } from "../inspect/WorkloadActions";
import { PodLogsView } from "./PodLogs";
import { OriginSection } from "./OriginSection";
import { PathsSection } from "./PathsSection";
import { SchedulingSection } from "./SchedulingSection";
import { UsageSection } from "./UsageSection";
import { PodSecuritySection } from "../security/PodSecuritySection";
import { Collapsible, Timeline } from "./Timeline";
import { inspectFromTab, withFrom } from "../../lib/inspectFrom";


/** 이 리소스에서 본 관계의 이름. */
function relationLabel(type: EdgeType, direction: "out" | "in"): string {
  switch (type) {
    case "runsOn":
      return direction === "out" ? "실행 중인 Node" : "이 Node 에서 실행 중";
    case "binds":
      return direction === "out" ? "묶인 PersistentVolume" : "이 볼륨을 쓰는 PVC";
    case "selects":
      return direction === "out" ? "선택한 Pod" : "이 Pod 를 선택한 Service";
    case "uses":
      return direction === "out" ? "쓰는 PVC, ConfigMap, ServiceAccount" : "이것을 쓰는 Pod";
    case "scales":
      return direction === "out" ? "개수를 조절하는 워크로드" : "개수를 조절하는 HPA";
    case "routes":
      return direction === "out" ? "요청을 보내는 곳" : "요청이 들어오는 곳";
    case "protects":
      return direction === "out" ? "한꺼번에 내려가지 않게 보호하는 Pod" : "보호하는 PodDisruptionBudget";
    case "refers":
      return direction === "out" ? "가리키는 설정과 리소스" : "이것을 가리키는 리소스";
    case "owns":
      return direction === "out" ? "소유한 리소스" : "소유자";
  }
}

/** 접고 펼 수 있는 묶음. 어느 묶음을 펼쳐 뒀는지는 리소스를 바꿔도, 다시 열어도 기억한다. */
const WORKLOAD_KINDS: ReadonlySet<string> = new Set(["Deployment", "StatefulSet", "DaemonSet", "ReplicaSet", "Job", "CronJob"]);

/**
 * 구역 순서: 그 종류를 볼 때 먼저 알고 싶은 것부터.
 * 1. 그 종류의 핵심 설정 (Pod 는 컨테이너, 워크로드는 배포 설정·일정)  2. 문제가 있으면 이벤트
 * 3. 배포 출처, 소유 관계, 사용량, 로그  4. 이벤트·상태 기록  5. 참고 정보 (라벨, 어노테이션, 조건, …)  6. 원본
 * 목록에 없는 구역(종류별 핵심 블록)은 맨 앞에 제 순서대로 둔다.
 */
const SECTION_ORDER = [
  "paths", "images", "origin", "children", "usage", "containers", "logs", "events", "history", "owners", "related", "security", "placement",
  "init-containers", "volumes", "conditions", "selector", "labels", "annotations", "scheduling", "managers", "finalizers", "raw",
];
// Pod 는 컨테이너가 곧 핵심이다 (상태, 재시작, 마지막 종료 이유).
const POD_FIRST = ["usage", "containers", "origin", "logs", "events"];
const BUTTON = "inline-flex h-9 items-center gap-2 rounded-md border border-line-strong bg-surface px-3 text-sm font-bold text-ink hover:bg-raised";
const MENU_ITEM = "inline-flex h-9 w-full items-center gap-2 rounded-md px-2.5 text-left text-sm font-semibold text-ink hover:bg-raised";


function orderSections(kind: string, problem: boolean, keep: (id: string) => boolean, parts: ReadonlyArray<readonly [string, ReactElement | null]>): ReactElement[] {
  const shown = parts.filter((p): p is readonly [string, ReactElement] => p[1] !== null && keep(p[0]));
  const order = kind === "Pod" ? [...POD_FIRST, ...SECTION_ORDER.filter((id) => !POD_FIRST.includes(id))] : SECTION_ORDER;
  const rank = (id: string) => {
    if (problem && id === "events") return kind === "Pod" ? 0.5 : -0.5; // 문제가 있으면 원인부터: 핵심 설정 바로 다음
    const i = order.indexOf(id);
    return i < 0 ? -1 : i;
  };
  return shown
    .map((p, i) => ({ p, i, r: rank(p[0]) }))
    .sort((a, b) => a.r - b.r || a.i - b.i)
    .map((x) => x.p[1]);
}

/** 옆 상자의 묶음 하나. 접지 않는다: 길고 드문 것은 자세히 보기에 있다. */
function Section({ id, title, count, children }: { id: string; title: string; count?: number; open?: boolean; children: ReactNode }) {
  return (
    <section aria-labelledby={`detail-${id}`} className="border-t border-line px-5 pt-3 pb-4">
      <h3 id={`detail-${id}`} className="mb-2 flex items-center gap-2 text-sm font-bold text-ink">
        {title}
        {count !== undefined ? <span className="tnum ml-auto text-xs font-normal text-ink-3">{count}</span> : null}
      </h3>
      {children}
    </section>
  );
}

/** 옆 상자의 탭: 요약 · 관계 · 기록 */
const PANEL_TABS = [
  { id: "summary", label: "요약" },
  { id: "relations", label: "관계" },
  { id: "history", label: "기록" },
] as const;
type PanelTab = (typeof PANEL_TABS)[number]["id"];
const RELATION_IDS: ReadonlySet<string> = new Set(["owners", "children", "paths", "related"]);
/** 옆 상자에는 두지 않고 자세히 보기에서 보는 것 */
const DETAIL_ONLY: ReadonlySet<string> = new Set(["labels", "annotations", "managers", "finalizers", "raw", "logs"]);

function CopyButton({ text, label }: { text: string; label: string }) {
  const [state, setState] = useState<"idle" | "done" | "failed">("idle");
  const copy = () => {
    // 보안 연결(https, localhost)이 아니면 clipboard 가 없다.
    const done = navigator.clipboard?.writeText(text);
    if (!done) {
      setState("failed");
      return;
    }
    done.then(
      () => setState("done"),
      () => setState("failed"),
    );
  };
  return (
    <button
      type="button"
      onClick={copy}
      onBlur={() => setState("idle")}
      aria-label={`${label} 복사`}
      title={text}
      className="shrink-0 rounded border border-line px-1.5 text-xs font-semibold text-ink-3 opacity-0 group-hover:opacity-100 hover:bg-raised hover:text-ink focus-visible:opacity-100"
    >
      {state === "done" ? "복사됨" : state === "failed" ? "실패" : "복사"}
    </button>
  );
}

function RefButton({ target, onSelect }: { target: ResourceRef; onSelect: (r: ResourceRef) => void }) {
  return (
    <button type="button" onClick={() => onSelect(target)} title={`${target.kind} ${target.name} 상세 보기`} className="text-left font-semibold break-all text-accent hover:underline">
      {target.name}
    </button>
  );
}

const ENDPOINT_STATE = {
  ready: { label: "준비됨", className: "text-st-healthy", status: "healthy" },
  notReady: { label: "준비 안 됨", className: "font-bold text-st-degraded", status: "degraded" },
  terminating: { label: "종료 중", className: "text-st-terminating", status: "terminating" },
} as const;

/** 엔드포인트 하나가 한 줄. 잘 안 보는 것(UID 등)은 줄을 펼쳐야 나온다. */
function EndpointTable({ rows, onSelect }: { rows: readonly EndpointRow[]; onSelect: (r: ResourceRef) => void }) {
  const [open, setOpen] = useState<number | null>(null);
  const bad = rows.filter((r) => r.state !== "ready").length;
  return (
    <div className="@container">
      <p className="mb-2 text-sm text-ink-2">
        준비됨 <span className="tnum font-bold text-ink">{rows.length - bad}</span>
        {bad > 0 ? (
          <span className="ml-3 font-bold text-st-degraded">
            준비 안 됨·종료 중 <span className="tnum">{bad}</span>
          </span>
        ) : null}
      </p>
      <ul className="overflow-hidden rounded-md border border-line" aria-label="엔드포인트">
        {rows.map((r, i) => {
          const s = ENDPOINT_STATE[r.state];
          return (
            <li key={`${r.address}-${i}`} className="group border-b border-line px-3 py-2 text-sm last:border-b-0 hover:bg-raised">
              <div className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-0.5 @min-[520px]:grid-cols-[minmax(130px,auto)_minmax(0,1fr)_auto_auto]">
                <span className="flex min-w-0 items-center gap-1.5" title={s.label}>
                  <StatusIcon status={s.status} size={14} decorative />
                  <span className="tnum font-semibold break-all text-ink">{r.address || "주소 없음"}</span>
                  <span className={r.state === "ready" ? "sr-only" : `shrink-0 text-xs ${s.className}`}>{s.label}</span>
                  <CopyButton text={r.address} label={r.address || "주소"} />
                </span>
                <span className="order-3 min-w-0 @min-[520px]:order-none">{r.ref ? <RefButton target={r.ref} onSelect={onSelect} /> : <span className="text-ink-3">{r.target || "대상 없음"}</span>}</span>
                <span className="order-4 text-right text-xs text-ink-2 @min-[520px]:order-none" title="노드">
                  {r.node || "노드 모름"}
                </span>
                {r.more.length > 0 ? (
                  <button type="button" aria-expanded={open === i} aria-label={`${r.address || "엔드포인트"} 자세히`} onClick={() => setOpen(open === i ? null : i)} className="inline-flex h-7 w-7 items-center justify-center justify-self-end rounded text-ink-3 hover:bg-sunken hover:text-ink">
                    <ChevronRightIcon width={14} height={14} className={open === i ? "rotate-90" : ""} />
                  </button>
                ) : (
                  <span />
                )}
              </div>
              {open === i ? (
                <dl className="mt-1.5 grid grid-cols-[auto_minmax(0,1fr)_auto] gap-x-3 gap-y-1 border-t border-line pt-1.5 text-xs">
                  {r.more.map((m) => (
                    <Fragment key={m.key}>
                      <dt className="text-ink-3">{m.key}</dt>
                      <dd className="break-all text-ink">{m.value}</dd>
                      <dd>
                        <CopyButton text={m.value} label={m.key} />
                      </dd>
                    </Fragment>
                  ))}
                </dl>
              ) : null}
            </li>
          );
        })}
      </ul>
    </div>
  );
}

/** config 를 주면 키마다 지금 값을 볼 수 있다. */
function DetailBlockView({ block, config, onSelect }: { id: string; title: string; block: DetailBlock; config?: Resource; onSelect: (r: ResourceRef) => void }) {
  return (
    <Section id={block.id} title={block.title} count={block.count} open={block.open}>
      {block.count === 0 ? <p className="text-sm text-ink-3">{block.empty}</p> : null}
      {block.note ? <p className="mb-2 text-sm text-ink-3">{block.note}</p> : null}
      {block.endpoints ? <EndpointTable rows={block.endpoints} onSelect={onSelect} /> : null}
      <div className="flex flex-col gap-3">
        {block.groups.map((g, gi) => (
          <div key={g.title ?? gi}>
            {g.title ? <p className="mb-1 text-sm font-semibold text-ink-2">{g.title}</p> : null}
            <dl className="flex flex-col">
              {g.rows.map((r, i) => (
                <div key={`${r.key}-${i}`} className="group border-b border-line py-1.5 last:border-b-0">
                  <dt className="flex items-center gap-2 text-xs break-all text-ink-3">
                    <span className="min-w-0">{r.key}</span>
                    <span className="ml-auto shrink-0">
                      <CopyButton text={r.raw ?? r.value} label={r.key} />
                    </span>
                  </dt>
                  <dd className={`flex items-start gap-1.5 text-sm break-all whitespace-pre-wrap ${r.tone === "warn" ? "font-bold text-st-degraded" : "text-ink"}`}>
                    {r.tone === "warn" ? <WarnIcon width={14} height={14} className="mt-0.5 shrink-0" /> : null}
                    <span className="min-w-0">{r.ref ? <RefButton target={r.ref} onSelect={onSelect} /> : r.value || <span className="text-ink-3">(빈 값)</span>}</span>
                  </dd>
                  {config ? (
                    <dd>
                      <ConfigValueView key={`${config.uid}/${r.key}`} namespace={config.namespace} name={config.name} dataKey={r.key} />
                    </dd>
                  ) : null}
                </div>
              ))}
            </dl>
          </div>
        ))}
      </div>
    </Section>
  );
}

/** 옆 상자의 컨테이너: 컨테이너마다 작은 카드 (상태, 이미지, 요청 / 한도, 재시작, 직전 종료). 나머지 설정은 자세히 보기에 */
function ContainerCards({ lines }: { lines: readonly ContainerLine[] }) {
  const pair = (mem: string, cpu: string) => [mem, cpu].filter(Boolean).join(" · ") || "—";
  return (
    <ul className="flex flex-col gap-2">
      {lines.map((l) => (
        <li key={`${l.init ? "init-" : ""}${l.name}`} className="flex flex-col gap-1.5 rounded-lg border border-line px-3 py-2.5 text-sm">
          <span className="flex min-w-0 items-center gap-2">
            <span aria-hidden className={`size-2 shrink-0 rounded-full ${l.ready === true ? "bg-st-healthy" : l.ready === false ? "bg-st-error" : "bg-line-strong"}`} />
            <span className="truncate font-bold text-ink">{l.name}</span>
            {l.init ? <span className="rounded bg-raised px-1 text-[11px] font-semibold text-ink-3">init</span> : null}
            {l.state ? <span className={`ml-auto shrink-0 text-xs ${l.warn ? "font-bold text-st-degraded" : "text-ink-3"}`}>{l.state}</span> : null}
          </span>
          <span className="truncate font-mono text-xs text-ink-2" title={l.image}>
            {l.image}
          </span>
          <span className="tnum flex flex-wrap gap-x-4 gap-y-0.5 text-xs text-ink-3">
            <span>
              요청 <span className="text-ink">{pair(l.memory.request, l.cpu.request)}</span>
            </span>
            <span>
              한도 <span className="font-semibold text-ink">{pair(l.memory.limit, l.cpu.limit)}</span>
            </span>
            {l.restarts !== null ? (
              <span>
                재시작 <span className={l.restarts > 0 ? "font-bold text-st-error" : "text-ink"}>{l.restarts}</span>
              </span>
            ) : null}
          </span>
          {l.last ? (
            <span className="text-xs break-words text-ink-2">
              <span className="font-semibold text-ink">직전 종료</span> {l.last}
              {l.lastMessage ? <span className="mt-0.5 block font-mono break-all text-ink-3">{l.lastMessage}</span> : null}
            </span>
          ) : null}
        </li>
      ))}
    </ul>
  );
}

const ResourceButton = memo(function ResourceButton({ resource, onSelect }: { resource: Resource; onSelect: (r: ResourceRef) => void }) {
  const bad = resource.status !== "healthy";
  return (
    <button
      type="button"
      onClick={() => onSelect(resource)}
      title={`${resource.kind} ${resource.name}, ${STATUS_LABEL[resource.status]}${resource.reason ? ` (${resource.reason})` : ""}`}
      className="-mx-2 flex h-9 w-[calc(100%+1rem)] min-w-0 items-center gap-2.5 rounded-md px-2 text-left hover:bg-raised"
    >
      <KindGlyph kind={resource.kind} size={15} className="shrink-0 text-ink-2" />
      <span className="min-w-0 truncate text-sm font-bold text-ink">{resource.name}</span>
      <span aria-hidden className="shrink-0 text-xs text-ink-3">{resource.kind.split(".")[0]}</span>
      {bad ? (
        <span className={`ml-auto inline-flex max-w-[40%] shrink-0 items-center gap-1 truncate text-xs font-semibold ${STATUS_TEXT[resource.status]}`}>
          <StatusIcon status={resource.status} reason={resource.reason} size={13} />
          {resource.reason || STATUS_LABEL[resource.status]}
        </span>
      ) : null}
    </button>
  );
});

const NODE_EDGE: Partial<Record<Resource["status"], string>> = { error: "border-st-error/60", degraded: "border-st-degraded/60", pending: "border-st-pending/60" };

/** 작은 그래프 칸: 종류 그림, 이름, 종류. 지금 보는 것은 파란 테두리 */
function MiniNode({ r, here, onSelect }: { r: Resource; here?: boolean; onSelect?: (r: ResourceRef) => void }) {
  const body = (
    <>
      <span className={`grid h-7 w-7 shrink-0 place-items-center rounded-md ${r.status === "healthy" ? "bg-raised text-ink-2" : `${STATUS_SOFT_BG[r.status]} ${STATUS_TEXT[r.status]}`}`}>
        <KindGlyph kind={r.kind} size={15} />
      </span>
      <span className="flex min-w-0 flex-col leading-tight">
        <span className="truncate text-[13px] font-bold text-ink">{r.name}</span>
        <span className="truncate text-[11px] text-ink-3">
          {r.kind}
          {r.status !== "healthy" ? ` · ${STATUS_LABEL[r.status]}` : ""}
        </span>
      </span>
    </>
  );
  const look = `flex h-12 w-[136px] min-w-0 items-center gap-2 rounded-lg border bg-surface px-2 text-left ${here ? "border-accent ring-2 ring-accent/20" : (NODE_EDGE[r.status] ?? "border-line-strong")}`;
  return here || !onSelect ? (
    <span aria-current={here ? "true" : undefined} title={`${r.kind} ${r.name}${here ? " (지금 보는 리소스)" : ""}`} className={look}>
      {body}
    </span>
  ) : (
    <button type="button" onClick={() => onSelect(r)} aria-label={`${r.kind} ${r.name}`} title={`${r.kind} ${r.name}, ${STATUS_LABEL[r.status]}`} className={`${look} hover:bg-raised`}>
      {body}
    </button>
  );
}

/** 소유 사슬: 최상위부터 지금 보는 것까지 작은 칸을 선으로 잇는다 */
function OwnerChain({ owners, current, onSelect }: { owners: readonly Resource[]; current: Resource; onSelect: (r: ResourceRef) => void }) {
  // API 는 직속 소유자부터 주므로, 최상위가 왼쪽에 오게 뒤집는다.
  const chain = useMemo(() => [...owners].reverse(), [owners]);
  return (
    <nav aria-label="소유 사슬" className="flex flex-wrap items-center gap-y-2">
      {chain.map((o) => (
        <span key={o.uid} className="flex min-w-0 items-center">
          <MiniNode r={o} onSelect={onSelect} />
          <span aria-hidden className="h-px w-3 bg-line-strong" />
        </span>
      ))}
      <MiniNode r={current} here />
    </nav>
  );
}

function RelatedList({ related, onSelect }: { related: readonly RelatedResource[]; onSelect: (r: ResourceRef) => void }) {
  const groups = useMemo(() => {
    const m = new Map<string, Resource[]>();
    for (const r of related) {
      const label = relationLabel(r.type, r.direction);
      const g = m.get(label);
      if (g) g.push(r.resource);
      else m.set(label, [r.resource]);
    }
    return [...m.entries()];
  }, [related]);
  return (
    <div className="flex flex-col gap-2">
      {groups.map(([label, list]) => (
        <div key={label}>
          <p className="mb-1 text-xs font-medium text-ink-3">
            {label} <span className="tnum">{list.length}</span>
          </p>
          <Collapsible items={list} initial={6} noun="리소스" render={(r) => <ResourceButton key={r.uid} resource={r} onSelect={onSelect} />} />
        </div>
      ))}
    </div>
  );
}

/** 요약의 한 칸: 이름 위, 값 아래 */
function Fact({ label, title, className = "text-ink", children }: { label: string; title?: string; className?: string; children: ReactNode }) {
  return (
    <div className="flex min-w-0 flex-col gap-0.5" title={title}>
      <dt className="text-xs text-ink-3">{label}</dt>
      <dd className={`min-w-0 break-words ${className}`}>{children}</dd>
    </div>
  );
}

function PanelHeader({ title, kind, onClose }: { title: ReactNode; kind?: Resource["kind"]; onClose: () => void }) {
  return (
    <div className={`flex h-11 shrink-0 items-center gap-2 pr-3 pl-5 ${kind ? "" : "border-b border-line"}`}>
      {kind ? <KindGlyph kind={kind} size={15} className="shrink-0 text-ink-3" /> : null}
      <h2 className={`min-w-0 flex-1 truncate ${kind ? "text-xs font-medium text-ink-3" : "text-sm font-semibold text-ink-2"}`}>{title}</h2>
      <button type="button" onClick={onClose} aria-label="상세 닫기 (선택 해제)" title="선택 해제" className="inline-flex h-8 w-8 items-center justify-center rounded-md text-ink-3 hover:bg-raised hover:text-ink">
        <CloseIcon width={16} height={16} />
      </button>
    </div>
  );
}

/**
 * 고른 리소스의 상세. 탐색기와 리소스 표가 같이 쓴다.
 * - onNavigate: 소유자·자식·관련 리소스를 눌렀을 때. 없으면 URL 의 uid 만 바꾼다 (탐색기의 동작).
 * - graphLink: "관계 그래프에서 보기" 를 보여 준다 (탐색기 밖에서 쓸 때).
 */
/** 보안 탐지로 격리된 파드면 알리고 사건 경과로 잇는다. */
function JailNote({ uid, namespace, reason }: { uid: string; namespace: string; reason: string }) {
  const [url] = useUrlState();
  const q = useQuery({ ...quarantineQuery(namespace, url.at), enabled: true });
  const hit = q.data?.items.find((x) => x.pod.uid === uid);
  if (!hit && reason !== "Quarantined") return null;
  const gone = hit && hit.state !== "held";
  return (
    <p role="note" className="flex flex-wrap items-center gap-x-2 rounded-md bg-st-error-soft px-3 py-2 text-sm">
      <span className="inline-flex items-center gap-1.5 font-bold text-st-error">
        <ShieldIcon width={14} height={14} aria-hidden />
        {gone ? (hit.state === "released" ? "격리됐다가 풀린 파드입니다" : "격리된 채 지워진 파드입니다") : "보안 탐지로 격리된 파드입니다"}
      </span>
      {hit?.reason ? <span className="text-ink-2">{hit.reason}</span> : null}
      <Link to={{ pathname: "/security", search: `?view=quarantine&namespace=${encodeURIComponent(namespace)}` }} className="font-semibold text-link hover:underline">
        사건 경과 보기
      </Link>
    </p>
  );
}

export function DetailPanel({ onNavigate, graphLink = false }: { onNavigate?: (r: ResourceRef) => void; graphLink?: boolean } = {}) {
  const [url, update] = useUrlState();
  const live = useLiveValues();
  const refTime = useRefTime();
  const uid = url.uid;
  const [showOld, setShowOld] = useStoredFlag(OLD_REPLICA_SETS, false);
  const fixesVisible = useFixesVisible();
  const query = useQuery({ ...resourceDetailQuery(uid ?? "", url.at), enabled: uid !== null });
  const onSelect = useCallback((next: ResourceRef) => (onNavigate ? onNavigate(next) : update({ uid: next.uid }, { replace: false })), [update, onNavigate]);
  const onJump = useCallback((iso: string) => update({ at: iso }, { replace: false }), [update]);
  const onClose = useCallback(() => update({ uid: null }, { replace: false }), [update]);
  const [sp, setSp] = useSearchParams();
  const tab: PanelTab = PANEL_TABS.find((t) => t.id === sp.get("panel"))?.id ?? "summary";
  const pickTab = (id: PanelTab) =>
    setSp(
      (prev) => {
        const next = new URLSearchParams(prev);
        if (id === "summary") next.delete("panel");
        else next.set("panel", id);
        return next;
      },
      { replace: true },
    );

  if (uid === null) {
    return (
      <div className="flex h-full flex-col bg-surface">
        <div className="flex h-11 shrink-0 items-center border-b border-line px-5">
          <h2 className="text-sm font-semibold text-ink-2">상세</h2>
        </div>
        <EmptyState title="리소스를 고르면 여기에 상세가 나옵니다" hint="왼쪽 목록, 그래프의 노드, 변화와 이벤트의 행에서 고를 수 있습니다." />
      </div>
    );
  }

  if (query.isPending) {
    return (
      <div className="flex h-full flex-col bg-surface">
        <PanelHeader title="상세" onClose={onClose} />
        <div className="flex flex-col gap-3 p-5" aria-hidden>
          <SkeletonBlock className="h-5 w-3/4" />
          <SkeletonBlock className="h-6 w-32 rounded-full" />
          <SkeletonBlock className="h-4 w-1/2" />
        </div>
        <SkeletonRows rows={6} />
      </div>
    );
  }

  if (query.isError && !query.data) {
    const notFound = query.error instanceof ApiError && query.error.isNotFound;
    return (
      <div className="flex h-full flex-col bg-surface">
        <PanelHeader title="상세" onClose={onClose} />
        {notFound ? (
          <EmptyState
            title={url.at ? "이 시점에는 없는 리소스입니다" : "수집된 적 없는 리소스입니다"}
            hint={
              url.at
                ? "보고 있는 시점보다 나중에 생겼을 수 있습니다. 시점을 뒤로 옮기거나 지금(LIVE)으로 돌아가 보세요."
                : "KubeScope 가 수집하지 않는 종류의 리소스이거나, 보존 기간이 지나 지워졌습니다."
            }
          />
        ) : (
          <ErrorState error={query.error} onRetry={() => void query.refetch()} />
        )}
      </div>
    );
  }

  const data = query.data;
  if (!data) return null;
  const r = data.resource;
  const workload = workloadOf(r, data.owners);
  const why = isProblem(r.status) ? explainReason(r.reason) : null;
  const facts = summaryFacts(r, { refTime });
  const blocks = detailBlocks(r.kind, r.detail);
  const lines = containerLines(r.detail);
  const containers = containerNames(r.kind, r.detail);
  const children = withoutOld(data.children, showOld);
  // 컨테이너 묶음이 있으면 이미지가 거기 나온다.
  const images = blocks.some((b) => b.id === "containers") ? [] : (r.summary?.images ?? []);
  const created = parseTime(r.summary?.createdAt);

  return (
    <div className="flex h-full min-h-0 flex-col bg-surface">
      <PanelHeader title={`${kindLabel(r.kind)} · ${namespaceLabel(r.namespace)}`} kind={r.kind} onClose={onClose} />
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="flex flex-col gap-3 px-5 pb-4">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
          <p className="display text-xl leading-snug break-all text-ink">{r.name}</p>
            {r.deleted ? (
              <>
                {/* 지워진 것은 "종료 중" 같은 진행형 상태를 앞세우지 않는다: 계속 지워지는 중인 것처럼 보인다 */}
                <span className="rounded-full border border-line-strong bg-raised px-2 py-0.5 text-sm font-semibold text-ink-2">삭제됨</span>
                <span className="text-sm text-ink-3">{`지워지기 직전 상태: ${STATUS_LABEL[r.status] ?? r.status}${r.reason ? ` (${r.reason})` : ""}`}</span>
              </>
            ) : (
              <StatusPill key={r.uid} status={r.status} reason={r.reason} className="max-w-full" />
            )}
          </div>
          {r.kind === "Pod" ? <JailNote uid={r.uid} namespace={r.namespace} reason={r.reason} /> : null}
          <div className="flex flex-wrap gap-2 empty:hidden">
            <Link
              to={{ pathname: `/inspect/${encodeURIComponent(r.uid)}`, search: withFrom(carrySearch(url), inspectFromTab(url.tab)) }}
              title="전체 너비의 화면에서 정보(describe), 로그, YAML 을 봅니다"
              className="inline-flex h-9 items-center gap-2 rounded-md bg-primary px-3 text-sm font-bold text-primary-ink hover:opacity-90"
            >
              <FileIcon width={16} height={16} />
              자세히 보기
            </Link>
            {live && r.kind === "Pod" && !r.deleted && containers.length > 0 ? (
              <Link to={{ pathname: `/inspect/${encodeURIComponent(r.uid)}`, search: withFrom(withView(carrySearch(url), "logs"), inspectFromTab(url.tab)) }} className={BUTTON}>
                <LogsIcon width={16} height={16} />
                로그
              </Link>
            ) : null}
            {canReplay(r.kind) ? (
              <Link
                // LIVE 면 최근 1시간(지금까지), 과거 시점을 보는 중이면 그 시점까지의 1시간.
                to={{ pathname: `/replay/${encodeURIComponent(r.uid)}`, search: replaySearch({ namespace: url.namespace, from: url.atMs === null ? null : toIso(url.atMs - 3_600_000), to: url.at, via: readVia(url.tab) }) }}
                title={url.at ? "이 시점까지 1시간 동안 이 워크로드에 일어난 일을 순서대로 봅니다" : "최근 1시간 동안 이 워크로드에 일어난 일을 순서대로 봅니다"}
                className={BUTTON}
              >
                <ReplayIcon width={16} height={16} />
                재연 보기
              </Link>
            ) : null}
            <details className="relative">
              <summary aria-label="더 보기" title="더 보기" className={`${BUTTON} w-9 cursor-pointer list-none justify-center px-0 [&::-webkit-details-marker]:hidden`}>
                <MoreIcon />
              </summary>
              <div className="absolute right-0 z-20 mt-1 flex w-56 flex-col gap-1 rounded-lg border border-line bg-surface p-1.5 shadow-pop">
                {!graphLink && !r.deleted && !UNLINKED_KINDS.has(r.kind) && url.focus !== r.uid ? (
                  <button type="button" onClick={() => update({ tab: "graph", focus: r.uid }, { replace: false })} title="그래프에서 더블클릭한 것과 같습니다" className={MENU_ITEM}>
                    <GraphIcon width={16} height={16} />
                    연결된 것만 보기
                  </button>
                ) : null}
                {graphLink && !UNLINKED_KINDS.has(r.kind) ? (
                  <Link
                    to={{ pathname: "/explore", search: carrySearch(url, { namespace: url.namespace === null ? null : namespaceParam(r.namespace), uid: r.uid, tab: "graph", focus: r.deleted ? null : r.uid }) }}
                    title="이 리소스와 연결된 것만 그래프로 봅니다"
                    className={MENU_ITEM}
                  >
                    <GraphIcon width={16} height={16} />
                    관계 그래프에서 보기
                  </Link>
                ) : null}
                {canReplay(workload.kind) ? (
                  <Link to={incidentsLink(workload)} title={`최근 7일 동안 ${workload.name} 에 생긴 장애를 봅니다`} className={MENU_ITEM}>
                    <IncidentIcon width={16} height={16} />
                    장애 기록
                  </Link>
                ) : null}
                <AskAbout resource={{ uid: r.uid, kind: r.kind, namespace: r.namespace, name: r.name }} at={url.at} />
              </div>
            </details>
          </div>
          {fixesVisible ? <TargetFixes {...workload} /> : null}
          {query.isError ? <p className="text-xs text-st-error">갱신 실패, 이전 결과를 보여 주는 중</p> : null}
        </div>

        <div role="tablist" aria-label="상세" className="mx-5 flex gap-1 border-b border-line">
          {PANEL_TABS.map((t) => (
            <button key={t.id} type="button" role="tab" aria-selected={tab === t.id} onClick={() => pickTab(t.id)} className={`-mb-px h-10 border-b-2 px-2.5 text-sm ${tab === t.id ? "border-ink font-bold text-ink" : "border-transparent font-semibold text-ink-2 hover:text-ink"}`}>
              {t.label}
              {t.id === "history" && data.history.length + data.events.length > 0 ? <span className="tnum ml-1.5 rounded-full bg-raised px-1.5 text-xs font-semibold text-ink-2">{data.history.length + data.events.length}</span> : null}
            </button>
          ))}
        </div>
        <div role="tabpanel" aria-label={PANEL_TABS.find((t) => t.id === tab)?.label}>
          {tab === "history" ? (
            <>
              <Timeline history={data.history} events={data.events} onJump={onJump} />
              <p className="flex gap-4 px-5 pt-1 pb-4 text-sm font-bold">
                {canReplay(r.kind) ? (
                  <Link to={{ pathname: `/replay/${encodeURIComponent(r.uid)}`, search: replaySearch({ namespace: url.namespace, from: url.atMs === null ? null : toIso(url.atMs - 3_600_000), to: url.at, via: readVia(url.tab) }) }} className="text-link hover:underline">
                    재연으로 보기
                  </Link>
                ) : null}
                <Link to={{ pathname: `/inspect/${encodeURIComponent(r.uid)}`, search: withFrom(carrySearch(url), inspectFromTab(url.tab)) }} className="text-link hover:underline">
                  자세히 보기에서 모두
                </Link>
              </p>
            </>
          ) : (
            <>
          {tab === "summary" ? (
            <div className="flex flex-col gap-3 px-5 pt-4 pb-1">
              <dl className="grid grid-cols-2 gap-x-5 gap-y-3.5 text-sm">
                <Fact label="이 상태가 된 때">
                  <TimeText iso={r.observedAt} />
                </Fact>
                {why ? (
                  <Fact label="왜" className={`font-semibold ${STATUS_TEXT[r.status]}`}>
                    {why}
                  </Fact>
                ) : null}
                {facts.map((f) => (
                  <Fact key={f.label} label={f.label} title={f.title} className={f.tone === "error" ? "font-bold text-st-error" : f.tone === "warn" ? "font-bold text-st-degraded" : "text-ink"}>
                    {f.tone ? <WarnIcon width={14} height={14} className="mr-1 inline shrink-0 align-[-2px]" /> : null}
                    {f.value}
                  </Fact>
                ))}
                {/* 만들어진 때를 알면 그것만, 모르면 KubeScope 가 처음 본 때 (수집 전부터 있던 것은 실제보다 늦다) */}
                <Fact label={created !== null ? "만들어진 때" : "처음 본 때"} title={created !== null ? `KubeScope 가 처음 본 때: ${r.firstSeenAt}` : undefined}>
                  <TimeText iso={created !== null ? (r.summary?.createdAt ?? r.firstSeenAt) : r.firstSeenAt} />
                </Fact>
              </dl>
              {live && !r.deleted && url.at === null && DELETE_KINDS.has(r.kind) ? (
                <div className="flex flex-wrap items-start gap-2 pt-1">
                  <WorkloadActions key={r.uid} target={r} />
                  <DeleteAction key={`delete-${r.uid}`} target={r} />
                </div>
              ) : null}
            </div>
          ) : null}
          {orderSections(r.kind, isProblem(r.status), (id) => !DETAIL_ONLY.has(id) && RELATION_IDS.has(id) === (tab === "relations"), [
            ["usage", USAGE_KINDS.has(r.kind) ? (
              <Section key="usage" id="usage" title="CPU·메모리 사용량">
                <UsageSection key={r.uid} resource={r} onSelect={onSelect} />
              </Section>
            ) : null],
            ["images", images.length > 0 ? (
              <Section key="images" id="images" title="컨테이너 이미지" count={images.length}>
                <ul className="flex flex-col gap-1.5">
                  {images.map((image, i) => (
                    <li key={`${image}-${i}`} className="rounded-md bg-sunken px-2.5 py-1.5 font-mono text-xs leading-relaxed break-all text-ink">
                      {image}
                    </li>
                  ))}
                </ul>
              </Section>
            ) : null],
            ["origin", data.origin ? (
              <Section key="origin" id="origin" title={WORKLOAD_KINDS.has(r.kind) ? "지금 버전의 배포 출처" : "배포 출처"}>
                <OriginSection origin={data.origin} current={r} onSelect={onSelect} />
              </Section>
            ) : null],
            ["owners", data.owners.length > 0 ? (
              <Section key="owners" id="owners" title="소유 사슬">
                <OwnerChain owners={data.owners} current={r} onSelect={onSelect} />
              </Section>
            ) : null],
            ["children", data.children.length > 0 ? (
              <Section key="children" id="children" title="소유한 리소스" count={children.items.length}>
                {data.children.some(isOldReplicaSet) ? (
                  <button type="button" onClick={() => setShowOld(!showOld)} className="mb-1 inline-flex h-8 items-center text-sm font-bold text-accent hover:underline">
                    {showOld ? "이전 ReplicaSet 숨기기" : `이전 ReplicaSet ${children.hidden}개 보기`}
                  </button>
                ) : null}
                <Collapsible items={children.items} initial={8} noun="리소스" render={(c) => <ResourceButton key={c.uid} resource={c} onSelect={onSelect} />} />
              </Section>
            ) : null],
            ["paths", r.kind === "Service" && !r.deleted ? (
              <PathsSection key="paths" uid={r.uid} onSelect={onSelect} frame={(body) => <Section id="paths" title="요청이 가는 길">{body}</Section>} />
            ) : null],
            ["related", data.related.length > 0 ? (
              <Section key="related" id="related" title="관련 리소스" count={data.related.length}>
                <RelatedList related={data.related} onSelect={onSelect} />
              </Section>
            ) : null],
            ["security", r.kind === "Pod" && !r.deleted ? (
              <Section key="security" id="security" title="보안">
                <PodSecuritySection pod={r} />
              </Section>
            ) : null],
            ["placement", r.kind === "Pod" && !r.deleted ? (
              <Section key="placement" id="placement" title="배정할 수 있는 노드" open={false}>
                <SchedulingSection uid={r.uid} />
              </Section>
            ) : null],
            ...blocks.map((b): [string, ReactElement] => [
              b.id,
              (b.id === "containers" || b.id === "init-containers") && lines.some((l) => l.init === (b.id === "init-containers")) ? (
                <Section key={b.id} id={b.id} title={b.title} count={lines.filter((l) => l.init === (b.id === "init-containers")).length}>
                  <ContainerCards lines={lines.filter((l) => l.init === (b.id === "init-containers"))} />
                </Section>
              ) : (
                <DetailBlockView key={b.id} id={b.id} title={b.title} block={b} config={live && b.id === "config-keys" && !r.deleted ? r : undefined} onSelect={onSelect} />
              ),
            ]),
            ["logs", live && r.kind === "Pod" && !r.deleted && containers.length > 0 ? (
              <Section key="logs" id="logs" title="로그">
                <Link to={{ pathname: `/inspect/${encodeURIComponent(r.uid)}`, search: withView(carrySearch(url), "logs") }} className="mb-2 inline-flex h-8 items-center text-sm font-bold text-accent hover:underline">
                  로그 자세히 보기
                </Link>
                <PodLogsView key={r.uid} pod={r} containers={containers} restarts={r.summary?.restarts ?? 0} />
              </Section>
            ) : null],
            ["raw", (
              <Section key="raw" id="raw" title="수집한 원본 (JSON)" open={false}>
                <p className="mb-1.5 text-xs text-ink-3">{`resourceVersion ${r.resourceVersion || "—"}`}</p>
                {r.truncated ? <p className="mb-1.5 text-xs text-st-degraded">내용이 커서 수집할 때 일부를 덜어 냈습니다.</p> : null}
                <pre className="max-h-[360px] overflow-auto rounded-md border border-line bg-sunken p-2.5 font-mono text-xs leading-relaxed text-ink-2">
                  {r.detail === null || r.detail === undefined ? "(없음)" : JSON.stringify(r.detail, null, 2)}
                </pre>
              </Section>
            )],
          ])}
              {tab === "summary" ? (
                <p className="border-t border-line px-5 py-3 text-xs text-ink-3">라벨·주석·원본·로그 전체는 위의 자세히 보기에 있습니다.</p>
              ) : tab === "relations" && !UNLINKED_KINDS.has(r.kind) ? (
                <p className="px-5 py-3">
                  <Link
                    to={{ pathname: "/explore", search: carrySearch(url, { namespace: url.namespace === null ? null : namespaceParam(r.namespace), uid: r.uid, tab: "graph", focus: r.deleted ? null : r.uid }) }}
                    className="text-sm font-bold text-link hover:underline"
                  >
                    관계 그래프에서 보기
                  </Link>
                </p>
              ) : null}
            </>
          )}
        </div>
      </div>
    </div>
  );
}
