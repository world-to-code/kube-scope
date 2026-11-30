import { Activity, AlertTriangle, Moon, Sun } from "lucide-react";
import { useKubeScope } from "@/lib/kubescope-store";
import { ALL_NS, fmtTime, namespaceSummaries, namespaces, type Status } from "@/lib/kubescope-data";

const STATUS_RANK: Record<Status, number> = {
  error: 5,
  degraded: 4,
  pending: 3,
  terminating: 2,
  gone: 1,
  healthy: 0,
};

// namespaces sorted with error/degraded first, for the dropdown order.
const summaryByNs = new Map(namespaceSummaries.map((s) => [s.namespace, s]));
const orderedNamespaces = [...namespaces].sort((a, b) => {
  const ra = STATUS_RANK[summaryByNs.get(a)?.status ?? "healthy"];
  const rb = STATUS_RANK[summaryByNs.get(b)?.status ?? "healthy"];
  if (ra !== rb) return rb - ra;
  return a.localeCompare(b);
});

export function TopBar() {
  const {
    namespace,
    setNamespace,
    search,
    setSearch,
    scrubbedTime,
    jumpToIncident,
    isDark,
    toggleTheme,
  } = useKubeScope();

  return (
    <header
      className="flex h-12 shrink-0 items-center gap-4 border-b px-4"
      style={{ borderColor: "var(--ks-border-default)", backgroundColor: "var(--ks-bg-base)" }}
    >
      <div className="flex items-center gap-2">
        <Activity className="h-5 w-5" style={{ color: "var(--ks-accent)" }} />
        <span
          className="ks-text-heading font-semibold tracking-tight"
          style={{ color: "var(--ks-text-primary)" }}
        >
          KubeScope
        </span>
        <span
          className="ml-1 hidden ks-text-caption uppercase tracking-widest sm:inline"
          style={{ color: "var(--ks-text-muted)" }}
        >
          Runtime Explorer
        </span>
      </div>

      <select
        value={namespace}
        onChange={(e) => setNamespace(e.target.value)}
        aria-label="Filter by namespace"
        className="h-7 rounded border bg-transparent px-2 ks-text-body font-mono outline-none"
        style={{ borderColor: "var(--ks-border-default)", color: "var(--ks-text-primary)" }}
      >
        <option value={ALL_NS} style={{ backgroundColor: "var(--ks-bg-surface)" }}>
          All namespaces
        </option>
        {orderedNamespaces.map((ns) => {
          const s = summaryByNs.get(ns);
          const badge = s && s.openIncidents > 0 ? ` (${s.openIncidents})` : "";
          return (
            <option key={ns} value={ns} style={{ backgroundColor: "var(--ks-bg-surface)" }}>
              ns:{ns}
              {badge}
            </option>
          );
        })}
      </select>

      <input
        value={search}
        onChange={(e) => setSearch(e.target.value)}
        placeholder="Search resources…"
        className="h-7 w-44 rounded border bg-transparent px-2 ks-text-body font-mono outline-none placeholder:opacity-50 md:w-56"
        style={{ borderColor: "var(--ks-border-default)", color: "var(--ks-text-primary)" }}
      />

      <button
        onClick={jumpToIncident}
        className="flex h-7 items-center gap-1.5 rounded border px-2 ks-text-body font-medium transition-colors"
        style={{
          borderColor: "var(--ks-status-error-border)",
          color: "var(--ks-status-error)",
          backgroundColor: "var(--ks-status-error-bg)",
        }}
      >
        <AlertTriangle className="h-3.5 w-3.5" />
        <span className="hidden sm:inline">Jump to incident</span>
      </button>

      <div className="ml-auto flex items-center gap-4">
        <span
          className="flex items-center gap-1.5 rounded-full px-2 py-0.5 ks-text-label font-medium"
          style={{
            color: "var(--ks-status-healthy)",
            backgroundColor: "var(--ks-status-healthy-bg)",
          }}
        >
          <span
            className="h-2 w-2 rounded-full"
            style={{
              backgroundColor: "var(--ks-status-healthy)",
              boxShadow: "0 0 6px var(--ks-status-healthy-glow)",
            }}
          />
          Live
        </span>
        <span className="ks-text-label font-mono" style={{ color: "var(--ks-text-muted)" }}>
          {fmtTime(scrubbedTime)} UTC
        </span>

        {/* Theme toggle — switches between dark and light token sets */}
        <button
          onClick={toggleTheme}
          aria-label={isDark ? "Switch to light mode" : "Switch to dark mode"}
          title={isDark ? "Switch to light mode" : "Switch to dark mode"}
          className="flex h-7 w-7 items-center justify-center rounded border transition-colors focus-visible:outline-none focus-visible:ring-2"
          style={{
            borderColor: "var(--ks-border-default)",
            color: "var(--ks-text-muted)",
            backgroundColor: "transparent",
          }}
          onMouseEnter={(e) => {
            (e.currentTarget as HTMLButtonElement).style.color = "var(--ks-text-primary)";
            (e.currentTarget as HTMLButtonElement).style.backgroundColor = "var(--ks-bg-overlay)";
          }}
          onMouseLeave={(e) => {
            (e.currentTarget as HTMLButtonElement).style.color = "var(--ks-text-muted)";
            (e.currentTarget as HTMLButtonElement).style.backgroundColor = "transparent";
          }}
        >
          {isDark ? (
            <Sun className="h-3.5 w-3.5" aria-hidden="true" />
          ) : (
            <Moon className="h-3.5 w-3.5" aria-hidden="true" />
          )}
        </button>
      </div>
    </header>
  );
}
