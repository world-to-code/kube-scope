import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { describe, expect, it } from "vitest";
import { EnforcementLine } from "./EnforcementLine";

const wrap = (ui: React.ReactElement) => render(<MemoryRouter>{ui}</MemoryRouter>);

describe("정책을 지키는 것", () => {
  it("찾으면 이름, 근거, 아는 정책을 한 줄로", () => {
    wrap(<EnforcementLine e={{ state: "found", enforcers: [{ name: "Calico", knows: ["NetworkPolicy", "Calico 정책"], source: { uid: "ds", kind: "DaemonSet", namespace: "kube-system", name: "calico-node" } }], networkOnly: [], looked: [] }} />);
    expect(screen.getByText("Calico")).toBeTruthy();
    expect(screen.getByRole("link", { name: "kube-system/calico-node" }).getAttribute("href")).toBe("/inspect/ds");
  });
  it("못 찾으면 결과를 믿지 말라고 알리고, 망만 맡는 CNI 를 이유로", () => {
    wrap(<EnforcementLine e={{ state: "none", enforcers: [], networkOnly: ["Flannel"], looked: ["Cilium", "Calico"] }} />);
    expect(screen.getByRole("alert").textContent).toContain("정책을 지키는 에이전트를 찾지 못했습니다");
    expect(screen.getByRole("alert").textContent).toContain("Flannel 은 망만 맡고");
  });
  it("판단할 Pod 가 없으면 아무것도 적지 않는다", () => {
    const { container } = wrap(<EnforcementLine e={{ state: "unknown", enforcers: [], networkOnly: [], looked: [] }} />);
    expect(container.textContent).toBe("");
  });
});
