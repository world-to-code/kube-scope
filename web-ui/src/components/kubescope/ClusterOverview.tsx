import { useKubeScope } from "@/lib/kubescope-store";
import {
  ALL_NS,
  incidents,
  namespaceSummaries,
  STATUS_COLORS,
  type Status,
} from "@/lib/kubescope-data";

const STATUS_RANK: Record<Status, number> = {
  error: 5,
  degraded: 4,
  pending: 3,
  terminating: 2,
  gone: 1,
  healthy: 0,
};

const sorted = [...namespaceSummaries].sort(
  (a, b) => STATUS_RANK[b.status] - STATUS_RANK[a.status],
);

const totals = namespaceSummaries.reduce(
  (acc, n) => {
    acc.resources += n.resources;
    acc.open += n.openIncidents;
    return acc;
  },
  { resources: 0, open: 0 },
);

export function ClusterOverview() {
  const { setNamespace, setCenterTab } = useKubeScope();

  const enter = (ns: string) => {
    setNamespace(ns);
    setCenterTab("incidents");
  };

  return (
    <div className="h-full overflow-y-auto p-5">
      <div className="mb-4 flex items-baseline gap-3">
        <h2
          className="ks-text-caption font-semibold uppercase tracking-widest"
          style={{ color: "var(--ks-text-muted)" }}
        >
          Cluster Overview
        </h2>
        <span className="ks-text-caption font-mono" style={{ color: "var(--ks-text-dim)" }}>
          {namespaceSummaries.length} namespaces · {totals.resources} resources ·{" "}
          <span style={{ color: "var(--ks-status-error)" }}>{totals.open} open incidents</span>
        </span>
      </div>

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3 2xl:grid-cols-4">
        {sorted.map((ns) => (
          <button
            key={ns.namespace}
            onClick={() => enter(ns.namespace)}
            className="rounded-md border p-4 text-left transition-all hover:scale-[1.02]"
            style={{
              borderColor: `var(--ks-status-${ns.status}-border)`,
              backgroundColor: `var(--ks-status-${ns.status}-bg-card)`,
            }}
          >
            <div className="flex items-center justify-between">
              <span
                className="ks-text-heading font-mono font-semibold"
                style={{ color: "var(--ks-text-primary)" }}
              >
                {ns.namespace}
              </span>
              <span
                className="h-2.5 w-2.5 rounded-full"
                style={{
                  backgroundColor: STATUS_COLORS[ns.status],
                  boxShadow: `0 0 8px var(--ks-status-${ns.status}-glow)`,
                }}
              />
            </div>
            <div className="mt-3 flex items-end justify-between">
              <div>
                <div
                  className="ks-text-display font-semibold"
                  style={{ color: STATUS_COLORS[ns.status] }}
                >
                  {ns.openIncidents}
                </div>
                <div
                  className="ks-text-caption uppercase tracking-wide"
                  style={{ color: "var(--ks-text-muted)" }}
                >
                  open incidents
                </div>
              </div>
              <div
                className="text-right ks-text-caption font-mono"
                style={{ color: "var(--ks-text-dim)" }}
              >
                <div>{ns.resources} resources</div>
                <div>{ns.incidents} total</div>
              </div>
            </div>
          </button>
        ))}
      </div>

      <div className="mt-6 flex items-center gap-3">
        <button
          onClick={() => {
            setNamespace(ALL_NS);
            setCenterTab("incidents");
          }}
          className="rounded border px-3 py-1.5 ks-text-body"
          style={{
            borderColor: "var(--ks-border-subtle)",
            color: "var(--ks-text-secondary)",
            backgroundColor: "var(--ks-bg-base)",
          }}
        >
          View all incidents ({incidents.length})
        </button>
        <span className="ks-text-caption" style={{ color: "var(--ks-text-dim)" }}>
          Click a namespace card to drill in.
        </span>
      </div>
    </div>
  );
}
