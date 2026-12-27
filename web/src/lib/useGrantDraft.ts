import { useQuery } from "@tanstack/react-query";
import { catalogKindsQuery } from "../api/queries";
import type { AccessGrant, AccessPermission, AccessUnit, CatalogKind } from "../api/types";
import { unitRows } from "./access";
import { areaOf, AREAS, draftEntries, hasTarget, type DraftContext, type DraftResult, type GrantDraft } from "./grantDraft";

/** 고른 것을 풀 때 쓰는 이름들과, 그 결과. 편집 창이 함께 쓴다. */
export function useGrantDraft(draft: GrantDraft, catalog: readonly AccessPermission[], units: readonly AccessUnit[], existing: readonly AccessGrant[]): { ctx: DraftContext; result: DraftResult; kinds: CatalogKind[] } {
  const query = useQuery(catalogKindsQuery());
  const kinds = listed(query.data?.items ?? []);
  const label = new Map(kinds.map((k) => [`${k.group}/${k.resource}`, k.kind]));
  const ctx: DraftContext = { catalog, units, top: units.find((u) => u.top)?.id ?? "", kindLabel: (v) => label.get(v) ?? v.slice(v.indexOf("/") + 1) };
  return { ctx, result: draftEntries(draft, ctx, existing), kinds };
}
const listed = (items: readonly CatalogKind[]) => items.filter((k) => k.access !== "excluded").sort((a, b) => a.kind.localeCompare(b.kind));

/** 첫 화면에서 고를 관리 영역: 권한을 줄 수 있는 맨 위 영역. */
export function firstUnit(units: readonly AccessUnit[]): string {
  const mine = units.filter((u) => u.can.includes("grant.create"));
  return unitRows(mine.length > 0 ? mine : units)[0]?.unit.id ?? "";
}

/** 아직 줄 수 없는 까닭. 줄 것이 있으면 null. */
export function draftProblem(draft: GrantDraft, result: DraftResult, ctx: DraftContext): string | null {
  if (result.entries.length > 0) return null;
  if (draft.actions.length === 0) return "줄 권한을 고르세요.";
  if (result.held > 0) return "고른 것은 모두 이미 받은 권한입니다.";
  const areas = new Set(draft.actions.map((id) => ctx.catalog.find((p) => p.id === id)).map((p) => (p ? areaOf(p) : null)));
  const lacking = AREAS.find((a) => areas.has(a.id) && !hasTarget(a.id, draft, ctx));
  if (lacking) return lacking.id === "resource" && draft.resource.how === "space" && draft.resource.namespaces.length > 0 ? "리소스 종류를 고르세요." : `${lacking.label}에서 대상을 고르세요.`;
  return "고른 권한을 고른 대상에 쓸 수 없습니다.";
}
