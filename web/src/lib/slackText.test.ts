import { describe, expect, it } from "vitest";
import { cardHead, repeatOf, slackPieces } from "./slackText";

describe("Slack 글", () => {
  it("코드·굵게·기울임·링크를 조각으로, 낱말 속 기호는 그대로", () => {
    expect(slackPieces("`demo/app` *되돌리기* _아래 버튼_ <https://x.io/a|문서> my_var_name 2*3*4")).toEqual([
      { t: "code", v: "demo/app" },
      { t: "text", v: " " },
      { t: "bold", v: "되돌리기" },
      { t: "text", v: " " },
      { t: "italic", v: "아래 버튼" },
      { t: "text", v: " " },
      { t: "link", href: "https://x.io/a", v: "문서" },
      { t: "text", v: " my_var_name 2*3*4" },
    ]);
    expect(slackPieces("<b>굵게</b>")).toEqual([{ t: "text", v: "<b>굵게</b>" }]);
  });

  it("제목이 본문 첫 줄을 자른 것이면 갈래만 남기고 본문 첫 줄을 머리로", () => {
    const body = "같은 상황이 이어지고 있어 다시 조사하지 않았습니다 (`DemoHighErrorRate`, 사건 #93, 첫 조사 16시간 20분 전).\n그때의 결론: demo-app 요청 실패";
    expect(cardHead("조사 결과 · 같은 상황이 이어지고 있어 다시 조사하지 않았습니다 (`DemoHighErrorRate`, 사건 #93, 첫...", body)).toEqual({
      label: "조사 결과",
      headline: "같은 상황이 이어지고 있어 다시 조사하지 않았습니다 (`DemoHighErrorRate`, 사건 #93, 첫 조사 16시간 20분 전).",
      rest: "그때의 결론: demo-app 요청 실패",
    });
    // 본문이 그림 글자로 시작해도 같은 글로 본다
    expect(cardHead("조사 결과 · 장애 · demo-app 요청의 약 11% 가 계속 실패", "🔴 장애 · demo-app 요청의 약 11% 가 계속 실패\n\n할 일: 되돌리기").headline).toBe("🔴 장애 · demo-app 요청의 약 11% 가 계속 실패");
    // 다른 글이면 제목을 머리로
    expect(cardHead("조사 결과 · 주의", "원인: OOM")).toEqual({ label: "조사 결과", headline: "주의", rest: "원인: OOM" });
  });

  it("다시 조사하지 않은 글에서 알림·사건·결론을 읽는다", () => {
    expect(repeatOf("같은 상황이 이어지고 있어 다시 조사하지 않았습니다 (`AnomalyBaselineDrift`, 사건 #92, 첫 조사 20시간 25분 전).\n그때의 결론: 0 나누기 코드 오류가 원인\n알림이 해소되면")).toEqual({
      alert: "AnomalyBaselineDrift",
      incident: "92",
      first: "20시간 25분 전",
      verdict: "0 나누기 코드 오류가 원인",
    });
    expect(repeatOf("원인: OOM")).toBeNull();
  });
});
