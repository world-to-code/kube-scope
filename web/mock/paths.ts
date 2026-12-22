import type { PathEntry, PathsResponse, PathSplit, ResourceRef } from "../src/api/types";
import { lensOf } from "../src/lib/lens.ts";
import type { MockResource, World } from "./world.ts";

const rec = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : v === undefined ? [] : [v]);
const text = (v: unknown): string =>
  v && typeof v === "object" ? Object.entries(v).map(([k, x]) => `${k} ${String(x)}`).join(", ") : v === undefined || v === null ? "" : String(v);
const fields = (r: MockResource) => rec(rec(rec(r.detail).lens).fields);

/**
 * 백엔드의 requestPaths 와 같은 모양. 모의 세계의 Pod 에는 판(version) 라벨이 없으므로
 * 대상 규칙의 마지막 판이 Pod 하나, 나머지가 첫 판이라고 본다.
 */
export function pathsOf(w: World, uid: string, at: string): PathsResponse | null {
  const svc = w.resources.get(uid);
  if (!svc || svc.ref.kind !== "Service") return null;
  const ref = (r: MockResource): ResourceRef => r.ref;
  const pods = w.edges.filter((e) => e.source === uid && e.type === "selects" && w.resources.get(e.target)?.ref.kind === "Pod").length;
  const incoming = w.edges.filter((e) => e.target === uid).map((e) => ({ e, src: w.resources.get(e.source) })).filter((x): x is { e: (typeof x)["e"]; src: MockResource } => !!x.src);

  const subsetPods = new Map<string, number>();
  const rules = incoming
    .filter(({ e, src }) => e.type === "refers" && lensOf(src.ref.kind)?.role === "route")
    .map(({ src }) => {
      const f = fields(src);
      const names = list(f["spec.subsets[].name"]).map(text);
      const labels = list(f["spec.subsets[].labels"]);
      const subsets = names.map((name, i) => {
        const n = names.length > 1 ? (i === names.length - 1 ? Math.min(1, pods) : Math.max(0, pods - 1)) : pods;
        subsetPods.set(name, n);
        return { name, labels: Object.fromEntries(Object.entries(rec(labels[i])).map(([k, v]) => [k, String(v)])), pods: n };
      });
      const outlier = text(f["spec.trafficPolicy.outlierDetection.consecutive5xxErrors"]);
      return { ref: ref(src), tls: text(f["spec.trafficPolicy.tls.mode"]) || undefined, outlier: outlier ? `연속 5xx ${outlier}번이면 뺌` : undefined, subsets };
    });
  const watchers = incoming.filter(({ e, src }) => e.type === "selects" && lensOf(src.ref.kind)?.role === "observe").map(({ src }) => ref(src));

  const entries: PathEntry[] = incoming
    .filter(({ e }) => e.type === "routes")
    .map(({ src }) => {
      const via = w.edges.filter((g) => g.target === src.ref.uid && g.type === "routes").flatMap((g) => (w.resources.get(g.source) ? [ref(w.resources.get(g.source) as MockResource)] : []));
      const f = fields(src);
      // 목적지마다 남긴 줄 (백엔드의 splitsOf 와 같은 규칙)
      const rows = list(f["spec.http[].route[]{destination.host,destination.subset,weight}"]).map(rec);
      const splits: PathSplit[] = rows.flatMap((r) => {
        if (text(r["destination.host"]).split(".")[0] !== svc.ref.name) return [];
        const subset = text(r["destination.subset"]) || undefined;
        const w = Number(text(r.weight));
        return [{ subset, weight: text(r.weight) && Number.isFinite(w) ? w : undefined, pods: subset ? subsetPods.get(subset) : undefined }];
      });
      const retries = list(f["spec.http[].retries.attempts"]).map(text).join(", ");
      return {
        via,
        route: ref(src),
        hosts: list(f["spec.hosts[]"]).map(text),
        match: list(f["spec.http[].match[].uri"]).map(text),
        timeout: list(f["spec.http[].timeout"]).map(text).join(", ") || undefined,
        retries: retries ? `${retries}번` : undefined,
        splits: splits.length > 0 ? splits : [{ pods }],
      };
    });
  return { at, service: ref(svc), pods, entries, rules, watchers };
}
