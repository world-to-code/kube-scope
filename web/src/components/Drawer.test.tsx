import { useState } from "react";
import { describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Drawer } from "./Drawer";

function Page() {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button onClick={() => setOpen(true)}>열기</button>
      {open ? (
        <Drawer label="목록" side="left" className="" onClose={() => setOpen(false)}>
          내용
        </Drawer>
      ) : null}
    </>
  );
}

describe("Drawer", () => {
  it("열면 초점이 패널로 가고, Escape 나 바깥을 눌러 닫으면 열기 전의 자리로 돌아간다", async () => {
    const user = userEvent.setup();
    render(<Page />);
    const opener = screen.getByRole("button", { name: "열기" });
    for (const close of [() => user.keyboard("{Escape}"), () => user.click(screen.getByRole("button", { name: "목록 닫기" }))]) {
      await user.click(opener);
      expect(screen.getByRole("dialog", { name: "목록" })).toHaveFocus();
      await close();
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(opener).toHaveFocus();
    }
  });

  it("뒤의 화면을 막고, 겹쳐 열리면 Escape 로 위의 것부터 하나씩 닫는다", async () => {
    function Nested() {
      const [detail, setDetail] = useState(true);
      const [menu, setMenu] = useState(false);
      return (
        <div>
          <div>
            <button onClick={() => setMenu(true)}>메뉴 열기</button>
            <p data-testid="behind">뒤</p>
            {detail ? (
              <Drawer label="상세" side="right" className="" onClose={() => setDetail(false)}>
                <button onClick={() => setMenu(true)}>상세에서 열기</button>
              </Drawer>
            ) : null}
          </div>
          {menu ? (
            <Drawer label="메뉴" side="left" className="" onClose={() => setMenu(false)}>
              메뉴
            </Drawer>
          ) : null}
        </div>
      );
    }
    const user = userEvent.setup();
    render(<Nested />);
    expect(screen.getByTestId("behind")).toHaveAttribute("inert");
    await user.click(screen.getByText("상세에서 열기"));
    expect(screen.getByText("상세에서 열기").closest("[inert]")).not.toBeNull();

    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog", { name: "메뉴" })).toBeNull();
    expect(screen.getByRole("dialog", { name: "상세" })).toBeInTheDocument();
    expect(screen.getByTestId("behind")).toHaveAttribute("inert"); // 상세는 아직 열려 있다

    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByTestId("behind")).not.toHaveAttribute("inert");
  });
});
