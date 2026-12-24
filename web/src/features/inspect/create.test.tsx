import { afterEach, expect, it, vi } from "vitest";
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderApp } from "../../test/utils";
import CreatePage from "./CreatePage";

afterEach(() => vi.unstubAllGlobals());

function stub(answers: Array<{ status: number; body: unknown }>, live = true) {
  const sent: unknown[] = [];
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const { pathname } = new URL(String(input), "http://test.local");
    const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
    if (pathname.endsWith("/live/resources/create")) {
      sent.push(JSON.parse(String(init?.body)));
      const a = answers.shift();
      return json(a?.body, a?.status);
    }
    if (pathname.endsWith("/fixes/request")) {
      sent.push({ fix: JSON.parse(String(init?.body)) });
      return json({ id: 7, hypothesis: "새 Service" });
    }
    if (pathname.endsWith("/namespaces")) return json({ at: "2026-12-02T00:00:00Z", items: ["shop", "kube-system"].map((namespace) => ({ namespace, total: 1, byStatus: {}, worst: "healthy", warnings: 0 })) });
    if (pathname.endsWith("/access/me")) return json({ live, permissions: [] });
    return json({ user: { name: "u" } });
  }));
  return sent;
}
const made = (applied: boolean) => ({ status: 200, body: { kind: "Service", namespace: "shop", name: "my-app", applied, at: "2026-12-02T00:00:00Z" } });
const editor = async () => {
  const el = await screen.findByLabelText<HTMLTextAreaElement>("만들 YAML");
  await waitFor(() => expect(screen.getByLabelText("만들 YAML")).not.toHaveAttribute("readonly"));
  return screen.getByLabelText<HTMLTextAreaElement>("만들 YAML") ?? el;
};

it("확인한 것을 그대로 만든다", async () => {
  const sent = stub([made(false), made(true)]);
  const user = userEvent.setup();
  renderApp(<CreatePage />, "/create?namespace=shop&kind=Service");
  expect((await editor()).value).toContain("kind: Service");
  await user.click(screen.getByRole("button", { name: "확인하기" }));
  expect(await screen.findByText(/클러스터 밖에서 접속/)).toBeInTheDocument();
  // 확인한 뒤에도 고칠 수 있고, 고치면 다시 확인해야 만든다
  expect(screen.getByLabelText("만들 YAML")).not.toHaveAttribute("readonly");
  await user.click(screen.getByRole("button", { name: "만들기" }));
  expect(await screen.findByText(/shop\/my-app을\(를\) 만들었습니다/)).toBeInTheDocument();
  const [first, second] = sent as Array<{ object: { kind: string }; preview?: boolean }>;
  expect(first?.preview).toBe(true);
  expect(second?.preview).toBeUndefined();
  expect(second?.object).toEqual(first?.object);
});

it("고친 글은 종류를 바꿔도 남고, 직접 눌러야 예시로 바뀐다", async () => {
  stub([]);
  const user = userEvent.setup();
  renderApp(<CreatePage />, "/create?namespace=kube-system");
  const box = await editor();
  expect(box.value).toContain('namespace: ""');
  fireEvent.change(box, { target: { value: "kind: Mine\n" } });
  await user.selectOptions(screen.getByLabelText("예시 종류"), "Job");
  expect(screen.getByLabelText("만들 YAML")).toHaveValue("kind: Mine\n");
  await user.click(screen.getByRole("button", { name: "고른 예시로 바꾸기" }));
  expect(screen.getByLabelText<HTMLTextAreaElement>("만들 YAML").value).toContain("kind: Job");
});

it("YAML 이 틀리거나 둘이면 보내지 않고, 서버가 거부하면 이유와 글을 남긴다", async () => {
  const sent = stub([{ status: 403, body: { error: { code: "policy_denied", message: "정책이 막았습니다" } } }]);
  const user = userEvent.setup();
  renderApp(<CreatePage />, "/create?namespace=shop");
  const box = await editor();
  for (const bad of ["a: [", "a: 1\n---\nb: 2\n", "글"]) {
    fireEvent.change(box, { target: { value: bad } });
    await user.click(screen.getByRole("button", { name: "확인하기" }));
    expect(await screen.findByRole("alert")).toBeInTheDocument();
  }
  expect(sent).toHaveLength(0);
  fireEvent.change(box, { target: { value: "kind: Pod\n" } });
  await user.click(screen.getByRole("button", { name: "확인하기" }));
  expect(await screen.findByText("정책이 막았습니다")).toBeInTheDocument();
  expect(screen.getByLabelText("만들 YAML")).toHaveValue("kind: Pod\n");
  expect(screen.getByRole("button", { name: "만들기" })).toBeDisabled();
});

it("쓰다가 멈추면 알아서 확인한다", async () => {
  const sent = stub([made(false)]);
  renderApp(<CreatePage />, "/create?namespace=shop&kind=Service");
  const box = await editor();
  fireEvent.change(box, { target: { value: box.value.replace("my-app", "my-app2") } });
  expect(sent).toHaveLength(0);
  expect(await screen.findByText(/클러스터 밖에서 접속/, {}, { timeout: 3000 })).toBeInTheDocument();
  expect(sent).toHaveLength(1);
  expect(screen.getByRole("button", { name: "만들기" })).toBeEnabled();
});

it("실시간 조회를 켜지 않은 설치에서는 쓸 수 없다", async () => {
  stub([], false);
  renderApp(<CreatePage />, "/create");
  expect(await screen.findByText("리소스를 만들 수 없습니다")).toBeInTheDocument();
});

it("추천: 예시는 추천할 것이 없고, 빠진 보안 설정은 골라서 넣는다", async () => {
  stub([]);
  const user = userEvent.setup();
  renderApp(<CreatePage />, "/create?namespace=shop&kind=Deployment");
  const box = await editor();
  const panel = await screen.findByRole("region", { name: "추천" });
  expect(await within(panel).findByText("추천할 것이 없습니다.")).toBeInTheDocument();
  fireEvent.change(box, {
    target: {
      value: "apiVersion: apps/v1\nkind: Deployment\nmetadata: { name: a, namespace: shop }\nspec:\n  template:\n    spec:\n      securityContext: { runAsNonRoot: true }\n      containers:\n        - name: a\n          image: nginx:1.27\n          securityContext:\n            capabilities: { drop: [ALL] }\n",
    },
  });
  expect(await within(panel).findByText("권한 상승을 막지 않음", {}, { timeout: 3000 })).toBeInTheDocument();
  await user.click(within(panel).getByRole("button", { name: "막기" }));
  await waitFor(() => expect(screen.getByLabelText<HTMLTextAreaElement>("만들 YAML").value).toContain("allowPrivilegeEscalation: false"));
  await waitFor(() => expect(within(panel).getByText("추천할 것이 없습니다.")).toBeInTheDocument(), { timeout: 3000 });
});

it("확인한 YAML 을 수정안(PR)으로 보낼 수 있다", async () => {
  const sent = stub([made(false)]);
  const user = userEvent.setup();
  renderApp(<CreatePage />, "/create?namespace=shop&kind=Service");
  const text = (await editor()).value;
  expect(screen.queryByRole("button", { name: "수정안으로 만들기" })).not.toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "확인하기" }));
  await user.click(await screen.findByRole("button", { name: "수정안으로 만들기" }));
  expect(await screen.findByText(/요청했습니다/)).toBeInTheDocument();
  expect(sent.at(-1)).toEqual({ fix: { kind: "create", target: { kind: "Service", namespace: "shop", name: "my-app" }, manifest: text } });
});
