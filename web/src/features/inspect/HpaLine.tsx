import { useQuery } from "@tanstack/react-query";
import { resourceDetailQuery } from "../../api/queries";
import type { ResourceDetailResponse, ResourceRef } from "../../api/types";
import { hpaSummary } from "../../lib/hpa";
import { useUrlState } from "../../lib/params";

/** 워크로드를 HPA 가 맡고 있으면 그 범위, 지금 개수, 목표, 상태를 한 줄로 보인다. "왜 늘지 않았나" 를 상세에서 바로 본다. */
export function HpaLine({ data, onSelect }: { data: ResourceDetailResponse; onSelect: (r: ResourceRef) => void }) {
  const [url] = useUrlState();
  const hpa = data.related.find((r) => r.type === "scales" && r.direction === "in" && r.resource.kind === "HorizontalPodAutoscaler")?.resource;
  const q = useQuery({ ...resourceDetailQuery(hpa?.uid ?? "", url.at), enabled: hpa !== undefined });
  if (!hpa || !q.data) return null;
  const s = hpaSummary(q.data.resource.detail);
  return (
    <section aria-label="자동 확장" className="mb-3 flex flex-wrap items-baseline gap-x-3 gap-y-1 rounded-lg border border-line bg-raised px-3 py-2 text-sm">
      <button type="button" onClick={() => onSelect(hpa)} className="font-bold text-accent hover:underline">
        자동 확장 {hpa.name}
      </button>
      <span className="text-ink">{s.range}</span>
      <span className="text-ink">{s.replicas}</span>
      <span className="text-ink-2">목표 {s.goals}</span>
      {s.state ? <span className={s.state.warn ? "font-bold text-st-degraded" : "text-ink-2"}>{s.state.text}</span> : null}
    </section>
  );
}
