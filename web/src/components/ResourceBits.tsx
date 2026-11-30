import { memo } from "react";
import type { ResourceRef, Status } from "../api/types";
import { namespaceLabel } from "../lib/kinds";
import { STATUS_LABEL } from "../lib/status";
import { KindBadge } from "./KindBadge";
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
    <span className={`flex min-w-0 items-center gap-1.5 ${className}`} title={full}>
      <KindBadge kind={resource.kind} />
      <span className="truncate font-mono text-xs text-ink">{resource.name}</span>
      {showNamespace ? <span className="max-w-[35%] shrink-0 truncate text-2xs text-ink-3">{namespaceLabel(resource.namespace)}</span> : null}
    </span>
  );
});

/** 이전 상태 → 지금 상태. */
export function StatusTransition({ prev, status, reason }: { prev: Status | null; status: Status; reason?: string }) {
  return (
    <span className="flex min-w-0 items-center gap-1.5 text-xs">
      {prev !== null && prev !== status ? (
        <>
          <span className="inline-flex shrink-0 items-center gap-1 text-ink-3">
            <StatusIcon status={prev} size={12} decorative className="opacity-70" />
            {STATUS_LABEL[prev]}
          </span>
          <ArrowRightIcon width={12} height={12} className="shrink-0 text-ink-3" />
        </>
      ) : null}
      <span className={`inline-flex shrink-0 items-center gap-1 font-medium ${STATUS_TEXT[status]}`}>
        <StatusIcon status={status} size={13} decorative />
        {STATUS_LABEL[status]}
      </span>
      {reason ? (
        <span className="truncate font-mono text-2xs text-ink-2" title={reason}>
          {reason}
        </span>
      ) : null}
    </span>
  );
}
