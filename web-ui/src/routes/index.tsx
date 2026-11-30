import { createFileRoute } from "@tanstack/react-router";
import { KubeScopeProvider, useKubeScope } from "@/lib/kubescope-store";
import { TopBar } from "@/components/kubescope/TopBar";
import { ResourceTree } from "@/components/kubescope/ResourceTree";
import { TimelineTab } from "@/components/kubescope/TimelineTab";
import { GraphTab } from "@/components/kubescope/GraphTab";
import { DetailPanel } from "@/components/kubescope/DetailPanel";
import { TimeTravelBar } from "@/components/kubescope/TimeTravelBar";
import { ClusterOverview } from "@/components/kubescope/ClusterOverview";
import { IncidentsPanel } from "@/components/kubescope/IncidentsPanel";
import { incidentTally } from "@/lib/kubescope-data";

export const Route = createFileRoute("/")({
  head: () => ({
    meta: [
      { title: "KubeScope — Kubernetes Runtime Explorer" },
      {
        name: "description",
        content:
          "Read-only SRE debugging tool: time-ordered event timeline, resource relationship graph, and a time-travel slider that replays cluster state.",
      },
      { property: "og:title", content: "KubeScope — Kubernetes Runtime Explorer" },
      {
        property: "og:description",
        content:
          "Replay why a Kubernetes cluster broke with a timeline, relationship graph, and time travel.",
      },
    ],
  }),
  component: () => (
    <KubeScopeProvider>
      <KubeScopePage />
    </KubeScopeProvider>
  ),
});

function CenterPanel() {
  const { centerTab, setCenterTab } = useKubeScope();
  const tally = incidentTally();
  const tabs = ["overview", "incidents", "timeline", "graph"] as const;
  return (
    <div className="flex min-w-0 flex-1 flex-col" style={{ backgroundColor: "var(--ks-bg-base)" }}>
      <div
        className="flex gap-1 px-3 pt-2"
        style={{ borderBottom: "1px solid var(--ks-border-subtle)" }}
      >
        {tabs.map((t) => (
          <button
            key={t}
            onClick={() => setCenterTab(t)}
            className="flex items-center gap-1.5 rounded-t px-3 py-1.5 text-xs font-medium capitalize transition-colors"
            style={{
              color: centerTab === t ? "var(--ks-text-primary)" : "var(--ks-text-muted)",
              borderBottom:
                centerTab === t ? "2px solid var(--ks-selected)" : "2px solid transparent",
            }}
          >
            {t}
            {t === "incidents" && tally.open > 0 && (
              <span
                className="rounded-full px-1.5 text-[9px] font-semibold"
                style={{
                  backgroundColor: "var(--ks-status-error-bg)",
                  color: "var(--ks-status-error)",
                }}
              >
                {tally.open}
              </span>
            )}
          </button>
        ))}
      </div>
      <div className="min-h-0 flex-1">
        {centerTab === "overview" && <ClusterOverview />}
        {centerTab === "incidents" && <IncidentsPanel />}
        {centerTab === "timeline" && <TimelineTab />}
        {centerTab === "graph" && <GraphTab />}
      </div>
    </div>
  );
}

function KubeScopePage() {
  return (
    <div
      className="flex h-screen flex-col overflow-hidden"
      style={{ backgroundColor: "var(--ks-bg-root)", color: "var(--ks-text-secondary)" }}
    >
      <TopBar />
      <div className="flex min-h-0 flex-1">
        <ResourceTree />
        <CenterPanel />
        <DetailPanel />
      </div>
      <TimeTravelBar />
    </div>
  );
}
