import { memo } from "react";
import type { ChangePhase, ResourceRef, Status } from "../api/types";
import { namespaceLabel } from "../lib/kinds";
import { STATUS_LABEL, isProblem } from "../lib/status";
import { KindBadge } from "./KindBadge";
import { MidName } from "./MidName";
import { ArrowRightIcon } from "./icons";
import { StatusIcon } from "./StatusIcon";
import { STATUS_TEXT } from "./statusClasses";

/** 종류 칩 + 이름 (길면 말줄임, 전체 이름은 툴팁). */
export const ResourceName = memo(function ResourceName({
  resource,
  showNamespace = false,
  className = "",
}: {
  resource: ResourceRef;
  showNamespace?: boolean;
  className?: string;
}) {
  const full = resource.namespace ? `${resource.kind} ${resource.namespace}/${resource.name}` : `${resource.kind} ${resource.name}`;
  return (
    <span className={`flex min-w-0 items-center gap-2 ${className}`} title={full}>
      <KindBadge kind={resource.kind} />
      <MidName name={resource.name} className="text-sm font-medium text-ink" />
      {showNamespace ? <span className="max-w-[35%] shrink-0 truncate text-xs text-ink-3">{namespaceLabel(resource.namespace)}</span> : null}
    </span>
  );
});

/** 이전 상태 → 지금 상태. */
export function StatusTransition({ prev, status, reason }: { prev: Status | null; status: Status; reason?: string }) {
  return (
    <span className="flex min-w-0 items-center gap-1.5 text-sm">
      {prev !== null && prev !== status ? (
        <>
          <span className="inline-flex shrink-0 items-center gap-1 text-ink-3">
            <StatusIcon status={prev} size={14} decorative className="opacity-70" />
            {STATUS_LABEL[prev]}
          </span>
          <ArrowRightIcon width={14} height={14} className="shrink-0 text-ink-3" />
        </>
      ) : null}
      <span className={`inline-flex shrink-0 items-center gap-1 font-semibold ${STATUS_TEXT[status]}`}>
        <StatusIcon status={status} size={15} decorative />
        {STATUS_LABEL[status]}
      </span>
      {reason ? (
        <span className="truncate text-xs text-ink-2" title={reason}>
          {reason}
        </span>
      ) : null}
    </span>
  );
}

const PHASE = {
  rollout: { label: "배포 과정", title: "배포로 새 파드가 뜨고 예전 파드가 빠지는 동안의 상태입니다. 장애로 세지 않습니다." },
  brief: { label: "잠깐", title: "몇 분 안에 스스로 회복했습니다. 장애로 세지 않습니다." },
} as const;

/** 장애가 아닌 전환. 나쁜 상태의 이름과 색을 쓰지 않고, 준비 전인지 준비됐는지만 말한다. */
export function PassingTransition({ phase, status, reason }: { phase: ChangePhase; status: Status; reason?: string }) {
  const { label, title } = PHASE[phase];
  return (
    <span className="flex min-w-0 items-center gap-2 text-sm text-ink-2">
      <span className="shrink-0 rounded border border-line px-1.5 text-xs font-semibold" title={title}>
        {label}
      </span>
      <span className="shrink-0">{isProblem(status) ? "준비 전" : status === "healthy" ? "준비됨" : STATUS_LABEL[status]}</span>
      {reason ? (
        <span className="truncate text-xs text-ink-3" title={reason}>
          {reason}
        </span>
      ) : null}
    </span>
  );
}
