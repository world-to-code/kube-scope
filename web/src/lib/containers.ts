import { detailBlocks } from "./detail";

/** 로그를 볼 수 있는 컨테이너의 이름. init 컨테이너는 뒤에 둔다. */
export function containerNames(kind: string, detail: unknown): string[] {
  if (kind !== "Pod") return [];
  const blocks = detailBlocks(kind, detail);
  return ["containers", "init-containers"].flatMap((id) => blocks.find((b) => b.id === id)?.groups.flatMap((g) => (g.title ? [g.title] : [])) ?? []);
}
