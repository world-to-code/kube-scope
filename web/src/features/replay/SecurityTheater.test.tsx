import { screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { QuarantineResponse, StoryMember, StoryResponse, StoryStep } from "../../api/types";
import { renderApp, stubFetch } from "../../test/utils";
import { SecurityTheater } from "./SecurityTheater";
import { ReplayViewContext, type ReplayView } from "./view";

afterEach(() => vi.unstubAllGlobals());

const pod = { uid: "q", kind: "Pod" as const, namespace: "demo", name: "demo-app-958dm" };
const T = (s: number) => new Date(Date.parse("2026-12-04T08:37:00Z") + s * 1000).toISOString();
const steps: StoryStep[] = [
  { at: T(48), type: "security", source: "tetragon", object: pod, reason: "EXEC", message: '/usr/bin/sh -c "echo; TERM=xterm-256color; exec bash"', parent: "/usr/bin/containerd-shim-runc-v2", userId: 10001 },
  { at: T(49), type: "security", source: "tetragon", object: pod, reason: "EXEC", message: "/usr/bin/bash", parent: "/usr/bin/sh" },
  { at: T(119), type: "event", source: "n8n (격리 라벨)", object: pod, reason: "Quarantined", message: "보안 탐지로 격리됨 (DemoCompromiseBlocked). 원래 라벨을 떼어", severity: "WARN" },
];
const story = { members: [] as StoryMember[], steps } as unknown as StoryResponse;
// 격리 뒤(대응 단계)의 커서. 장면이 쓰는 값만 채운다.
const view = { story, cursor: Date.parse(T(121)), refTime: Date.parse(T(0)), reduced: true, seek: () => {} } as unknown as ReplayView;
const held = (extra: Partial<QuarantineResponse>): QuarantineResponse => ({
  items: [{ pod, workload: null, app: "demo-app", reason: "웹셸", quarantinedAt: T(119), state: "held", stateAt: T(119), phase: "Running", node: "n1" }] as QuarantineResponse["items"],
  from: T(0),
  to: T(200),
  ...extra,
});
const show = (res: QuarantineResponse) => {
  stubFetch({ "/api/v1/quarantine": () => res });
  renderApp(
    <ReplayViewContext.Provider value={view}>
      <SecurityTheater />
    </ReplayViewContext.Provider>,
  );
};

describe("보안 장면의 격리 라벨", () => {
  it("backend 가 알려 준 라벨과 어노테이션 이름을 그대로 보여 준다", async () => {
    show(held({ label: "sec.example.io/isolated", annotations: { reason: "sec.example.io/reason", quarantinedAt: "sec.example.io/quarantined-at", originalLabels: "sec.example.io/original-labels" } }));
    const scene = await screen.findByRole("region", { name: "보안 장면" });
    expect(await screen.findByText(/sec\.example\.io\/isolated: "true"/)).toBeInTheDocument();
    expect(scene).toHaveTextContent("sec.example.io/original-labels: …");
    expect(scene).toHaveTextContent("sec.example.io/reason: DemoCompromiseBlocked");
    expect(scene).toHaveTextContent("app: demo-app");
    expect(scene).not.toHaveTextContent("kube-chatops");
  });

  it("예전 backend 처럼 이름을 주지 않으면 기본 라벨을 보여 준다", async () => {
    show(held({}));
    const scene = await screen.findByRole("region", { name: "보안 장면" });
    expect(await screen.findByText(/app: demo-app/)).toBeInTheDocument();
    expect(scene).toHaveTextContent('security.kube-chatops/quarantine: "true"');
  });
});
