import { screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import type { Resource } from "../../api/types";
import { renderApp, stubFetch } from "../../test/utils";
import { StorageCerts } from "./ClusterGlance";

const iso = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString();
const res = (kind: string, name: string, more: Partial<Resource>): Resource => ({
  uid: `${kind}-${name}`,
  kind: kind as Resource["kind"],
  namespace: "shop",
  name,
  status: "healthy",
  reason: "",
  observedAt: iso(0),
  firstSeenAt: iso(-10),
  owner: null,
  ...more,
});
const list = (items: Resource[]) => ({ at: iso(0), items, total: items.length, nextCursor: null });

describe("저장소와 인증서", () => {
  it("PVC 묶임·쓰지 않음과 30일 안에 만료되는 인증서를 센다", async () => {
    stubFetch({
      "/api/v1/resources": (url) =>
        url.searchParams.get("kind") === "Certificate"
          ? list([
              res("Certificate", "shop-tls", { summary: { extra: { notAfter: iso(12) } } }),
              res("Certificate", "api-tls", { summary: { extra: { notAfter: iso(80) } } }),
            ])
          : list([
              res("PersistentVolumeClaim", "data-0", { summary: { phase: "Bound", pods: 1 } }),
              res("PersistentVolumeClaim", "old", { summary: { phase: "Bound", pods: 0 } }),
            ]),
    });
    renderApp(<StorageCerts />, "/");
    const card = within(await screen.findByRole("region", { name: "저장소와 인증서" }));
    expect(await card.findByText("PVC 2")).toBeInTheDocument();
    expect(card.getByText("묶임 2 · 쓰지 않음 1")).toBeInTheDocument();
    expect(card.getByText("인증서 2")).toBeInTheDocument();
    expect(card.getByText("30일 안에 만료 1")).toBeInTheDocument();
    expect(card.getByRole("link", { name: /shop\/shop-tls · 1[12]일 남음/ })).toHaveAttribute("href", "/inspect/Certificate-shop-tls");
  });

  it("둘 다 없으면 그리지 않는다", async () => {
    const { calls } = stubFetch({ "/api/v1/resources": () => list([]) });
    renderApp(<StorageCerts />, "/");
    await screen.findByText((_, el) => el?.tagName === "BODY");
    await new Promise((r) => setTimeout(r, 50));
    expect(calls.length).toBeGreaterThan(0);
    expect(screen.queryByRole("region", { name: "저장소와 인증서" })).toBeNull();
  });
});
