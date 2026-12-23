import { useMemo, type ReactNode } from "react";
import type { ResourceDetailResponse, ResourceRef } from "../../api/types";
import { CopyTextButton } from "../../components/CopyTextButton";
import { describeResource, describeText, type DescribeSection } from "../../lib/describe";
import type { DetailRow } from "../../lib/detail";
import { useRefTime } from "../../lib/useRefTime";
import { HpaLine } from "./HpaLine";

/** 오른쪽 칸에 두는 짧은 칸: 기본 정보와 라벨처럼 이름=값 꼴 */
const SIDE = new Set(["basic", "labels", "selector", "annotations", "finalizers"]);
/** 이름=값 알약으로 보이는 칸 */
const CHIPS = new Set(["labels", "selector"]);

function Value({ row, onSelect }: { row: DetailRow; onSelect: (r: ResourceRef) => void }) {
  if (row.ref)
    return (
      <button type="button" onClick={() => row.ref && onSelect(row.ref)} className="text-left font-semibold break-all text-link hover:underline">
        {row.value || row.ref.name}
      </button>
    );
  return <>{row.value || <span className="text-ink-3">(빈 값)</span>}</>;
}

function Card({ s, side, children }: { s: DescribeSection; side: boolean; children: ReactNode }) {
  return (
    <section aria-label={s.title} className="flex min-w-0 flex-col gap-3 rounded-xl border border-line bg-surface px-5 py-4">
      <h2 className="text-base font-bold text-ink">{s.title}</h2>
      {s.note ? <p className="-mt-1 text-sm text-ink-3">{s.note}</p> : null}
      <div className={side ? "text-sm" : "text-sm leading-relaxed"}>{children}</div>
    </section>
  );
}

function Rows({ s, side, onSelect }: { s: DescribeSection; side: boolean; onSelect: (r: ResourceRef) => void }) {
  if (CHIPS.has(s.id) && s.groups.every((g) => !g.title && g.rows.every((r) => r.key))) {
    return (
      <ul className="flex flex-wrap gap-1.5">
        {s.groups.flatMap((g) => g.rows).map((r, i) => (
          <li key={`${r.key}-${i}`} className="max-w-full rounded-md bg-raised px-2 py-0.5 font-mono text-xs break-all text-ink-2">{`${r.key}=${r.value}`}</li>
        ))}
      </ul>
    );
  }
  return (
    <>
      {s.groups.map((g, gi) => (
        <div key={g.title ?? gi} className="mb-3 last:mb-0">
          {g.title ? <h3 className="mb-1 font-bold text-ink-2">{g.title}</h3> : null}
          <dl className={`flex flex-col divide-y divide-line ${g.title ? "pl-3" : ""}`}>
            {g.rows.map((r, i) =>
              side ? (
                <div key={`${r.key}-${i}`} className="flex min-w-0 flex-col gap-0.5 py-1.5 first:pt-0 last:pb-0">
                  {r.key ? <dt className="text-xs text-ink-3">{r.key}</dt> : null}
                  <dd className={`min-w-0 break-words whitespace-pre-wrap ${r.tone === "warn" ? "font-bold text-st-degraded" : "text-ink"}`}>
                    <Value row={r} onSelect={onSelect} />
                  </dd>
                </div>
              ) : (
                <div key={`${r.key}-${i}`} className="grid gap-x-4 py-1.5 first:pt-0 last:pb-0 md:grid-cols-[200px_minmax(0,1fr)]">
                  <dt className="break-all text-ink-3">{r.key}</dt>
                  <dd className={`min-w-0 break-words whitespace-pre-wrap ${r.tone === "warn" ? "font-bold text-st-degraded" : "text-ink"}`}>
                    <Value row={r} onSelect={onSelect} />
                  </dd>
                </div>
              ),
            )}
          </dl>
        </div>
      ))}
    </>
  );
}

/** kubectl describe 처럼 다 펼쳐서 읽는다. 큰 칸은 왼쪽, 기본 정보·라벨 같은 짧은 칸은 오른쪽 카드로. */
export function DescribeView({ data, onSelect }: { data: ResourceDetailResponse; onSelect: (r: ResourceRef) => void }) {
  const refTime = useRefTime();
  const sections = useMemo(() => describeResource(data, refTime), [data, refTime]);
  const main = sections.filter((s) => !SIDE.has(s.id));
  const side = sections.filter((s) => SIDE.has(s.id));
  return (
    <div className="min-h-0 flex-1 overflow-y-auto bg-surface px-4 py-4 sm:px-6">
      <HpaLine data={data} onSelect={onSelect} />
      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_380px]">
        <div className="flex min-w-0 flex-col gap-4">
          {main.map((s) => (
            <Card key={s.id} s={s} side={false}>
              <Rows s={s} side={false} onSelect={onSelect} />
            </Card>
          ))}
        </div>
        <div className="flex min-w-0 flex-col gap-4">
          {side.map((s) => (
            <Card key={s.id} s={s} side>
              <Rows s={s} side onSelect={onSelect} />
            </Card>
          ))}
          <div>
            <CopyTextButton text={describeText(sections)} label="글로 복사" />
          </div>
        </div>
      </div>
    </div>
  );
}
