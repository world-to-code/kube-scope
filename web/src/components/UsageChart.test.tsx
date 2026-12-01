import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it } from "vitest";
import { UsageChart } from "./UsageChart";

const to = Date.UTC(2026, 11, 1, 10);
const points = [0.01, 0.02, 0.04].map((v, i) => ({ t: to - (2 - i) * 30_000, v }));

it("현재 값과 요청 대비 비율을 보이고, 화살표로 시점을 옮긴다", () => {
  const { container } = render(<UsageChart metric="cpu" points={points} from={to - 900_000} to={to} step={30} request={0.1} live />);
  expect(container.querySelector("figcaption")?.textContent).toContain("40m최고 40m · 요청 100m (요청의 40%)");
  const plot = screen.getByRole("slider", { name: /CPU 사용량/ });
  expect(plot.getAttribute("aria-valuetext")).toContain("40m");
  fireEvent.keyDown(plot, { key: "ArrowLeft" });
  expect(plot.getAttribute("aria-valuetext")).toContain("20m");
  fireEvent.keyDown(plot, { key: "Home" });
  fireEvent.keyDown(plot, { key: "ArrowLeft" });
  expect(plot.getAttribute("aria-valuetext")).toContain("10m");
});

it("최근 값이 없으면 0 이 아니라 빈칸이다", () => {
  const { container } = render(<UsageChart metric="cpu" points={points} from={to - 900_000} to={to + 600_000} step={30} request={0.1} live />);
  expect(container.querySelector("figcaption")?.textContent).toContain("CPU—최고 40m · 요청 100m");
  expect(container.textContent).not.toContain("%");
});
