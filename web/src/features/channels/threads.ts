import type { ChannelMessage } from "../../api/types";

export interface Thread {
  id: string;
  items: ChannelMessage[]; // 오래된 것부터
  last: number; // 마지막 글의 ID (최근 스레드가 위)
}

/** 질문과 답을 스레드로 묶는다. 질문이 없는 답(질문이 보관 기간으로 지워짐)도 스레드로 둔다. */
export function threads(items: ChannelMessage[]): Thread[] {
  const by = new Map<string, ChannelMessage[]>();
  for (const m of items) {
    if (m.kind !== "question" && m.kind !== "answer") continue;
    const key = m.thread || String(m.id);
    by.set(key, [...(by.get(key) ?? []), m]);
  }
  return [...by.entries()]
    .map(([id, xs]) => {
      const sorted = [...xs].sort((a, b) => a.id - b.id);
      return { id, items: sorted, last: sorted[sorted.length - 1]?.id ?? 0 };
    })
    .sort((a, b) => b.last - a.last);
}
