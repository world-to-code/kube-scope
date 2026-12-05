import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import type { ResourceOrigin, ResourceRef } from "../../api/types";
import { renderApp } from "../../test/utils";
import { OriginSection } from "./OriginSection";

const pod: ResourceRef = { uid: "p1", kind: "Pod", namespace: "demo", name: "web-1-a" };
const base: ResourceOrigin = {
  application: { uid: "app1", kind: "Application", namespace: "cicd", name: "shop" },
  revision: "abc1234def5678900000000000000000000000ab",
  deployedAt: "2026-12-04T10:00:00Z",
  repoURL: "https://github.com/me/deploy.git",
  automated: null,
  via: { uid: "d1", kind: "Deployment", namespace: "demo", name: "web" },
  anchoredAt: "2026-12-04T09:59:30Z",
  anchor: { uid: "rs1", kind: "ReplicaSet", namespace: "demo", name: "web-1" },
};

describe("배포 출처", () => {
  it("저장소 연결이 읽은 커밋 제목과 PR, 관리하는 앱과 그 사이의 워크로드를 보여 준다", async () => {
    const onSelect = vi.fn();
    renderApp(
      <OriginSection
        origin={{ ...base, commit: { repo: "me/deploy", sha: base.revision, title: "결제 재시도 고침", author: "dev", at: base.deployedAt, url: "https://github.com/me/deploy/commit/abc1234", pulls: [{ number: 12, title: "결제 재시도", url: "https://github.com/me/deploy/pull/12", author: "dev" }] } }}
        current={pod}
        onSelect={onSelect}
      />,
    );
    const box = screen.getByTestId("origin");
    expect(box).toHaveTextContent("결제 재시도 고침 — dev");
    expect(within(box).getByRole("link", { name: "abc1234" })).toHaveAttribute("href", "https://github.com/me/deploy/commit/abc1234");
    expect(within(screen.getByRole("list", { name: "이 커밋을 넣은 PR" })).getByRole("link", { name: "PR #12" })).toHaveAttribute("href", "https://github.com/me/deploy/pull/12");
    expect(box).toHaveTextContent("ReplicaSet web-1 을 처음 본 때에 적용돼 있던 배포입니다");
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "shop" }));
    await user.click(screen.getByRole("button", { name: /web$/ }));
    expect(onSelect.mock.calls.map((c) => (c[0] as { uid: string }).uid)).toEqual(["app1", "d1"]);
  });

  it("배포 커밋의 제목이 가리키는 원본 커밋과 그 PR 을 함께 보여 준다", () => {
    const source = { repo: "me/app", sha: "a2b1ea0fff0000000000000000000000000000ab", title: "런북 추가", author: "dev", at: base.deployedAt, url: "https://github.com/me/app/commit/a2b1ea0", pulls: [{ number: 31, title: "런북: RuntimeGuardBlocked", url: "https://github.com/me/app/pull/31", author: "dev" }] };
    renderApp(<OriginSection origin={{ ...base, commit: { repo: "me/deploy", sha: base.revision, title: "chore(web): 이미지 갱신 a2b1ea0", author: "ci", at: base.deployedAt, url: "u", pulls: [], source } }} current={pod} onSelect={() => {}} />);
    const box = screen.getByTestId("origin-source");
    expect(within(box).getByRole("link", { name: "me/app@a2b1ea0" })).toHaveAttribute("href", "https://github.com/me/app/commit/a2b1ea0");
    expect(box).toHaveTextContent("런북 추가 — dev");
    expect(within(screen.getByRole("list", { name: "원본 커밋을 넣은 PR" })).getByRole("link", { name: "PR #31" })).toHaveAttribute("href", "https://github.com/me/app/pull/31");
    expect(screen.queryByRole("list", { name: "이 커밋을 넣은 PR" })).toBeNull();
    expect(screen.getByTestId("origin")).toHaveTextContent("PR 없이 브랜치에 직접 들어간 커밋입니다.");
  });

  it("배포 커밋이 이 앱을 바꾸지 않았으면, 앱 경로를 마지막으로 바꾼 커밋을 따로 보여 준다", () => {
    const commit = { repo: "me/deploy", sha: base.revision, title: "문서: README 수정", author: "dev", at: base.deployedAt, url: "u", pulls: [] };
    const change = { repo: "me/deploy", sha: "0dd0dd0aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", title: "n8n 워크플로 갱신", author: "dev", at: base.deployedAt, url: "https://github.com/me/deploy/commit/0dd0dd0", pulls: [] };
    renderApp(<OriginSection origin={{ ...base, path: "n8n", commit, change }} current={pod} onSelect={() => {}} />);
    const box = screen.getByTestId("origin-change");
    expect(within(box).getByRole("link", { name: "0dd0dd0" })).toHaveAttribute("href", "https://github.com/me/deploy/commit/0dd0dd0");
    expect(box).toHaveTextContent("n8n 워크플로 갱신 — dev");
    expect(box).toHaveTextContent("이 앱의 경로(n8n)를 바꾸지 않았습니다");
  });

  it("커밋이 가리키는 이슈를 상태와 함께 보여 준다", () => {
    renderApp(<OriginSection origin={{ ...base, commit: { repo: "me/deploy", sha: base.revision, title: "재시도 고침", author: "dev", at: base.deployedAt, url: "u", pulls: [], issues: [{ number: 7, title: "재시도가 두 번 나간다", url: "https://github.com/me/deploy/issues/7", state: "closed", author: "ops" }] } }} current={pod} onSelect={() => {}} />);
    const list = screen.getByRole("list", { name: "관련 이슈" });
    expect(within(list).getByRole("link", { name: "이슈 #7" })).toHaveAttribute("href", "https://github.com/me/deploy/issues/7");
    expect(list).toHaveTextContent("재시도가 두 번 나간다 — 닫힘");
  });

  it("연결이 없으면 커밋 번호만. 저장소 주소로 링크는 만든다", () => {
    renderApp(<OriginSection origin={{ ...base, via: undefined, anchor: pod }} current={pod} onSelect={() => {}} />);
    const box = screen.getByTestId("origin");
    expect(within(box).getByRole("link", { name: "abc1234" }).getAttribute("href")).toContain("github.com/me/deploy");
    expect(screen.queryByRole("list", { name: "이 커밋을 넣은 PR" })).toBeNull();
    expect(box).toHaveTextContent("이 직접 관리");
    expect(box).toHaveTextContent("이 리소스를 처음 본 때에 적용돼 있던 배포입니다");
  });
});
