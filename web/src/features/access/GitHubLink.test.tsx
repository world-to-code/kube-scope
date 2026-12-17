import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { GitHubStatus } from "../../api/types";
import { renderApp } from "../../test/utils";
import { GitHubLink } from "./GitHubLink";

afterEach(() => vi.unstubAllGlobals());

const EMPTY: GitHubStatus = { available: true, reason: "", apps: [], permissions: { contents: "read", metadata: "read", pull_requests: "read" } };
const APP = { id: 77, slug: "kubescope-t", name: "KubeScope t", owner: "me", url: "https://github.com/apps/kubescope-t", installUrl: "https://github.com/apps/kubescope-t/installations/new", createdAt: "2026-12-05T00:00:00Z", createdBy: "root", installations: [], missing: [], userLink: true };

function stub(status: GitHubStatus) {
  const sent: Array<{ method: string; path: string; body: unknown }> = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
      const path = new URL(String(input), "http://test.local").pathname.replace("/api/v1", "");
      const method = init.method ?? "GET";
      if (method !== "GET") sent.push({ method, path, body: init.body ? JSON.parse(String(init.body)) : undefined });
      if (path === "/access/github/manifest") return new Response(JSON.stringify({ action: "https://github.com/settings/apps/new?state=s", manifest: '{"name":"KubeScope"}' }));
      if (method === "DELETE" || method === "PUT") return new Response(null, { status: 204 });
      return new Response(JSON.stringify(status), { headers: { "Content-Type": "application/json" } });
    }),
  );
  return sent;
}

describe("저장소 연결", () => {
  it("연결 전: 이름을 확인하고 GitHub 로 매니페스트를 들고 간다", async () => {
    const sent = stub(EMPTY);
    const submit = vi.fn();
    const user = userEvent.setup();
    renderApp(<GitHubLink submit={submit} />, "/access?view=github");
    const go = await screen.findByRole("button", { name: "GitHub App 만들어 연결" });
    const org = screen.getByPlaceholderText("예: my-org");
    await user.type(org, "a/b");
    expect(go).toBeDisabled();
    await user.clear(org);
    await user.type(org, "my-org");
    await user.click(go);
    await waitFor(() => expect(submit).toHaveBeenCalledWith("https://github.com/settings/apps/new?state=s", '{"name":"KubeScope"}'));
    expect(sent).toEqual([{ method: "POST", path: "/access/github/manifest", body: { name: "KubeScope", org: "my-org" } }]);
  });

  it("연결 뒤: 설치한 곳과 저장소를 보여 주고, 끊을 수 있다. 돌아온 결과는 닫으면 주소에서도 사라진다", async () => {
    const sent = stub({ ...EMPTY, apps: [{ ...APP, installations: [{ id: 5, account: "me", selection: "selected", url: "https://github.com/settings/installations/5", suspended: false, repos: ["me/deploy", "me/app"] }] }] });
    const user = userEvent.setup();
    renderApp(<GitHubLink />, "/access?view=github&result=connected");
    expect(await screen.findByText(/GitHub App 을 만들어 연결했습니다/)).toBeInTheDocument();
    expect(await screen.findByText("me/deploy, me/app")).toBeInTheDocument();
    expect(screen.getByText(/고른 저장소 2개/)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "저장소 더 고르기" })).toHaveAttribute("href", APP.installUrl);
    expect(screen.queryByRole("button", { name: "GitHub App 만들어 연결" })).toBeNull();
    await user.click(screen.getByRole("button", { name: "닫기" }));
    expect(screen.getByTestId("location")).toHaveTextContent("/access?view=github");
    expect(screen.getByTestId("location").textContent).not.toContain("result");
    await user.click(screen.getByRole("button", { name: "KubeScope t 연결 끊기" }));
    await user.click(screen.getByRole("button", { name: "연결 끊기" }));
    await waitFor(() => expect(sent.at(-1)).toMatchObject({ method: "DELETE", path: "/access/github/77" }));
  });

  it("앱을 여럿 보여 주고, 다른 계정·조직의 앱을 더 연결할 수 있다", async () => {
    const sent = stub({ ...EMPTY, apps: [APP, { ...APP, id: 88, slug: "kubescope-org", name: "KubeScope org", owner: "my-org" }] });
    const submit = vi.fn();
    const user = userEvent.setup();
    renderApp(<GitHubLink submit={submit} />, "/access?view=github");
    const list = await screen.findByRole("list", { name: "연결한 앱" });
    expect(within(list).getByRole("listitem", { name: "KubeScope t" })).toHaveTextContent("me 소유 · 앱 ID 77");
    expect(within(list).getByRole("listitem", { name: "KubeScope org" })).toHaveTextContent("my-org 소유 · 앱 ID 88");
    expect(screen.queryByRole("button", { name: "GitHub App 만들어 연결" })).toBeNull();
    await user.click(screen.getByRole("button", { name: "다른 계정·조직의 앱 더 연결" }));
    await user.type(screen.getByPlaceholderText("예: my-org"), "other-org");
    await user.click(screen.getByRole("button", { name: "GitHub App 만들어 연결" }));
    await waitFor(() => expect(submit).toHaveBeenCalled());
    expect(sent).toEqual([{ method: "POST", path: "/access/github/manifest", body: { name: "KubeScope", org: "other-org" } }]);
  });

  it("쓸 수 없으면 이유를, 앱에 물을 수 없으면 그 문제를 보여 준다", async () => {
    stub({ ...EMPTY, available: false, reason: "SECRET_KEY 가 설정되지 않았습니다" });
    const first = renderApp(<GitHubLink />, "/access?view=github");
    expect(await screen.findByRole("alert")).toHaveTextContent("SECRET_KEY");
    expect(screen.queryByRole("button", { name: "GitHub App 만들어 연결" })).toBeNull();
    first.unmount();
    stub({ ...EMPTY, apps: [{ ...APP, problem: "저장된 개인 키를 풀 수 없습니다" }] });
    renderApp(<GitHubLink />, "/access?view=github");
    expect(await screen.findByRole("alert")).toHaveTextContent("풀 수 없습니다");
    expect(screen.getByRole("link", { name: "저장소에 설치" })).toBeInTheDocument();
  });

  it("설치가 받지 못한 권한이 있으면 무엇이 빠졌는지와 더하는 곳을 알려 준다", async () => {
    stub({ ...EMPTY, apps: [{ ...APP, permissionsUrl: "https://github.com/settings/apps/kubescope-t/permissions", missing: ["issues"],
      installations: [{ id: 5, account: "me", selection: "selected", url: "https://github.com/settings/installations/5", suspended: false, repos: ["me/app"], permissions: { contents: "read", metadata: "read" } }] }] });
    renderApp(<GitHubLink />, "/access?view=github");
    const note = await screen.findByTestId("github-missing");
    expect(note).toHaveTextContent("이슈 읽기(Issues) 권한이 없어");
    expect(screen.getByRole("link", { name: "GitHub 의 앱 권한 화면" })).toHaveAttribute("href", "https://github.com/settings/apps/kubescope-t/permissions");
    expect(screen.getByText(/권한: contents read, metadata read$/)).toBeInTheDocument();
  });

  it("조직을 적으면 GitHub 단추의 이름을 확인하라고 알리고, 다른 계정에 만들어져 돌아오면 연결하지 않았다고 알린다", async () => {
    stub(EMPTY);
    const user = userEvent.setup();
    renderApp(<GitHubLink submit={vi.fn()} />, "/access?view=github&result=wrongowner&wanted=my-org&owner=me&app=kubescope-x");
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("조직 my-org 가 아니라 me 계정에 앱이 만들어져, 연결하지 않았습니다.");
    expect(within(alert).getByRole("link", { name: "GitHub 에서 지우세요" })).toHaveAttribute("href", "https://github.com/settings/apps/kubescope-x/advanced");
    expect(screen.queryByTestId("org-check")).toBeNull();
    await user.type(await screen.findByPlaceholderText("예: my-org"), "my-org");
    expect(screen.getByTestId("org-check")).toHaveTextContent("“Create GitHub App for my-org”");
    await user.click(within(alert).getByRole("button", { name: "닫기" }));
    expect(screen.getByTestId("location").textContent).toBe("/access?view=github");
  });
  it("계정 연결이 꺼진 앱: Callback URL 을 알려 주고 client secret 을 받아 저장한다", async () => {
    const sent = stub({ ...EMPTY, apps: [{ ...APP, userLink: false, permissionsUrl: "https://github.com/settings/apps/kubescope-t/permissions" }] });
    const user = userEvent.setup();
    renderApp(<GitHubLink />, "/access?view=github");
    const box = await screen.findByTestId("github-user-link");
    expect(within(box).getByText(/\/api\/v1\/access\/me\/github\/callback$/)).toBeInTheDocument();
    expect(within(box).getByRole("link", { name: "GitHub 의 앱 설정" })).toHaveAttribute("href", "https://github.com/settings/apps/kubescope-t");
    const input = within(box).getByLabelText("KubeScope t client secret");
    const save = within(box).getByRole("button", { name: "저장" });
    await user.type(input, "short");
    expect(save).toBeDisabled();
    await user.type(input, "-but-now-long-enough-1234");
    await user.click(save);
    await waitFor(() => expect(sent.at(-1)).toEqual({ method: "PUT", path: "/access/github/77/client", body: { secret: "short-but-now-long-enough-1234" } }));
  });
});
