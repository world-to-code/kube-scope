import { Link } from "react-router";
import type { Coverage, ResourceRef, SecurityFinding } from "../../api/types";
import { KindBadge } from "../../components/KindBadge";
import { WarnIcon } from "../../components/icons";
import { namespaceParam } from "../../lib/kinds";
import { carrySearch, useUrlState } from "../../lib/params";
import { COVERAGE_HINT, COVERAGE_LABEL, findingText } from "../../lib/security";

const COVERAGE_CLASS: Record<Coverage, string> = {
  covered: "text-ink",
  none: "bg-st-degraded-soft font-bold text-st-degraded",
  exempt: "border border-line-strong text-ink-2",
  unknown: "border border-dashed border-ink-3 text-ink-2",
};

export function CoverageTag({ value }: { value: Coverage }) {
  return (
    <span title={COVERAGE_HINT[value]} className={`inline-flex h-6 items-center gap-1 rounded-full text-xs font-semibold whitespace-nowrap ${value === "covered" ? "" : "px-2"} ${COVERAGE_CLASS[value]}`}>
      {value === "none" ? <WarnIcon width={12} height={12} /> : null}
      {COVERAGE_LABEL[value]}
    </span>
  );
}

/** compact: 여러 행에 거듭 나오는 표에서는 설명을 툴팁으로 돌린다. */
export function FindingList({ findings, compact = false }: { findings: readonly SecurityFinding[]; compact?: boolean }) {
  return (
    <ul className={`flex flex-col ${compact ? "gap-0.5" : "gap-1.5"}`}>
      {findings.map((f) => {
        const [title, hint] = findingText(f.code);
        return (
          <li key={f.code} title={compact ? hint : undefined} className="text-sm text-ink-2">
            <span className={`font-bold ${f.severity === "high" ? "text-st-error" : "text-ink"}`}>{title}</span>
            {f.containers.length > 0 ? <span className="ml-1.5">({f.containers.join(", ")})</span> : null}
            {hint && !compact ? <span className="block text-xs text-ink-3">{hint}</span> : null}
          </li>
        );
      })}
    </ul>
  );
}

/** 관계 그래프로 가는 리소스 이름 */
export function TargetLink({ target, count }: { target: ResourceRef; count?: number }) {
  const [url] = useUrlState();
  return (
    <span className="flex min-w-0 items-center gap-2.5">
      <KindBadge kind={target.kind} />
      <Link
        to={{ pathname: "/explore", search: carrySearch(url, { namespace: namespaceParam(target.namespace), uid: target.uid }) }}
        title={`${target.name}: 관계 그래프에서 보기`}
        className="min-w-0 truncate text-sm font-bold text-ink hover:text-accent hover:underline"
      >
        {target.name}
      </Link>
      {count !== undefined && target.kind !== "Pod" ? <span className="tnum shrink-0 text-xs text-ink-3">Pod {count}개</span> : null}
    </span>
  );
}
