import { describe, expect, it } from "vitest";
import type { Incident } from "../api/types";
import { alertTarget, channelLink, findLink, fixesLink, incidentMatches, incidentsLink, workloadOf } from "./recordLinks";

const it1 = {
  root: { uid: "d", kind: "Deployment", namespace: "shop", name: "cart" },
  members: [{ resource: { uid: "p", kind: "Pod", namespace: "shop", name: "cart-9srbfcptp-z7rwx" } }],
} as unknown as Incident;

describe("화면 사이 주소", () => {
  it("이름으로 리소스·장애·수정안·채널 글에 간다", () => {
    const t = { kind: "Deployment", namespace: "shop", name: "cart" } as const;
    expect(findLink(t)).toEqual({ pathname: "/find", search: "?kind=Deployment&namespace=shop&name=cart" });
    expect(incidentsLink(t).search).toBe("?namespace=shop&q=cart&span=7d");
    expect(fixesLink(t).search).toBe("?namespace=shop&view=all&q=cart");
    expect(channelLink("a/b", 7)).toEqual({ pathname: "/channels/a%2Fb", search: "?message=7" });
    expect(channelLink("c").search).toBe("");
  });

  it("장애 찾기: 이름 일부, 구성원, 이미 교체된 Pod 의 이름", () => {
    for (const q of ["", "car", "CART", "shop/cart", "z7rwx", "cart-7c9f8d6b5-x2k4q", "cart-0"]) expect(incidentMatches(it1, q), q).toBe(true);
    for (const q of ["catalog", "cart-worker-api", "web/cart"]) expect(incidentMatches(it1, q), q).toBe(false);
  });

  it("Pod 은 맨 위 소유자로, 알림은 라벨로 대상을 찾는다", () => {
    const pod = { kind: "Pod", namespace: "shop", name: "cart-1-a" };
    expect(workloadOf(pod, [{ kind: "ReplicaSet", namespace: "shop", name: "cart-1" }, { kind: "Deployment", namespace: "shop", name: "cart" }]).name).toBe("cart");
    expect(workloadOf(pod, [])).toEqual(pod);
    expect(alertTarget({ namespace: "shop", pod: "cart-1-a", deployment: "cart" })).toEqual({ kind: "Deployment", namespace: "shop", name: "cart" });
    expect(alertTarget({ pod: "x" })).toBeNull();
    expect(alertTarget({ namespace: "shop" })).toBeNull();
    expect(alertTarget(null)).toBeNull();
  });
});
