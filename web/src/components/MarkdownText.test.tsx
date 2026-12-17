import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { MarkdownText } from "./MarkdownText";

afterEach(cleanup);

describe("Markdown 글", () => {
  it("GitHub 식 꾸밈을 그린다: 굵게, 코드, 링크, 체크 목록, 표", () => {
    render(
      <MarkdownText
        text={"**한도**를 `2Gi` 로 [문서](https://example.com)\n\n- [x] 확인\n- [ ] 남음\n\n| 칸 | 값 |\n|---|---|\n| memory | 2Gi |"}
      />,
    );
    expect(screen.getByText("한도").tagName).toBe("STRONG");
    expect(screen.getByText("2Gi", { selector: "code" })).toBeInTheDocument();
    const link = screen.getByRole("link", { name: "문서" });
    expect(link).toHaveAttribute("href", "https://example.com");
    expect(link).toHaveAttribute("target", "_blank");
    expect(link).toHaveAttribute("rel", "noreferrer");
    const boxes = screen.getAllByRole("checkbox");
    expect(boxes.map((b) => (b as HTMLInputElement).checked)).toEqual([true, false]);
    expect(screen.getByRole("table")).toBeInTheDocument();
  });

  it("HTML 과 위험한 링크는 그리지 않는다", () => {
    const { container } = render(
      <MarkdownText text={'<script>alert(1)</script><b onclick="x">굵게</b>\n\n[눌러](javascript:alert(1)) ![그림](https://e.com/a.png)'} />,
    );
    expect(container.querySelector("script")).toBeNull();
    expect(container.querySelector("b")).toBeNull();
    expect(screen.getByText("눌러").getAttribute("href") ?? "").not.toContain("javascript");
    expect(container.querySelector("img")).toBeNull();
    expect(screen.getByRole("link", { name: "그림: 그림" })).toHaveAttribute("href", "https://e.com/a.png");
  });

  it("suggestion 블록은 제안한 바꿈으로 보인다", () => {
    render(<MarkdownText text={"이렇게:\n```suggestion\n  memory: 2Gi\n```"} />);
    expect(screen.getByText("제안한 바꿈")).toBeInTheDocument();
    expect(screen.getByText("memory: 2Gi", { exact: false })).toBeInTheDocument();
  });
});
