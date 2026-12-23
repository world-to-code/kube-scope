import { useMemo } from "react";
import type { ResourceDetailResponse, ResourceRef } from "../../api/types";
import { CopyTextButton } from "../../components/CopyTextButton";
import { describeResource, describeText } from "../../lib/describe";
import { useRefTime } from "../../lib/useRefTime";
import { HpaLine } from "./HpaLine";

/** kubectl describe 처럼 다 펼쳐서 이어 읽는다. */
export function DescribeView({ data, onSelect }: { data: ResourceDetailResponse; onSelect: (r: ResourceRef) => void }) {
  const refTime = useRefTime();
  const sections = useMemo(() => describeResource(data, refTime), [data, refTime]);
  return (
    <div className="min-h-0 flex-1 overflow-y-auto px-4 py-4 sm:px-6">
      <HpaLine data={data} onSelect={onSelect} />
      <div className="mb-3">
        <CopyTextButton text={describeText(sections)} label="글로 복사" />
      </div>
      <div className="max-w-[1000px] text-sm leading-relaxed">
        {sections.map((s) => (
          <section key={s.id} aria-label={s.title} className="border-t border-line py-3 first:border-t-0">
            <h2 className="mb-1 text-base font-bold text-ink">{s.title}</h2>
            {s.note ? <p className="mb-1 text-sm text-ink-3">{s.note}</p> : null}
            {s.groups.map((g, gi) => (
              <div key={g.title ?? gi} className="mb-2 last:mb-0">
                {g.title ? <h3 className="mb-0.5 font-bold text-ink-2">{g.title}</h3> : null}
                <dl className={g.title ? "pl-4" : ""}>
                  {g.rows.map((r, i) => (
                    <div key={`${r.key}-${i}`} className="grid gap-x-4 py-0.5 md:grid-cols-[220px_minmax(0,1fr)]">
                      <dt className="break-all text-ink-3">{r.key}</dt>
                      <dd className={`min-w-0 break-words whitespace-pre-wrap ${r.tone === "warn" ? "font-bold text-st-degraded" : "text-ink"}`}>
                        {r.ref ? (
                          <button type="button" onClick={() => r.ref && onSelect(r.ref)} className="text-left break-all text-accent hover:underline">
                            {r.value || r.ref.name}
                          </button>
                        ) : (
                          r.value || <span className="text-ink-3">(빈 값)</span>
                        )}
                      </dd>
                    </div>
                  ))}
                </dl>
              </div>
            ))}
          </section>
        ))}
      </div>
    </div>
  );
}
