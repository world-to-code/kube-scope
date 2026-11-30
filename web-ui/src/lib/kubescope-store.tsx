import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import {
  frames,
  traceCause,
  frameIndexForTime,
  ALL_NS,
  type CauseTrace,
  type Incident,
  type KubeEvent,
} from "./kubescope-data";
import { useTheme, type Theme } from "./use-theme";

export type CenterTab = "overview" | "incidents" | "timeline" | "graph";
export type GraphLayout = "tree" | "workflow";

interface StoreValue {
  selectedId: string | null;
  setSelectedId: (id: string | null) => void;
  frameIndex: number;
  setFrameIndex: (i: number) => void;
  isPlaying: boolean;
  setIsPlaying: (p: boolean) => void;
  togglePlay: () => void;
  centerTab: CenterTab;
  setCenterTab: (t: CenterTab) => void;
  graphLayout: GraphLayout;
  setGraphLayout: (l: GraphLayout) => void;
  graphShowAll: boolean;
  setGraphShowAll: (b: boolean) => void;
  groupByKind: boolean;
  setGroupByKind: (g: boolean) => void;
  namespace: string;
  setNamespace: (n: string) => void;
  search: string;
  setSearch: (s: string) => void;
  scrubbedTime: string;
  jumpToIncident: () => void;
  // Cross-view navigation from the Incidents panel
  focusIncident: (inc: Incident) => void;
  // Causal trace
  traceActive: boolean;
  traceSteps: KubeEvent[];
  traceNodeIds: Set<string>;
  traceRoot: KubeEvent | null;
  traceSymptom: KubeEvent | null;
  startTrace: (eventId: string) => void;
  clearTrace: () => void;
  // Theme
  theme: Theme;
  isDark: boolean;
  toggleTheme: () => void;
}

const StoreContext = createContext<StoreValue | null>(null);

export function KubeScopeProvider({ children }: { children: ReactNode }) {
  const { theme, isDark, toggleTheme } = useTheme();
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [frameIndex, setFrameIndex] = useState(frames.length - 1);
  const [isPlaying, setIsPlaying] = useState(false);
  const [centerTab, setCenterTab] = useState<CenterTab>("overview");
  const [graphLayout, setGraphLayout] = useState<GraphLayout>("tree");
  const [graphShowAll, setGraphShowAll] = useState(false);
  const [groupByKind, setGroupByKind] = useState(false);
  const [namespace, setNamespace] = useState(ALL_NS);
  const [search, setSearch] = useState("");
  const [traceEventId, setTraceEventId] = useState<string | null>(null);

  const trace = useMemo<CauseTrace | null>(
    () => (traceEventId ? traceCause(traceEventId) : null),
    [traceEventId],
  );

  useEffect(() => {
    if (!isPlaying) return;
    const id = setInterval(() => {
      setFrameIndex((i) => (i + 1) % frames.length);
    }, 1200);
    return () => clearInterval(id);
  }, [isPlaying]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement | null;
      const tag = el?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || el?.isContentEditable) {
        return;
      }
      if (e.key === "ArrowLeft") {
        e.preventDefault();
        setIsPlaying(false);
        setFrameIndex((i) => Math.max(0, i - 1));
      } else if (e.key === "ArrowRight") {
        e.preventDefault();
        setIsPlaying(false);
        setFrameIndex((i) => Math.min(frames.length - 1, i + 1));
      } else if (e.key === " " || e.code === "Space") {
        e.preventDefault();
        setIsPlaying((p) => !p);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const value = useMemo<StoreValue>(
    () => ({
      selectedId,
      setSelectedId,
      frameIndex,
      setFrameIndex: (i: number) => {
        setIsPlaying(false);
        setFrameIndex(i);
      },
      isPlaying,
      setIsPlaying,
      togglePlay: () => setIsPlaying((p) => !p),
      centerTab,
      setCenterTab,
      graphLayout,
      setGraphLayout,
      graphShowAll,
      setGraphShowAll,
      groupByKind,
      setGroupByKind,
      namespace,
      setNamespace,
      search,
      setSearch,
      scrubbedTime: frames[frameIndex].at,
      jumpToIncident: () => {
        setIsPlaying(false);
        const idx = frames.reduce(
          (best, f, i) => (f.errorCount > frames[best].errorCount ? i : best),
          0,
        );
        setFrameIndex(idx);
      },
      focusIncident: (inc: Incident) => {
        setIsPlaying(false);
        if (inc.namespace) setNamespace(inc.namespace === "cluster" ? ALL_NS : inc.namespace);
        setSelectedId(inc.rootResource);
        setFrameIndex(frameIndexForTime(inc.startsAt));
        setCenterTab("graph");
        setGraphLayout("tree");
        setTraceEventId(null);
      },
      traceActive: !!trace,
      traceSteps: trace?.steps ?? [],
      traceNodeIds: trace?.nodeIds ?? new Set<string>(),
      traceRoot: trace?.root ?? null,
      traceSymptom: trace?.symptom ?? null,
      startTrace: (eventId: string) => {
        setIsPlaying(false);
        setTraceEventId(eventId);
        setCenterTab("graph");
        setGraphLayout("tree");
      },
      clearTrace: () => setTraceEventId(null),
      // Theme
      theme,
      isDark,
      toggleTheme,
    }),
    [
      selectedId,
      frameIndex,
      isPlaying,
      centerTab,
      graphLayout,
      graphShowAll,
      groupByKind,
      namespace,
      search,
      trace,
      theme,
      isDark,
      toggleTheme,
    ],
  );

  return <StoreContext.Provider value={value}>{children}</StoreContext.Provider>;
}

export function useKubeScope() {
  const ctx = useContext(StoreContext);
  if (!ctx) throw new Error("useKubeScope must be used within KubeScopeProvider");
  return ctx;
}
