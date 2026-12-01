import { fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { expect, it, vi } from "vitest";
import { NodeMenu } from "./NodeMenu";

const setup = (focused = false) => {
  const calls = { onDetail: vi.fn(), onFocus: vi.fn(), onClose: vi.fn() };
  render(
    <MemoryRouter>
      <NodeMenu node={{ uid: "u1", kind: "Deployment", namespace: "demo", name: "web" }} x={10} y={10} focused={focused} {...calls} />
    </MemoryRouter>,
  );
  return calls;
};
const names = () => screen.getAllByRole("menuitem").map((e) => e.textContent);

it("종류에 맞는 동작을 보여 주고 키보드로 옮겨 다닌다", () => {
  const calls = setup();
  expect(names()).toEqual(["상세 정보", "연결된 것만 보기", "재연 보기", "Deployment 표에서 보기", "이름 복사"]);
  const menu = screen.getByRole("menu");
  expect(document.activeElement?.textContent).toBe("상세 정보");
  fireEvent.keyDown(menu, { key: "ArrowUp" });
  expect(document.activeElement?.textContent).toBe("이름 복사");
  fireEvent.keyDown(menu, { key: "ArrowDown" });
  expect(document.activeElement?.textContent).toBe("상세 정보");
  fireEvent.keyDown(menu, { key: "Escape" });
  expect(calls.onClose).toHaveBeenCalledOnce();
});

it("고른 동작을 하고 닫는다. 이미 집중해서 보는 리소스에는 그 동작이 없다", () => {
  const calls = setup(true);
  expect(names()).not.toContain("연결된 것만 보기");
  fireEvent.click(screen.getByText("상세 정보"));
  expect(calls.onDetail).toHaveBeenCalledWith("u1");
  expect(calls.onClose).toHaveBeenCalledOnce();
});
