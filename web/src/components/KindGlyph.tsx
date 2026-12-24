import { memo } from "react";
import type { Kind } from "../api/types";
import { lensOf } from "../lib/lens";
import { Glyph } from "./icons";
import { KIND_ICON, type IconDef } from "./iconData";
import { LENS_ICON } from "./lensIcons";

/** 종류의 그림. 생태계 종류(렌즈)는 자기 그림이 없으면 표의 윤곽 종류 그림을, 모르는 종류는 끼워 넣는 조각을 쓴다. */
export function kindIcon(kind: Kind): IconDef {
  const own = KIND_ICON[kind] ?? LENS_ICON[kind];
  if (own) return own;
  const lens = lensOf(kind);
  const borrowed = lens ? KIND_ICON[lens.shape] : undefined;
  return borrowed ?? (KIND_ICON.CustomResource as IconDef);
}

/** 종류 그림을 작게. 옆에 종류 이름이 늘 있으므로 읽어 주지 않는다. 색은 상태를 위해 아껴 글자 색을 따른다. */
export const KindGlyph = memo(function KindGlyph({ kind, size = 16, className = "" }: { kind: Kind; size?: number; className?: string }) {
  return <Glyph def={kindIcon(kind)} width={size} height={size} className={`shrink-0 ${className}`} />;
});
