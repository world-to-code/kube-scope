import { useState } from "react";
import { Check, ChevronRight, Copy, GitBranch, MousePointerClick } from "lucide-react";
import { useKubeScope } from "@/lib/kubescope-store";
import {
  eventsForResource,
  fmtTime,
  nodeById,
  relatedResources,
  SEVERITY_COLORS,
  statusAtFrame,
  traceableEventFor,
  type EdgeType,
} from "@/lib/kubescope-data";
import { KindIcon, StatusBadge, StatusDot } from "./StatusDot";

type Tab = "events" | "metadata" | "related";

const EDGE_LABELS: Record<EdgeType, string> = {
  owns: "Owns",
  mounts: "Mounts",
  runsOn: "Runs on",
  selects: "Selects",
  routesTo: "Routes to",
  scales: "Scales",
  binds: "Binds",
  exposes: "Exposes",
  governs: "Governs",
  uses: "Uses",
};

function EmptyState() {
  return (
    <div className="flex h-full flex-col items-center justify-center gap-2 px-6 text-center">
      <MousePointerClick className="h-8 w-8" style={{ color: "var(--ks-border-default)" }} />
      <p className="ks-text-body" style={{ color: "var(--ks-text-muted)" }}>
        No resource selected
      </p>
      <p className="ks-text-caption" style={{ color: "var(--ks-text-faint)" }}>
        Click a node in the tree, timeline, or graph to inspect it.
      </p>
    </div>
  );
}

function Inner({ id }: { id: string }) {
  const { frameIndex, setSelectedId, startTrace, traceActive } = useKubeScope();
  const [tab, setTab] = useState<Tab>("events");
  const node = nodeById(id);
  const evs = eventsForResource(id);
  const ref = node ?? (evs[0] ? { kind: evs[0].objectKind, name: evs[0].objectName } : null);
  if (!ref) return <EmptyState />;
  const status = statusAtFrame(id, frameIndex);
  const related = relatedResources(id);
  const traceEvent = traceableEventFor(id);

  const grouped = related.reduce<Record<string, typeof related>>((acc, r) => {
    (acc[r.type] ??= []).push(r);
    return acc;
  }, {});

  const latestMeta = evs.length ? evs[evs.length - 1].metadata : (node?.meta ?? {});
  const parentId = evs.find((e) => e.parentId)?.parentId ?? null;

  return (
    <div className="flex h-full flex-col">
      <div className="px-3 py-3" style={{ borderBottom: "1px solid var(--ks-border-subtle)" }}>
        <div className="flex items-center gap-2">
          <KindIcon kind={ref.kind} className="h-4 w-4" style={{ color: "var(--ks-accent)" }} />
          <span
            className="ks-text-heading font-mono font-semibold"
            style={{ color: "var(--ks-text-primary)" }}
          >
            {ref.name}
          </span>
        </div>
        <div className="mt-1.5 flex items-center gap-2">
          <span className="ks-text-label" style={{ color: "var(--ks-text-muted)" }}>
            {ref.kind} · ns:{node?.namespace ?? evs[0]?.namespace ?? "—"}
          </span>

          <div className="ml-auto">
            <StatusBadge status={status} />
          </div>
        </div>
        {traceEvent && (
          <button
            onClick={() => startTrace(traceEvent.id)}
            className="mt-2.5 flex w-full items-center justify-center gap-1.5 rounded border px-2 py-1.5 ks-text-body font-medium transition-colors"
            style={{
              borderColor: "var(--ks-status-error-border)",
              backgroundColor: "var(--ks-status-error-bg)",
              color: "var(--ks-status-error)",
            }}
          >
            <GitBranch className="h-3.5 w-3.5" />
            Trace cause
          </button>
        )}
      </div>

      {traceActive && <TraceChain />}

      <div
        className="flex gap-1 px-2 pt-2"
        style={{ borderBottom: "1px solid var(--ks-border-subtle)" }}
      >
        {(["events", "metadata", "related"] as Tab[]).map((t) => (
          <button
            key={t}
            onClick={() => setTab(t)}
            className="rounded-t px-2.5 py-1 ks-text-body capitalize transition-colors"
            style={{
              color: tab === t ? "var(--ks-text-primary)" : "var(--ks-text-muted)",
              borderBottom: tab === t ? "2px solid var(--ks-selected)" : "2px solid transparent",
            }}
          >
            {t}
          </button>
        ))}
      </div>

      <div className="flex-1 overflow-y-auto p-3">
        {tab === "events" &&
          (evs.length ? (
            <div className="space-y-1.5">
              {evs.map((ev) => (
                <div
                  key={ev.id}
                  className="rounded border px-2 py-1.5"
                  style={{ borderColor: "var(--ks-border-subtle)" }}
                >
                  <div className="flex items-center gap-2">
                    <span
                      className="ks-text-caption font-mono"
                      style={{ color: "var(--ks-text-muted)" }}
                    >
                      {fmtTime(ev.timestamp)}
                    </span>
                    <span
                      className="ks-text-label font-medium"
                      style={{ color: "var(--ks-text-secondary)" }}
                    >
                      {ev.reason}
                    </span>
                  </div>
                  <p className="mt-0.5 ks-text-body" style={{ color: "var(--ks-text-muted)" }}>
                    {ev.message}
                  </p>
                </div>
              ))}
            </div>
          ) : (
            <p className="ks-text-body" style={{ color: "var(--ks-text-faint)" }}>
              No events for this resource.
            </p>
          ))}

        {tab === "metadata" && <MetadataView id={id} latestMeta={latestMeta} parentId={parentId} />}

        {tab === "related" &&
          (related.length ? (
            <div className="space-y-3">
              {Object.entries(grouped).map(([type, items]) => (
                <div key={type}>
                  <div
                    className="mb-1 ks-text-caption font-semibold uppercase tracking-widest"
                    style={{ color: "var(--ks-text-muted)" }}
                  >
                    {EDGE_LABELS[type as EdgeType]}
                  </div>
                  <div className="space-y-1">
                    {items.map((r) => (
                      <button
                        key={r.node.id + r.direction}
                        onClick={() => setSelectedId(r.node.id)}
                        className="flex w-full items-center gap-2 rounded border px-2 py-1.5 text-left transition-colors"
                        style={{
                          borderColor: "var(--ks-border-subtle)",
                          backgroundColor: "var(--ks-bg-base)",
                        }}
                      >
                        <StatusDot status={statusAtFrame(r.node.id, frameIndex)} />
                        <KindIcon kind={r.node.kind} className="h-3.5 w-3.5 opacity-60" />
                        <span
                          className="ks-text-label font-mono"
                          style={{ color: "var(--ks-text-secondary)" }}
                        >
                          {r.node.name}
                        </span>
                        <span
                          className="ml-auto ks-text-caption"
                          style={{ color: "var(--ks-text-faint)" }}
                        >
                          {r.direction === "in" ? "←" : "→"}
                        </span>
                      </button>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <p className="ks-text-body" style={{ color: "var(--ks-text-faint)" }}>
              No related resources.
            </p>
          ))}
      </div>
    </div>
  );
}

function TraceChain() {
  const { traceSteps, traceNodeIds, traceSymptom, setSelectedId, clearTrace } = useKubeScope();
  if (!traceSteps.length) {
    return (
      <div
        className="px-3 py-2.5"
        style={{
          borderBottom: "1px solid var(--ks-border-subtle)",
          backgroundColor: "var(--ks-trace-bg)",
        }}
      >
        <div className="flex items-center justify-between">
          <span
            className="ks-text-caption font-semibold uppercase tracking-widest"
            style={{ color: "var(--ks-status-error)" }}
          >
            Cause trace
          </span>
          <button
            onClick={clearTrace}
            className="ks-text-caption"
            style={{ color: "var(--ks-text-muted)" }}
          >
            Clear
          </button>
        </div>
        <p className="mt-1.5 ks-text-body" style={{ color: "var(--ks-text-dim)" }}>
          Could not resolve the cause chain.
        </p>
        <p className="ks-text-caption" style={{ color: "var(--ks-text-faint)" }}>
          The source resource may have been deleted or no related events were found.
        </p>
      </div>
    );
  }
  return (
    <div
      className="px-3 py-2.5"
      style={{
        borderBottom: "1px solid var(--ks-border-subtle)",
        backgroundColor: "var(--ks-trace-bg)",
      }}
    >
      <div className="flex items-center justify-between">
        <span
          className="ks-text-caption font-semibold uppercase tracking-widest"
          style={{ color: "var(--ks-status-error)" }}
        >
          Cause chain · {traceSteps.length}
        </span>
        <button
          onClick={clearTrace}
          className="ks-text-caption"
          style={{ color: "var(--ks-text-muted)" }}
        >
          Clear
        </button>
      </div>
      <p className="mt-1 ks-text-caption" style={{ color: "var(--ks-text-dim)" }}>
        Symptom (top) → root cause (bottom)
      </p>
      <div
        className="relative mt-2 space-y-1.5 pl-3"
        style={{ borderLeft: "1px solid var(--ks-trace-border)" }}
      >
        {traceSteps.map((ev, i) => {
          const sev = ev.severity.toLowerCase();
          const isSymptom = traceSymptom?.id === ev.id;
          const isRoot = i === traceSteps.length - 1;
          return (
            <button
              key={ev.id}
              onClick={() => setSelectedId(ev.uid)}
              className="flex w-full items-start gap-2 rounded border px-2 py-1.5 text-left transition-colors"
              style={{
                borderColor: "var(--ks-border-subtle)",
                backgroundColor: "var(--ks-bg-base)",
                borderLeftColor: SEVERITY_COLORS[ev.severity],
                borderLeftWidth: 3,
              }}
            >
              <span
                className="mt-0.5 ks-text-caption font-mono"
                style={{ color: "var(--ks-text-muted)" }}
              >
                {fmtTime(ev.timestamp)}
              </span>
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span
                    className="ks-text-label font-mono"
                    style={{ color: "var(--ks-text-secondary)" }}
                  >
                    {ev.objectKind}
                  </span>
                  <span
                    className="rounded px-1 py-0.5 ks-text-caption font-medium"
                    style={{
                      backgroundColor: `var(--ks-severity-${sev}-bg)`,
                      color: `var(--ks-severity-${sev})`,
                    }}
                  >
                    {ev.reason}
                  </span>
                  {isSymptom && (
                    <span className="ks-text-caption" style={{ color: "var(--ks-text-muted)" }}>
                      symptom
                    </span>
                  )}
                  {isRoot && !isSymptom && (
                    <span
                      className="ks-text-caption font-semibold"
                      style={{ color: "var(--ks-status-error)" }}
                    >
                      root cause
                    </span>
                  )}
                </div>
                <p
                  className="mt-0.5 truncate ks-text-caption"
                  style={{ color: "var(--ks-text-dim)" }}
                >
                  {ev.objectName}
                </p>
              </div>
            </button>
          );
        })}
      </div>
    </div>
  );
}

// Metadata is grouped into semantic sections instead of a flat dump. Keys not
// matched by any group fall through to a collapsed "Other" section.
const META_GROUPS: { title: string; keys: string[]; defaultOpen: boolean }[] = [
  { title: "Identity", keys: ["uid", "parentId"], defaultOpen: true },
  {
    title: "Workload",
    keys: ["replicas", "available", "readyReplicas", "desired", "image", "restartCount"],
    defaultOpen: true,
  },
  {
    title: "Networking",
    keys: ["readyEndpoints", "statusCode", "clusterIP", "ports", "host"],
    defaultOpen: true,
  },
  { title: "Scheduling", keys: ["node", "zone"], defaultOpen: true },
  { title: "Status", keys: ["reason", "phase", "conditions"], defaultOpen: true },
];

function CopyButton({ value, label }: { value: string; label: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      aria-label={label}
      onClick={(e) => {
        e.stopPropagation();
        void navigator.clipboard?.writeText(value).then(() => {
          setCopied(true);
          setTimeout(() => setCopied(false), 1200);
        });
      }}
      className="shrink-0 rounded p-0.5 opacity-0 transition-opacity group-hover:opacity-100 focus-visible:opacity-100"
      style={{ color: "var(--ks-text-muted)" }}
    >
      {copied ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
    </button>
  );
}

function MetaRow({ k, v }: { k: string; v: string }) {
  return (
    <div
      className="group flex items-center justify-between gap-2 border-b py-1 ks-text-body"
      style={{ borderColor: "var(--ks-border-muted)" }}
    >
      <span className="shrink-0" style={{ color: "var(--ks-text-muted)" }}>
        {k}
      </span>
      <span className="flex min-w-0 items-center justify-end gap-1">
        <span className="truncate text-right" style={{ color: "var(--ks-text-primary)" }} title={v}>
          {v}
        </span>
        <CopyButton value={v} label={`Copy ${k}`} />
      </span>
    </div>
  );
}

function MetaSection({
  title,
  rows,
  defaultOpen,
}: {
  title: string;
  rows: [string, string][];
  defaultOpen: boolean;
}) {
  const [open, setOpen] = useState(defaultOpen);
  if (rows.length === 0) return null;
  return (
    <div>
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        className="flex w-full items-center gap-1.5 py-1 ks-text-caption font-semibold uppercase tracking-widest"
        style={{ color: "var(--ks-text-muted)" }}
      >
        <ChevronRight
          className="h-3 w-3 transition-transform"
          style={{ transform: open ? "rotate(90deg)" : "none" }}
          aria-hidden="true"
        />
        {title}
        <span className="ml-1 font-normal normal-case" style={{ color: "var(--ks-text-faint)" }}>
          {rows.length}
        </span>
      </button>
      {open && (
        <div className="space-y-1 font-mono">
          {rows.map(([k, v]) => (
            <MetaRow key={k} k={k} v={v} />
          ))}
        </div>
      )}
    </div>
  );
}

function MetadataView({
  id,
  latestMeta,
  parentId,
}: {
  id: string;
  latestMeta: Record<string, unknown>;
  parentId: string | null;
}) {
  const all: Record<string, string> = { uid: id };
  if (parentId) all.parentId = parentId;
  for (const [k, v] of Object.entries(latestMeta)) all[k] = String(v);

  const used = new Set<string>();
  const sections = META_GROUPS.map((g) => {
    const rows = g.keys
      .filter((k) => k in all)
      .map((k) => {
        used.add(k);
        return [k, all[k]] as [string, string];
      });
    return { title: g.title, rows, defaultOpen: g.defaultOpen };
  });
  const otherRows = Object.entries(all).filter(([k]) => !used.has(k)) as [string, string][];

  return (
    <div className="space-y-2 ks-text-body">
      {sections.map((s) => (
        <MetaSection key={s.title} {...s} />
      ))}
      <MetaSection title="Other" rows={otherRows} defaultOpen={false} />
    </div>
  );
}

export function DetailPanel() {
  const { selectedId } = useKubeScope();

  const body = selectedId ? <Inner id={selectedId} /> : <EmptyState />;

  return (
    <aside
      className="flex w-[340px] shrink-0 flex-col border-l"
      style={{ borderColor: "var(--ks-border-default)", backgroundColor: "var(--ks-bg-base)" }}
    >
      {body}
    </aside>
  );
}
