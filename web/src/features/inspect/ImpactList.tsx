import type { ChangeImpact } from "../../api/types";

const STRATEGY: Record<string, string> = {
  RollingUpdate: "하나씩 바꿉니다 (RollingUpdate)",
  Recreate: "모두 내린 뒤 새로 띄웁니다 (Recreate): 그동안 서비스가 멈춥니다",
  OnDelete: "지우기 전에는 바뀌지 않습니다 (OnDelete)",
};
const UNKNOWN: Record<string, string> = { services: "Service", pods: "Pod" };
const WARN = "font-semibold text-st-degraded";

function names(list: readonly string[]) {
  return list.join(", ");
}

/** 미리보기에서 받은 영향을 문장으로. 만들기와 고치기에서 함께 쓴다. */
export function ImpactList({ impact, creating }: { impact: ChangeImpact; creating: boolean }) {
  const items: { text: string; warn?: boolean }[] = [];
  if (impact.pods !== undefined) {
    items.push({ text: creating ? `Pod ${impact.pods}개를 새로 띄웁니다.` : `지금 떠 있는 Pod ${impact.pods}개가 새 Pod로 바뀝니다.`, warn: !creating && impact.pods > 0 });
  }
  if (impact.strategy && !creating) {
    items.push({ text: `바꾸는 방식: ${STRATEGY[impact.strategy] ?? impact.strategy}`, warn: impact.strategy === "Recreate" });
  }
  if (impact.services?.length) items.push({ text: `Service ${names(impact.services)} 이(가) 이 Pod로 통신을 보냅니다.` });
  if (impact.lost?.length) items.push({ text: `Service ${names(impact.lost)} 이(가) 더는 이 Pod로 통신을 보내지 않습니다.`, warn: true });
  if (impact.selected?.length) items.push({ text: `지금 Pod ${names(impact.selected)}${impact.more ? ` 외 ${impact.more}개` : ""}로 통신을 보냅니다.` });
  if (impact.noPods) items.push({ text: "고를 Pod가 지금 하나도 없습니다. 라벨(selector)을 확인하세요.", warn: true });
  if (impact.hidden) items.push({ text: `볼 권한이 없는 것 ${impact.hidden}개에도 닿습니다.` });
  for (const u of impact.unknown ?? []) items.push({ text: `${UNKNOWN[u] ?? u} 목록을 읽을 권한이 없어 영향을 확인하지 못했습니다.` });
  if (items.length === 0) items.push({ text: "연결된 Service나 Pod에는 영향이 없습니다." });
  return (
    <section aria-label="영향" className="rounded-md border border-line bg-surface p-3">
      <h4 className="mb-1 text-sm font-bold text-ink">어디에 어떤 영향이 가나요</h4>
      <ul className="flex list-disc flex-col gap-1 pl-5 text-ink-2">
        {items.map((i) => (
          <li key={i.text} className={i.warn ? WARN : undefined}>
            {i.text}
          </li>
        ))}
      </ul>
    </section>
  );
}
