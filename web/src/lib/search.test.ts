import { expect, it } from "vitest";
import { nameMatches, parseSearch, tokenize } from "./search";

it("따옴표를 지키며 낱말로 나눈다", () => {
  expect(tokenize(`web  l:"env in (a,b)" a:'team=shop core'`)).toEqual([
    "web",
    "l:env in (a,b)",
    "a:team=shop core",
  ]);
});

it("낱말마다 뜻을 정한다", () => {
  const p = parseSearch(
    `Web app=web l:!canary l:"env in (prod,stage)" a:team=*pay* a:argocd.argoproj.io/sync-wave image:NGINX node:worker-1`,
  );
  expect(p.names).toEqual(["web"]);
  expect(p.match).toEqual({
    label: "app=web,!canary,env in (prod,stage)",
    annotation: "team=*pay*,argocd.argoproj.io/sync-wave",
    image: "nginx",
    node: "worker-1",
  });
  expect(p.parts).toEqual([
    "이름 web",
    "라벨 app=web, !canary, env in (prod,stage)",
    "어노테이션 team=*pay*, argocd.argoproj.io/sync-wave",
    "이미지 nginx",
    "노드 worker-1",
  ]);
  expect(p.errors).toEqual([]);
});

it("틀린 낱말은 빼고 까닭을 알린다", () => {
  const p = parseSearch(
    "web app=we/b l:app=x=y a: l:!a=b a:x,y image:a image:b",
  );
  expect(p.match).toEqual({ image: "a" });
  expect(p.names).toEqual(["web"]);
  expect(p.errors).toHaveLength(6);
  expect(p.errors[0]).toMatch(/라벨 값이 아닙니다/);
});

it("이름만이면 서버 조건이 없다", () => {
  expect(parseSearch("api gate").match).toEqual({});
  expect(nameMatches("api-gateway-1", ["api", "gate"])).toBe(true);
  expect(nameMatches("api-1", ["api", "gate"])).toBe(false);
});
