import type { ResourceDetailResponse } from "../api/types";
import { detailBlocks, type DetailRow } from "./detail";
import { summaryFacts } from "./resourceTable";
import { STATUS_LABEL } from "./status";
import { formatFull, parseTime } from "./time";

export interface DescribeSection {
  id: string;
  title: string;
  note?: string;
  /** 처음에 펼쳐 둘지. 없으면 펼친다 */
  open?: boolean;
  groups: ReadonlyArray<{ title?: string; rows: readonly DetailRow[] }>;
}

const when = (iso: string | undefined): string => {
  const ms = parseTime(iso);
  return ms === null ? "—" : formatFull(ms);
};

/** kubectl describe 처럼 한 번에 읽는 설명. 수집한 것으로만 만들므로 env 같은 것은 없다. */
export function describeResource(data: ResourceDetailResponse, refTime: number): DescribeSection[] {
  const r = data.resource;
  const basic: DetailRow[] = [
    { key: "이름", value: r.name },
    { key: "네임스페이스", value: r.namespace || "(클러스터 범위)" },
    { key: "종류", value: r.kind },
    { key: "상태", value: `${STATUS_LABEL[r.status]}${r.reason ? ` (${r.reason})` : ""}${r.deleted ? ", 삭제됨" : ""}` },
    { key: "만들어진 때", value: when(r.summary?.createdAt) },
    ...summaryFacts(r, { refTime }).map((f): DetailRow => ({ key: f.label, value: f.value, ...(f.tone === "warn" ? { tone: "warn" } : {}) })),
    ...data.owners.slice(0, 1).map((o): DetailRow => ({ key: "소유자", value: `${o.kind}/${o.name}`, ref: o })),
  ];
  const blocks = detailBlocks(r.kind, r.detail).map((b): DescribeSection => {
    const endpoints = (b.endpoints ?? []).map((e): DetailRow => ({
      key: e.address,
      value: [e.state === "ready" ? "준비됨" : e.state === "notReady" ? "준비 안 됨" : "종료 중", e.target, e.node].filter(Boolean).join(", "),
      ...(e.state === "ready" ? {} : { tone: "warn" }),
    }));
    const groups = [...(endpoints.length > 0 ? [{ rows: endpoints }] : []), ...b.groups];
    return {
      id: b.id,
      title: b.title,
      ...(b.note ? { note: b.note } : {}),
      open: b.open,
      groups: b.count === 0 ? [{ rows: [{ key: "", value: b.empty ?? "없음" }] }] : groups,
    };
  });
  const events = data.events.map((e): DetailRow => ({ key: `${when(e.ts)}  ${e.reason}`, value: e.message }));
  return [
    { id: "basic", title: "기본 정보", groups: [{ rows: basic }] },
    ...blocks,
    { id: "events", title: "이벤트", groups: [{ rows: events.length > 0 ? events : [{ key: "", value: "없음" }] }] },
  ];
}

/** 복사할 글. 여러 줄인 값은 들여 쓴다. */
export function describeText(sections: readonly DescribeSection[]): string {
  const out: string[] = [];
  for (const s of sections) {
    out.push(`${s.title}:`);
    if (s.note) out.push(`  # ${s.note}`);
    for (const g of s.groups) {
      const pad = g.title ? "    " : "  ";
      if (g.title) out.push(`  ${g.title}:`);
      for (const row of g.rows) {
        const value = row.value || "(빈 값)";
        const inner = value.includes("\n") ? `\n${value.split("\n").map((l) => `${pad}  ${l}`).join("\n")}` : ` ${value}`;
        out.push(row.key ? `${pad}${row.key}:${inner}` : `${pad}${value}`);
      }
    }
    out.push("");
  }
  return out.join("\n").trimEnd() + "\n";
}
