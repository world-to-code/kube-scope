import { Fragment, useMemo, useState } from "react";
import { Check, Copy } from "lucide-react";
import { useKubeScope } from "@/lib/kubescope-store";
import {
  ALL_NS,
  events,
  fmtTime,
  INCIDENT_END,
  INCIDENT_START,
  SEVERITY_COLORS,
  type KubeEvent,
  type ObjectKind,
  type Severity,
} from "@/lib/kubescope-data";

import { KindIcon } from "./StatusDot";

const KIND_ORDER: ObjectKind[] = [
  "Deployment",
  "StatefulSet",
  "ReplicaSet",
  "Pod",
  "Service",
  "Ingress",
  "PVC",
  "ConfigMap",
  "Secret",
  "Node",
];

function CopyMessageButton({ value }: { value: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      aria-label="Copy event message"
      onClick={(e) => {
        e.stopPropagation();
        void navigator.clipboard?.writeText(value).then(() => {
          setCopied(true);
          setTimeout(() => setCopied(false), 1200);
        });
      }}
      className="absolute right-2 top-2 rounded p-1 opacity-0 transition-opacity group-hover:opacity-100 focus-visible:opacity-100"
      style={{ color: "var(--ks-text-muted)", backgroundColor: "var(--ks-bg-surface)" }}
    >
      {copied ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
    </button>
  );
}

function EventCard({ ev, dimmed }: { ev: KubeEvent; dimmed: boolean }) {
  const { selectedId, setSelectedId } = useKubeScope();
  const sev = ev.severity.toLowerCase();
  const selected = selectedId === ev.uid;
  return (
    <div className="group relative" style={{ opacity: dimmed ? 0.3 : 1 }}>
      <button
        onClick={() => setSelectedId(ev.uid)}
        className="flex w-full items-start gap-3 rounded border px-3 py-2 text-left transition-all"
        style={{
          borderColor: selected ? "var(--ks-selected)" : "var(--ks-border-subtle)",
          backgroundColor: selected ? "var(--ks-selected-bg)" : "var(--ks-bg-base)",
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
        <KindIcon
          kind={ev.objectKind}
          className="mt-0.5 h-4 w-4 shrink-0"
          style={{ color: `var(--ks-severity-${sev})` }}
        />
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2 pr-6">
            <span className="ks-text-label font-mono" style={{ color: "var(--ks-text-secondary)" }}>
              {ev.objectKind}{" "}
              <span style={{ color: "var(--ks-text-primary)" }}>{ev.objectName}</span>
            </span>
            <span
              className="rounded px-1.5 py-0.5 ks-text-caption font-medium"
              style={{
                backgroundColor: `var(--ks-severity-${sev}-bg)`,
                color: `var(--ks-severity-${sev})`,
              }}
            >
              {ev.reason}
            </span>
          </div>
          {/* Concise one-line summary; full message via title + copy button. */}
          <p
            className="mt-0.5 line-clamp-1 ks-text-body leading-snug"
            title={ev.message}
            style={{ color: "var(--ks-text-muted)" }}
          >
            {ev.message}
          </p>
        </div>
      </button>
      <CopyMessageButton value={ev.message} />
    </div>
  );
}

const SEVERITY_ORDER: Severity[] = ["ERROR", "WARN", "INFO"];

export function TimelineTab() {
  const { scrubbedTime, groupByKind, setGroupByKind, namespace } = useKubeScope();

  // Default to "WARN and above" to hide INFO noise at scale.
  const [severities, setSeverities] = useState<Set<Severity>>(
    () => new Set<Severity>(["ERROR", "WARN"]),
  );
  const [kindFilter, setKindFilter] = useState<ObjectKind | "all">("all");
  const [reasonQuery, setReasonQuery] = useState("");

  const scrubMs = new Date(scrubbedTime).getTime();
  const incStart = new Date(INCIDENT_START).getTime();
  const incEnd = new Date(INCIDENT_END).getTime();

  const nsEvents = useMemo(
    () => (namespace === ALL_NS ? events : events.filter((e) => e.namespace === namespace)),
    [namespace],
  );

  const availableKinds = useMemo(
    () => KIND_ORDER.filter((k) => nsEvents.some((e) => e.objectKind === k)),
    [nsEvents],
  );

  const reasonTerm = reasonQuery.trim().toLowerCase();
  const filtered = useMemo(
    () =>
      nsEvents.filter(
        (e) =>
          severities.has(e.severity) &&
          (kindFilter === "all" || e.objectKind === kindFilter) &&
          (!reasonTerm ||
            e.reason.toLowerCase().includes(reasonTerm) ||
            e.objectName.toLowerCase().includes(reasonTerm)),
      ),
    [nsEvents, severities, kindFilter, reasonTerm],
  );

  const toggleSeverity = (s: Severity) =>
    setSeverities((prev) => {
      const next = new Set(prev);
      if (next.has(s)) next.delete(s);
      else next.add(s);
      return next;
    });

  const defaultSeverities = (s: Set<Severity>) => s.size === 2 && s.has("ERROR") && s.has("WARN");
  const filtersActive =
    !defaultSeverities(severities) || kindFilter !== "all" || reasonTerm.length > 0;

  const grouped = KIND_ORDER.map((kind) => ({
    kind,
    items: filtered.filter((e) => e.objectKind === kind),
  })).filter((g) => g.items.length);

  return (
    <div className="flex h-full flex-col">
      <div
        className="flex items-center justify-between px-4 py-2"
        style={{ borderBottom: "1px solid var(--ks-border-subtle)" }}
      >
        <span
          className="ks-text-caption font-semibold uppercase tracking-widest"
          style={{ color: "var(--ks-text-muted)" }}
        >
          Event Timeline · {filtered.length}/{nsEvents.length} events
        </span>

        <label
          className="flex cursor-pointer items-center gap-2 ks-text-body"
          style={{ color: "var(--ks-text-secondary)" }}
        >
          <input
            type="checkbox"
            checked={groupByKind}
            onChange={(e) => setGroupByKind(e.target.checked)}
          />
          Group by kind
        </label>
      </div>

      {/* filter bar */}
      <div
        className="flex flex-wrap items-center gap-2 px-4 py-2"
        style={{ borderBottom: "1px solid var(--ks-border-subtle)" }}
      >
        <div className="flex items-center gap-1">
          {SEVERITY_ORDER.map((s) => {
            const on = severities.has(s);
            const sev = s.toLowerCase();
            return (
              <button
                key={s}
                onClick={() => toggleSeverity(s)}
                className="rounded px-2 py-1 ks-text-caption font-semibold uppercase tracking-wide transition-all"
                style={{
                  border: `1px solid ${on ? `var(--ks-severity-${sev})` : "var(--ks-border-subtle)"}`,
                  backgroundColor: on ? `var(--ks-severity-${sev}-bg)` : "transparent",
                  color: on ? `var(--ks-severity-${sev})` : "var(--ks-text-dim)",
                }}
              >
                {s}
              </button>
            );
          })}
        </div>

        <select
          value={kindFilter}
          onChange={(e) => setKindFilter(e.target.value as ObjectKind | "all")}
          aria-label="Filter events by resource kind"
          className="rounded px-2 py-1 ks-text-body"
          style={{
            border: "1px solid var(--ks-border-subtle)",
            backgroundColor: "var(--ks-bg-base)",
            color: "var(--ks-text-secondary)",
          }}
        >
          <option value="all">All kinds</option>
          {availableKinds.map((k) => (
            <option key={k} value={k}>
              {k}
            </option>
          ))}
        </select>

        <input
          value={reasonQuery}
          onChange={(e) => setReasonQuery(e.target.value)}
          placeholder="Filter by reason…"
          className="min-w-[140px] flex-1 rounded px-2 py-1 ks-text-body"
          style={{
            border: "1px solid var(--ks-border-subtle)",
            backgroundColor: "var(--ks-bg-base)",
            color: "var(--ks-text-secondary)",
          }}
        />

        {filtersActive && (
          <button
            onClick={() => {
              setSeverities(new Set<Severity>(["ERROR", "WARN"]));
              setKindFilter("all");
              setReasonQuery("");
            }}
            className="rounded px-2 py-1 ks-text-label"
            style={{
              border: "1px solid var(--ks-border-subtle)",
              backgroundColor: "transparent",
              color: "var(--ks-text-muted)",
            }}
          >
            Clear
          </button>
        )}
      </div>

      <div className="relative flex-1 overflow-y-auto px-4 py-3">
        {/* incident band */}
        <IncidentLegend />
        {filtered.length === 0 ? (
          <div
            className="mt-8 rounded border border-dashed px-4 py-10 text-center ks-text-body"
            style={{ borderColor: "var(--ks-border-subtle)", color: "var(--ks-text-dim)" }}
          >
            No events match the current filters.
          </div>
        ) : groupByKind ? (
          <div className="space-y-4">
            {grouped.map((g) => (
              <div key={g.kind}>
                <div className="mb-1.5 flex items-center gap-2">
                  <KindIcon
                    kind={g.kind}
                    className="h-3.5 w-3.5"
                    style={{ color: "var(--ks-text-muted)" }}
                  />
                  <span
                    className="ks-text-caption font-semibold uppercase tracking-widest"
                    style={{ color: "var(--ks-text-muted)" }}
                  >
                    {g.kind}
                  </span>
                  <div
                    className="h-px flex-1"
                    style={{ backgroundColor: "var(--ks-border-subtle)" }}
                  />
                </div>
                <div className="space-y-1.5">
                  {g.items.map((ev) => (
                    <EventCard
                      key={ev.id}
                      ev={ev}
                      dimmed={new Date(ev.timestamp).getTime() > scrubMs}
                    />
                  ))}
                </div>
              </div>
            ))}
          </div>
        ) : (
          <div
            className="relative space-y-1.5 pl-3"
            style={{ borderLeft: "1px solid var(--ks-border-subtle)" }}
          >
            {filtered.map((ev, i) => {
              const evMs = new Date(ev.timestamp).getTime();
              const prevMs = i > 0 ? new Date(filtered[i - 1].timestamp).getTime() : evMs;
              const showMarker = prevMs <= scrubMs && evMs > scrubMs;
              const inIncident = evMs >= incStart && evMs <= incEnd;
              return (
                <Fragment key={ev.id}>
                  {showMarker && <ScrubMarker time={scrubbedTime} />}
                  <div
                    style={{
                      backgroundColor: inIncident ? "var(--ks-incident-band-bg)" : "transparent",
                      borderRadius: 4,
                    }}
                  >
                    <EventCard ev={ev} dimmed={evMs > scrubMs} />
                  </div>
                </Fragment>
              );
            })}
            {scrubMs >= new Date(filtered[filtered.length - 1].timestamp).getTime() && (
              <ScrubMarker time={scrubbedTime} />
            )}
          </div>
        )}
      </div>
    </div>
  );
}

function ScrubMarker({ time }: { time: string }) {
  return (
    <div className="relative my-1 flex items-center gap-2">
      <div className="h-px flex-1" style={{ backgroundColor: "var(--ks-accent)" }} />
      <span
        className="rounded px-1.5 py-0.5 ks-text-caption font-mono"
        style={{ backgroundColor: "var(--ks-accent)", color: "var(--ks-accent-on-dark)" }}
      >
        ▸ {fmtTime(time)}
      </span>
      <div className="h-px w-3" style={{ backgroundColor: "var(--ks-accent)" }} />
    </div>
  );
}

function IncidentLegend() {
  return (
    <div
      className="mb-3 flex items-center gap-2 rounded border px-3 py-1.5 ks-text-label"
      style={{
        borderColor: "var(--ks-status-error-border)",
        backgroundColor: "var(--ks-incident-band-bg)",
        color: "var(--ks-status-error)",
      }}
    >
      <span
        className="h-2 w-2 rounded-full"
        style={{ backgroundColor: "var(--ks-status-error)" }}
      />
      Incident window {fmtTime(INCIDENT_START)} → {fmtTime(INCIDENT_END)} UTC
    </div>
  );
}
