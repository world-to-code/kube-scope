import { describe, expect, it } from "vitest";
import { parseKubectl } from "./kubectl";

const to = (line: string, ns = "") => {
  const r = parseKubectl(line, ns);
  return r.ok ? `${r.to.pathname}${r.to.search}` : `거절: ${r.error}`;
};

describe("parseKubectl", () => {
  it("목록과 하나를 화면 주소로 바꾼다", () => {
    expect(to("kubectl get pods -n shop")).toBe("/resources/workloads?kind=Pod&namespace=shop");
    expect(to("get deploy -A", "shop")).toBe("/resources/workloads?kind=Deployment");
    expect(to("get no")).toBe("/resources/cluster?kind=Node");
    expect(to("get deploy/web -n shop -o yaml")).toBe("/find?kind=Deployment&namespace=shop&name=web&view=yaml");
    expect(to("describe svc web --namespace=shop")).toBe("/find?kind=Service&namespace=shop&name=web");
    expect(to("describe node n1")).toBe("/find?kind=Node&name=n1");
    expect(to("k logs web-1", "shop")).toBe("/find?kind=Pod&namespace=shop&name=web-1&view=logs");
  });

  it("바꾸는 명령은 그 작업의 미리 보기로 보낸다", () => {
    expect(to("rollout restart deploy/web -n shop")).toBe("/find?kind=Deployment&namespace=shop&name=web&do=restart");
    expect(to("scale sts/db --replicas=3 -n shop")).toBe("/find?kind=StatefulSet&namespace=shop&name=db&do=scale&replicas=3");
    expect(to("delete cm settings -n shop")).toBe("/find?kind=ConfigMap&namespace=shop&name=settings&do=delete");
    expect(to("drain n1")).toBe("/find?kind=Node&name=n1&do=drain");
    expect(to("uncordon node/n1")).toBe("/find?kind=Node&name=n1&do=uncordon");
  });

  it("KubeScope 를 거치지 않는 길과 모르는 인자는 까닭과 함께 거절한다", () => {
    for (const line of [
      "exec -it web-1 -- sh",
      "get --raw /api/v1/nodes/n1/proxy/run",
      "proxy",
      "port-forward web-1 8080",
      "config view",
      "get pods --as=admin",
      "get pods --token=x",
      "get pods --kubeconfig=/x",
      "get pods | grep web",
      "get pods; rm -rf /",
      "get pods $(id)",
      "get secret db -n shop",
      "logs web-1 -c app -n shop",
      "scale deploy/web -n shop",
      "scale deploy/web --replicas=-1 -n shop",
      "rollout undo deploy/web -n shop",
      "rollout restart rs/web-1 -n shop",
      "describe pod web-1",
      "get pods web-1 -A",
      "get pods -o json -n shop",
      "get foo",
      "",
      "drain n1 n2",
      "get pods -n ../x",
    ])
      expect(to(line), line).toMatch(/^거절: /);
    expect(to("exec web-1")).toBe("거절: exec: 명령 실행은 Pod 의 터미널 탭을 쓰세요.");
  });
});
