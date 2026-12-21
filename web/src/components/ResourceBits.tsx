import { memo } from "react";
import type { ResourceRef } from "../api/types";
import { namespaceLabel } from "../lib/kinds";
import { KindBadge } from "./KindBadge";
import { MidName } from "./MidName";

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
