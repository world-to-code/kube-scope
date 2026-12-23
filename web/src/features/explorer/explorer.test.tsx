import { afterEach, describe, expect, it, vi } from "vitest";
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { Kind, Resource, Status } from "../../api/types";
import { renderApp, stubFetch } from "../../test/utils";
import { ResourceList } from "./ResourceList";

afterEach(() => vi.unstubAllGlobals());

function res(name: string, kind: Kind, status: Status = "healthy", reason = ""): Resource {
  return { uid: `uid-${name}`, kind, namespace: "shop", name, status, reason, observedAt: "2026-11-30T10:00:00Z", firstSeenAt: "2026-11-30T09:00:00Z", owner: null };
}

const ITEMS = [
  res("cart-api", "Deployment"),
  res("cart-api-7d9-abcde", "Pod", "error", "CrashLoopBackOff"),
  res("cart-api-7d9-fghij", "Pod"),
  res("catalog-5c4-zzzzz", "Pod", "pending", "Unschedulable"),
  res("cart-config", "ConfigMap", "unknown"),
];

function stubResources() {
  return stubFetch({
    "/api/v1/resources": () => ({ at: "2026-11-30T10:00:00Z", items: ITEMS, nextCursor: null, total: ITEMS.length }),
  });
}

// <select> 의 <option> 과 섞이지 않게 목록 안에서만 찾는다.
const list = () => within(screen.getByRole("listbox", { name: "리소스 목록" }));
const optionNames = () => list().getAllByRole("option").map((o) => o.querySelector("[data-name]")?.textContent);

describe("ResourceList", () => {
  it("종류별로 묶고 나쁜 상태를 위에 보여 준다", async () => {
    const { calls } = stubResources();
    renderApp(<ResourceList />, "/explore?namespace=shop");
    await screen.findByRole("option", { name: /cart-api-7d9-abcde/ });
    expect(optionNames()).toEqual(["cart-api-7d9-abcde", "catalog-5c4-zzzzz", "cart-api-7d9-fghij", "cart-api", "cart-config"]);
    expect(calls[0]).toBe("/api/v1/resources?limit=2000&namespace=shop");
    expect(screen.getByText("전체 5개")).toBeInTheDocument();
  });

  it("이름 검색은 입력이 멈춘 뒤 URL 과 목록에 반영된다", async () => {
    stubResources();
    const user = userEvent.setup();
    renderApp(<ResourceList />, "/explore");
    await screen.findByRole("option", { name: /catalog/ });
    await user.type(screen.getByRole("searchbox", { name: "리소스 찾기" }), "catalog");
    await waitFor(() => expect(screen.getByTestId("location")).toHaveTextContent("/explore?q=catalog"));
    expect(optionNames()).toEqual(["catalog-5c4-zzzzz"]);
    expect(screen.getByText(/1개 표시/)).toBeInTheDocument();
  });

  it("라벨·이미지는 서버가 거르고, 이름은 화면이 거르며, 틀린 낱말은 알린다", async () => {
    const { calls } = stubFetch({
      "/api/v1/resources": (u) => {
        const pods = u.searchParams.get("label") === "app=cart" ? ITEMS.filter((r) => r.name.startsWith("cart-api-")) : ITEMS;
        return { at: "2026-11-30T10:00:00Z", items: pods, nextCursor: null, total: pods.length };
      },
    });
    renderApp(<ResourceList />, `/explore?q=${encodeURIComponent("app=cart image:nginx fghij a:!x,y")}`);
    await screen.findByRole("option", { name: /cart-api-7d9-fghij/ });
    expect(optionNames()).toEqual(["cart-api-7d9-fghij"]);
    expect(calls).toContain("/api/v1/resources?image=nginx&label=app%3Dcart&limit=2000");
    expect(screen.getByText("이름 fghij · 라벨 app=cart · 이미지 nginx")).toBeInTheDocument();
    expect(screen.getByRole("alert")).toHaveTextContent("낱말 하나에 하나만");
  });

  it("상태 칩으로 거르고, 결과가 없으면 필터를 지우는 길을 준다", async () => {
    stubResources();
    const user = userEvent.setup();
    renderApp(<ResourceList />, "/explore?q=config");
    await screen.findByRole("option", { name: /cart-config/ });
    await user.click(screen.getByRole("button", { name: /^오류 0개/ }));
    expect(screen.getByTestId("location")).toHaveTextContent("status=error");
    expect(list().queryByRole("option")).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "필터 모두 지우기" }));
    expect(screen.getByTestId("location")).toHaveTextContent(/^\/explore$/);
    expect(list().getAllByRole("option")).toHaveLength(5);
  });

  it("종류 선택으로 거른다", async () => {
    stubResources();
    const user = userEvent.setup();
    renderApp(<ResourceList />, "/explore");
    await screen.findByRole("option", { name: /cart-config/ });
    await user.selectOptions(screen.getByRole("combobox", { name: "종류로 거르기" }), "Pod");
    expect(screen.getByTestId("location")).toHaveTextContent("kind=Pod");
    expect(list().getAllByRole("option")).toHaveLength(3);
  });

  it("행을 누르면 uid 가 URL 에 들어가고, 화살표 키로 옮겨 간다", async () => {
    stubResources();
    const user = userEvent.setup();
    renderApp(<ResourceList />, "/explore");
    await user.click(await screen.findByRole("option", { name: /cart-api-7d9-abcde/ }));
    expect(screen.getByTestId("location")).toHaveTextContent("uid=uid-cart-api-7d9-abcde");
    expect(screen.getByRole("option", { name: /cart-api-7d9-abcde/ })).toHaveAttribute("aria-selected", "true");
    fireEvent.keyDown(screen.getByRole("listbox", { name: "리소스 목록" }), { key: "ArrowDown" });
    expect(screen.getByTestId("location")).toHaveTextContent("uid=uid-catalog-5c4-zzzzz");
  });

  it("API 오류 메시지와 다시 시도 버튼을 보여 준다", async () => {
    let fail = true;
    stubFetch({
      "/api/v1/resources": () => {
        if (fail) throw new Error("boom");
        return { at: "x", items: ITEMS, nextCursor: null, total: ITEMS.length };
      },
    });
    const user = userEvent.setup();
    renderApp(<ResourceList />, "/explore");
    expect(await screen.findByRole("alert")).toHaveTextContent("백엔드에 연결하지 못했습니다");
    fail = false;
    await user.click(screen.getByRole("button", { name: "다시 시도" }));
    expect(await screen.findByRole("option", { name: /cart-config/ })).toBeInTheDocument();
  });
});
