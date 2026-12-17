import { describe, expect, it } from "vitest";
import { botBlocks, cardHead, repeatOf, slackPieces } from "./slackText";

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

describe("botBlocks", () => {
  const card =
    "cart 파드가 반복해서 다시 시작됨\n영향: 일부 실패\n할 일: 조사 결과 확인\n\n재시작: 10분에 4회\n시작: 12-18 01:52\n\n`DemoPodRestarting` · shop · 30~60초 뒤 이 스레드에 조사 결과가 달립니다";

  it("머리 줄, 근거 칸, 꼬리를 나눈다", () => {
    const b = botBlocks(card);
    expect(b).toContainEqual({ t: "label", label: "영향", v: "일부 실패" });
    expect(b).toContainEqual({ t: "fields", rows: [["재시작", "10분에 4회"], ["시작", "12-18 01:52"]] });
    expect(b[b.length - 1]).toEqual({ t: "foot", v: "`DemoPodRestarting` · shop · 30~60초 뒤 이 스레드에 조사 결과가 달립니다" });
  });

  it("조사 결과가 달렸으면 기다리라는 말을 뺀다", () => {
    const b = botBlocks(card, { answered: true });
    expect(b[b.length - 1]).toEqual({ t: "foot", v: "`DemoPodRestarting` · shop" });
  });

  it("짧은 제목 아래 목록은 절, 첫 줄 갈래는 따로", () => {
    expect(botBlocks("경과\n• `01:40` 배포\n• `01:52` 종료")).toEqual([
      { t: "section", title: "경과", lines: ["• `01:40` 배포", "• `01:52` 종료"] },
    ]);
    expect(botBlocks("수정안 · PR 을 올릴 수 있음\n한도 올리기")[0]).toEqual({ t: "lead", kind: "수정안", v: "PR 을 올릴 수 있음" });
    expect(botBlocks("원인 (확신 높음) 한도가 작음")).toEqual([{ t: "label", label: "원인 (확신 높음)", v: "한도가 작음" }]);
  });

  it("한 줄짜리 보통 글과 문장 속 쌍점은 그대로", () => {
    expect(botBlocks("지난 7일 최대는 251Mi 입니다.")).toEqual([{ t: "text", v: "지난 7일 최대는 251Mi 입니다." }]);
    expect(botBlocks("원인을 모릅니다")).toEqual([{ t: "text", v: "원인을 모릅니다" }]);
  });
});
