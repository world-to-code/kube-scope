/**
 * 자세히 보기에 들어온 곳(?from=). 위치 줄의 앞 칸과 돌아갈 주소를 정한다.
 * 모르는 값이거나 없으면 리소스 메뉴의 종류 묶음으로 본다.
 */
export const INSPECT_FROM = {
  changes: { trail: ["변경·이벤트", "변경"], pathname: "/explore", tab: "changes" },
  events: { trail: ["변경·이벤트", "이벤트"], pathname: "/explore", tab: "events" },
  graph: { trail: ["관계 그래프"], pathname: "/explore", tab: "graph" },
} as const;

export type InspectFrom = keyof typeof INSPECT_FROM;

export function readInspectFrom(raw: string | null): InspectFrom | null {
  return raw !== null && Object.hasOwn(INSPECT_FROM, raw) ? (raw as InspectFrom) : null;
}

/** 탐색 화면(/explore)의 탭 이름에서 from 값으로. 그 밖의 탭(목록 등)은 null. */
export function inspectFromTab(tab: string): InspectFrom | null {
  return readInspectFrom(tab);
}

/** 검색 문자열(? 포함 또는 빈 문자열)에 from 을 붙인다. */
export function withFrom(search: string, from: InspectFrom | null): string {
  if (!from) return search;
  const sp = new URLSearchParams(search);
  sp.set("from", from);
  return `?${sp.toString()}`;
}
