import type { ResourceRef } from "../api/types";
import { formatWhen } from "./time";

/** 앞 줄과 때가 달라지는 줄에 붙일 제목. 줄은 최신순이다. */
export function whenHeads(times: readonly number[], ref: number): Array<string | null> {
  const names = times.map((t) => formatWhen(t, ref));
  return names.map((n, i) => (n === names[i - 1] ? null : n));
}

/** 줄마다 머리(묶음의 첫 줄이면 이름)와 그 묶음의 줄 수를 붙인다. */
export function withHeads<T>(rows: readonly T[], time: (r: T) => number, ref: number): Array<T & { head: string | null; headCount: number | undefined }> {
  const heads = whenHeads(rows.map(time), ref);
  const counts = new Map<number, number>();
  let at = -1;
  heads.forEach((h, i) => {
    if (h !== null) at = i;
    counts.set(at, (counts.get(at) ?? 0) + 1);
  });
  return rows.map((r, i) => ({ ...r, head: heads[i] ?? null, headCount: heads[i] ? counts.get(i) : undefined }));
}

/** 이름이나 네임스페이스에 찾는 말이 모두 들어 있는지. 워크로드 이름으로도 그 파드의 기록이 나온다. */
export function named(text: string): (...refs: Array<ResourceRef | null | undefined>) => boolean {
  const words = text.toLowerCase().split(/\s+/).filter(Boolean);
  return (...refs) => words.every((w) => refs.some((r) => r && `${r.namespace}/${r.name}`.toLowerCase().includes(w)));
}
