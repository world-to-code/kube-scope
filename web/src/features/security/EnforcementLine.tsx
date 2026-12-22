import { useState } from "react";
import { Link } from "react-router";
import type { AnyRef, ReachEnforcement } from "../../api/types";

/** 통신 확인 맨 위의 한 줄: 네트워크 정책을 실제로 지키는 것. 못 찾으면 결과를 믿지 말라고 크게 알린다. */
export function EnforcementLine({ e, unenforced = [] }: { e: ReachEnforcement; unenforced?: readonly AnyRef[] }) {
  const [open, setOpen] = useState(false);
  if (e.state === "unknown") return null;
  if (e.state === "none") {
    return (
      <div role="alert" className="rounded-md border border-st-degraded/50 bg-st-degraded/10 px-4 py-3 text-sm">
        <p className="font-bold text-st-degraded">정책을 지키는 에이전트를 찾지 못했습니다</p>
        <p className="mt-1 text-ink-2">
          이 클러스터에서는 NetworkPolicy 가 적용되지 않을 수 있습니다. 아래의 막힘과 허용은 정책 설정으로 계산한 결과이며, 실제로는 모두 통할 수 있습니다.
          {e.networkOnly.length > 0 ? ` ${e.networkOnly.join(", ")} 은 망만 맡고 정책을 지키지 않습니다.` : ""}
        </p>
        <button type="button" onClick={() => setOpen(!open)} aria-expanded={open} className="mt-1 text-xs font-bold text-accent hover:underline">
          {open ? "찾아본 것 접기" : "찾아본 것 보기"}
        </button>
        {open ? <p className="mt-1 text-xs text-ink-3">{e.looked.join(", ")}. 관리형 클러스터처럼 에이전트가 보이지 않는 경우도 있습니다.</p> : null}
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-1 text-sm">
      {e.enforcers.map((x) => (
        <p key={x.name} className="text-ink-2">
          <span className="text-ink-3">정책을 지키는 것 </span>
          <span className="font-bold text-ink">{x.name}</span>
          {x.source ? (
            <>
              {" · "}
              <Link to={`/inspect/${encodeURIComponent(x.source.uid)}`} className="text-accent hover:underline">
                {x.source.namespace ? `${x.source.namespace}/` : ""}
                {x.source.name}
              </Link>
            </>
          ) : null}
          <span className="text-ink-3"> · {x.knows.join(", ")}</span>
          {x.note ? <span className="block text-xs text-ink-3">{x.note}</span> : null}
        </p>
      ))}
      {unenforced.length > 0 ? (
        <p className="text-xs text-ink-3" data-testid="unenforced">
          {"지키는 것이 모르는 정책이라 계산에서 뺐습니다: "}
          {unenforced.map((r, i) => (
            <span key={r.uid}>
              {i > 0 ? ", " : ""}
              <Link to={`/inspect/${encodeURIComponent(r.uid)}`} className="text-accent hover:underline">{`${r.kind} ${r.name}`}</Link>
            </span>
          ))}
        </p>
      ) : null}
    </div>
  );
}
