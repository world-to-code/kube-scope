import { afterEach, describe, expect, it, vi } from "vitest";
import { screen } from "@testing-library/react";
import { Route, Routes } from "react-router";
import { renderApp, stubFetch } from "../../test/utils";
import FindPage from "./FindPage";

afterEach(() => vi.unstubAllGlobals());
const pod = (name: string, uid: string) => ({ uid, kind: "Deployment", namespace: "shop", name });
const open = (name: string) =>
  renderApp(
    <Routes>
      <Route path="/find" element={<FindPage />} />
      <Route path="*" element={null} />
    </Routes>,
    `/find?kind=Deployment&namespace=shop&name=${name}`,
  );

describe("이름으로 찾아가기", () => {
  it("이름이 똑같은 것만 자세히 보기로 보낸다", async () => {
    stubFetch({ "/api/v1/resources": () => ({ items: [pod("cart-api", "x"), pod("cart", "y")], nextCursor: null, total: 2 }) });
    open("cart");
    await vi.waitFor(() => expect(screen.getByTestId("location")).toHaveTextContent("/inspect/y?namespace=shop"));
  });

  it("이름 없이 열면 리소스를 고르는 화면으로 보낸다", async () => {
    open("");
    await vi.waitFor(() => expect(screen.getByTestId("location")).toHaveTextContent("/inspect?namespace=shop"));
  });

  it("지금 없으면 장애 기록과 목록으로 가는 길을 준다", async () => {
    stubFetch({ "/api/v1/resources": () => ({ items: [], nextCursor: null, total: 0 }) });
    open("gone");
    expect(await screen.findByText("지금은 없는 리소스입니다")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "장애 기록 보기" })).toHaveAttribute("href", "/incidents?namespace=shop&q=gone&span=7d");
    expect(screen.getByRole("link", { name: "목록 보기" })).toHaveAttribute("href", "/resources/workloads?namespace=shop&kind=Deployment");
  });
});
