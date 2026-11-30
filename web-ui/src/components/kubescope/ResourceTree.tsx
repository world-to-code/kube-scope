import { useMemo } from "react";
import { useKubeScope } from "@/lib/kubescope-store";
import { buildTree, statusAtFrame, type TreeNode } from "@/lib/kubescope-data";
import { KindIcon, StatusDot } from "./StatusDot";

function matches(node: TreeNode, q: string): boolean {
  if (!q) return true;
  if (node.node.name.toLowerCase().includes(q) || node.node.kind.toLowerCase().includes(q))
    return true;
  return node.children.some((c) => matches(c, q));
}

function Row({ node, depth }: { node: TreeNode; depth: number }) {
  const { selectedId, setSelectedId, frameIndex, search } = useKubeScope();
  const q = search.trim().toLowerCase();
  if (!matches(node, q)) return null;
  const status = statusAtFrame(node.node.id, frameIndex);
  const selected = selectedId === node.node.id;

  return (
    <>
      <button
        onClick={() => setSelectedId(node.node.id)}
        className="flex w-full items-center gap-2 rounded px-2 py-1 text-left ks-text-body transition-colors"
        style={{
          paddingLeft: 8 + depth * 14,
          backgroundColor: selected ? "var(--ks-selected-bg-strong)" : "transparent",
          color: status === "gone" ? "var(--ks-text-faint)" : "var(--ks-text-secondary)",
        }}
        onMouseEnter={(e) => {
          if (!selected) e.currentTarget.style.backgroundColor = "var(--ks-bg-surface)";
        }}
        onMouseLeave={(e) => {
          if (!selected) e.currentTarget.style.backgroundColor = "transparent";
        }}
      >
        <StatusDot status={status} />
        <KindIcon kind={node.node.kind} className="h-3.5 w-3.5 shrink-0 opacity-70" />
        <span className="truncate font-mono">{node.node.name}</span>
      </button>
      {node.children.map((c) => (
        <Row key={c.node.id} node={c} depth={depth + 1} />
      ))}
    </>
  );
}

export function ResourceTree() {
  const { namespace } = useKubeScope();
  const tree = useMemo(() => buildTree(namespace), [namespace]);

  return (
    <aside
      className="flex w-[260px] shrink-0 flex-col border-r"
      style={{ borderColor: "var(--ks-border-default)", backgroundColor: "var(--ks-bg-base)" }}
    >
      <div
        className="px-3 py-2 ks-text-caption font-semibold uppercase tracking-widest"
        style={{ color: "var(--ks-text-muted)", borderBottom: "1px solid var(--ks-border-subtle)" }}
      >
        Resources · {tree.length}
      </div>
      <div className="flex-1 overflow-y-auto p-1.5">
        {tree.length === 0 ? (
          <div className="px-2 py-4 ks-text-body" style={{ color: "var(--ks-text-dim)" }}>
            No workloads in this namespace.
          </div>
        ) : (
          tree.map((t) => <Row key={t.node.id} node={t} depth={0} />)
        )}
      </div>
    </aside>
  );
}
