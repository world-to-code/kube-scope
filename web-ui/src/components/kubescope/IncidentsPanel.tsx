import { useMemo, useState } from "react";
import { useKubeScope } from "@/lib/kubescope-store";
import {
  ALL_NS,
  fmtTime,
  incidents,
  incidentTally,
  SEVERITY_COLORS,
  type Incident,
  type Severity,
} from "@/lib/kubescope-data";

const SEV_RANK: Record<Severity, number> = { ERROR: 2, WARN: 1, INFO: 0 };

const incidentTypes = Array.from(new Set(incidents.map((i) => i.type))).sort();

function sortIncidents(list: Incident[]): Incident[] {
  return [...list].sort((a, b) => {
    const ao = a.resolvedAt ? 1 : 0;
    const bo = b.resolvedAt ? 1 : 0;
    if (ao !== bo) return ao - bo; // open first
    if (SEV_RANK[b.severity] !== SEV_RANK[a.severity])
      return SEV_RANK[b.severity] - SEV_RANK[a.severity];
    return new Date(a.startsAt).getTime() - new Date(b.startsAt).getTime();
  });
}

export function IncidentsPanel() {
  const { focusIncident, selectedId, namespace } = useKubeScope();
  const tally = incidentTally();

  const [typeFilter, setTypeFilter] = useState<string>("all");
  const [openOnly, setOpenOnly] = useState(false);

  const filtered = useMemo(() => {
    const list = incidents.filter(
      (i) =>
        (namespace === ALL_NS || i.namespace === namespace || i.namespace === "cluster") &&
        (typeFilter === "all" || i.type === typeFilter) &&
        (!openOnly || !i.resolvedAt),
    );
    return sortIncidents(list);
  }, [typeFilter, openOnly, namespace]);

  return (
    <div className="flex h-full flex-col">
      <div
        className="flex flex-wrap items-center gap-3 px-4 py-2"
        style={{ borderBottom: "1px solid var(--ks-border-subtle)" }}
      >
        <span
          className="ks-text-caption font-semibold uppercase tracking-widest"
          style={{ color: "var(--ks-text-muted)" }}
        >
          Incidents
        </span>
        <span className="flex items-center gap-2 ks-text-label font-mono">
          <span style={{ color: "var(--ks-severity-error)" }}>ERROR {tally.error}</span>
          <span style={{ color: "var(--ks-severity-warn)" }}>WARN {tally.warn}</span>
          <span style={{ color: "var(--ks-text-secondary)" }}>
            open {tally.open}/{tally.total}
          </span>
        </span>
      </div>

      <div
        className="flex flex-wrap items-center gap-2 px-4 py-2"
        style={{ borderBottom: "1px solid var(--ks-border-subtle)" }}
      >
        <select
          value={typeFilter}
          onChange={(e) => setTypeFilter(e.target.value)}
          className="rounded px-2 py-1 ks-text-body"
          style={{
            border: "1px solid var(--ks-border-subtle)",
            backgroundColor: "var(--ks-bg-base)",
            color: "var(--ks-text-secondary)",
          }}
        >
          <option value="all">All types</option>
          {incidentTypes.map((t) => (
            <option key={t} value={t}>
              {t}
            </option>
          ))}
        </select>
        <label
          className="flex cursor-pointer items-center gap-1.5 ks-text-body"
          style={{ color: "var(--ks-text-secondary)" }}
        >
          <input
            type="checkbox"
            checked={openOnly}
            onChange={(e) => setOpenOnly(e.target.checked)}
          />
          Open only
        </label>
        <span className="ml-auto ks-text-caption font-mono" style={{ color: "var(--ks-text-dim)" }}>
          {filtered.length}/{incidents.length}
          {namespace !== ALL_NS ? ` · ns:${namespace}` : ""}
        </span>
      </div>

      <div className="flex-1 overflow-y-auto p-3">
        {filtered.length === 0 ? (
          <div
            className="mt-8 rounded border border-dashed px-4 py-10 text-center ks-text-body"
            style={{ borderColor: "var(--ks-border-subtle)", color: "var(--ks-text-dim)" }}
          >
            No incidents match the current filters.
          </div>
        ) : (
          <div className="space-y-1.5">
            {filtered.map((inc) => {
              const sev = inc.severity.toLowerCase();
              const open = !inc.resolvedAt;
              const selected = selectedId === inc.rootResource;
              return (
                <button
                  key={inc.id}
                  onClick={() => focusIncident(inc)}
                  className="flex w-full items-start gap-3 rounded border px-3 py-2 text-left transition-all"
                  style={{
                    borderColor: selected ? "var(--ks-selected)" : "var(--ks-border-subtle)",
                    backgroundColor: selected ? "var(--ks-selected-bg)" : "var(--ks-bg-base)",
                    borderLeftColor: SEVERITY_COLORS[inc.severity],
                    borderLeftWidth: 3,
                  }}
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span
                        className="rounded px-1.5 py-0.5 ks-text-caption font-semibold"
                        style={{
                          backgroundColor: `var(--ks-severity-${sev}-bg)`,
                          color: `var(--ks-severity-${sev})`,
                        }}
                      >
                        {inc.type}
                      </span>
                      <span
                        className="ks-text-label font-mono"
                        style={{ color: "var(--ks-text-muted)" }}
                      >
                        ns:{inc.namespace}
                      </span>
                      <span
                        className="rounded px-1.5 py-0.5 ks-text-caption font-medium uppercase tracking-wide"
                        style={{
                          color: open ? "var(--ks-status-error)" : "var(--ks-status-healthy)",
                          backgroundColor: open
                            ? "var(--ks-status-error-bg)"
                            : "var(--ks-status-healthy-bg)",
                        }}
                      >
                        {open ? "● open" : "resolved"}
                      </span>
                    </div>
                    <p
                      className="mt-1 ks-text-body leading-snug"
                      style={{ color: "var(--ks-text-secondary)" }}
                    >
                      {inc.summary}
                    </p>
                  </div>
                  <span
                    className="mt-0.5 shrink-0 ks-text-caption font-mono"
                    style={{ color: "var(--ks-text-dim)" }}
                  >
                    {fmtTime(inc.startsAt)}
                  </span>
                </button>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
