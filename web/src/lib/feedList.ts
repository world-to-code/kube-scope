import type { ResourceRef } from "../api/types";
import { formatWhen } from "./time";

/** 앞 줄과 때가 달라지는 줄에 붙일 제목. 줄은 최신순이다. */
export function whenHeads(times: readonly number[], ref: number): Array<string | null> {
  const names = times.map((t) => formatWhen(t, ref));
  return names.map((n, i) => (n === names[i - 1] ? null : n));
}

/** 이름이나 네임스페이스에 찾는 말이 모두 들어 있는지. 워크로드 이름으로도 그 파드의 기록이 나온다. */
export function named(text: string): (...refs: Array<ResourceRef | null | undefined>) => boolean {
  const words = text.toLowerCase().split(/\s+/).filter(Boolean);
  return (...refs) => words.every((w) => refs.some((r) => r && `${r.namespace}/${r.name}`.toLowerCase().includes(w)));
}
