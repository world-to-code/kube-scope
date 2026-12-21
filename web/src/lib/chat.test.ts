import { describe, expect, it } from "vitest";
import type { ChannelMessage } from "../api/types";
import { groupIncidents } from "./chat";
import { replyHead, textLine } from "./slackText";

const at = (min: number) => new Date(Date.UTC(2026, 11, 3, 0, min)).toISOString();
const msg = (id: number, min: number, m: Partial<ChannelMessage>): ChannelMessage => ({ id, source: "chatops", kind: "bot", title: "", labels: null, links: [], createdAt: at(min), updatedAt: at(min), ...m });
const labels = { alertname: "PodRestarting", namespace: "shop", pod: "cart-1" };
const again = "같은 상황이 이어지고 있어 다시 조사하지 않았습니다 (`PodRestarting`, 사건 #812, 첫 조사 01:53)\n그때의 결론: 메모리 한도";

describe("한 사건으로 묶기", () => {
  it("알림, 답글, 같은 상황 글을 카드에 모으고 나머지는 채널에 남긴다", () => {
    const { rest, incidents } = groupIncidents([
      msg(1, 0, { kind: "alert", labels, startsAt: at(0) }),
      msg(2, 1, { fingerprint: "c", labels }),
      msg(3, 2, { fingerprint: "r", parent: "c", body: "조사" }),
      msg(4, 5, { kind: "question", title: "왜?" }),
      msg(5, 30, { labels, body: again }),
    ]);
    expect(rest.map((m) => m.id)).toEqual([2, 4]);
    const i = incidents.get(2);
    expect([i?.alerts[0]?.id, i?.replies[0]?.id, i?.repeats[0]?.id]).toEqual([1, 3, 5]);
  });

  it("다른 파드나 다른 때의 알림, 카드가 없는 답글은 묶지 않는다", () => {
    const { rest } = groupIncidents([
      msg(1, 0, { kind: "alert", labels: { ...labels, pod: "cart-2" }, startsAt: at(0) }),
      msg(2, 1, { fingerprint: "c", labels }),
      msg(3, 2, { parent: "없음", body: "답글" }),
      msg(4, 300, { kind: "alert", labels, startsAt: at(300) }),
      msg(5, 301, { labels: { ...labels, namespace: "ml" }, body: again }),
    ]);
    expect(rest.map((m) => m.id)).toEqual([1, 2, 3, 4, 5]);
  });
});

describe("글 나누기", () => {
  it("답글의 머리: 본문 첫 줄이나 제목, 없으면 비운다", () => {
    expect(replyHead("-", "수정안 · 병합됨\n기록")).toEqual({ label: "수정안", headline: "병합됨", rest: "기록" });
    expect(replyHead("조사 결과 · 한도가 작음", "원인: 한도").headline).toBe("한도가 작음");
    expect(replyHead("-", "영향\n• 5xx")).toEqual({ label: "", headline: "", rest: "영향\n• 5xx" });
  });

  it("줄: 목록 표시, 번호, 시각", () => {
    expect(textLine("• `01:40:02` 배포")).toEqual({ mark: "•", depth: 0, time: "01:40:02", v: "배포" });
    expect(textLine("      ◦ 근거").depth).toBe(1);
    expect(textLine("1. 첫째").mark).toBe("1.");
    expect(textLine("보통 글").mark).toBe("");
  });
});
