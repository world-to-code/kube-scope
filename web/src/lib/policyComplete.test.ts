import { describe, expect, it } from "vitest";
import { suggestPolicy, type PolicyHints } from "./policyComplete";

const hints: PolicyHints = {
  namespaces: ["", "demo", "default", "shop"],
  kinds: [{ group: "", resource: "pods", kind: "Pod" }, { group: "apps", resource: "deployments", kind: "Deployment" }, { group: "", resource: "services", kind: "Service" }],
  actions: [{ id: "resource.view", label: "리소스 보기" }, { id: "pod.exec", label: "터미널", change: true }],
  units: [{ id: "u1", name: "팀" }],
  names: async (ns, group, resource, prefix) => (ns === "shop" && group === "apps" && resource === "deployments" ? ["web", "worker"].filter((n) => n.startsWith(prefix)) : []),
  now: Date.parse("2026-12-02T00:00:00Z"),
};

/** | 가 커서다. */
async function at(doc: string, format: "yaml" | "json" = "yaml") {
  const pos = doc.indexOf("|");
  const text = doc.replace("|", "");
  const r = await suggestPolicy(text, pos, format, hints);
  return r && { typed: text.slice(r.from, pos), labels: r.options.map((o) => o.label), applies: r.options.map((o) => o.apply ?? o.label) };
}

const YAML = `statements:
  - actions:
      - resource.view
    resources:
      - namespace: shop
        group: apps
        resource: deployments
        name: "*"
`;

describe("YAML", () => {
  it("namespace: 옆에서 네임스페이스를, * 는 따옴표로 감싸 넣는다", async () => {
    const r = await at(YAML.replace("namespace: shop", "namespace: de|"));
    expect(r?.typed).toBe("de");
    expect(r?.labels).toEqual(["*", "demo", "default", "shop"]);
    expect(r?.applies[0]).toBe('"*"');
    expect((await at(YAML.replace("namespace: shop", 'namespace: "|')))?.applies[0]).toBe("*");
  });

  it("resource 는 적힌 group 에 맞는 종류만, name 은 같은 항목의 네임스페이스와 종류로 실제 이름을 찾는다", async () => {
    expect((await at(YAML.replace("resource: deployments", "resource: |")))?.labels).toEqual(["*", "deployments"]);
    expect((await at(YAML.replace('name: "*"', "name: w|")))?.labels).toEqual(["*", "web", "worker"]);
  });

  it("actions 목록에서는 동작을, 항목 안의 키 자리에서는 쓸 수 있는 키를 추천한다", async () => {
    const actions = await at(YAML.replace("      - resource.view", "      - resource.view\n      - po|"));
    expect(actions?.typed).toBe("po");
    expect(actions?.labels).toEqual(["resource.view", "pod.exec"]);
    const key = await at(YAML.replace('        name: "*"', '        name: "*"\n        ke|'));
    expect(key?.labels).toContain("key");
    expect(key?.applies).toContain("namespace: ");
    const statementKey = await at(YAML.replace("    resources:", "    exp|\n    resources:"));
    expect(statementKey?.labels).toEqual(["actions", "resources", "expires", "delegable"]);
    expect((await at("stat|"))?.applies).toEqual(["statements:"]);
  });

  it("expires 와 delegable 의 값, owner 의 워크로드와 이름", async () => {
    expect((await at(YAML.replace("    resources:", "    expires: |\n    resources:")))?.labels[0]).toBe("2026-12-02T01:00:00Z");
    expect((await at(YAML.replace("    resources:", "    delegable: |\n    resources:")))?.labels).toEqual(["true", "false"]);
    const owner = YAML.replace('        name: "*"', "        owner: |");
    expect((await at(owner))?.labels).toEqual(["apps/deployments/"]);
    expect((await at(owner.replace("owner: |", "owner: apps/deployments/w|")))?.labels).toEqual(["apps/deployments/web", "apps/deployments/worker"]);
  });

  it("맞는 자리가 아니면 추천하지 않는다", async () => {
    expect(await at(YAML.replace("statements:", "statements: |"))).toBeNull();
  });
});

describe("JSON", () => {
  const JSON_DOC = `{"statements": [{"actions": ["resource.view"], "resources": [{"namespace": "shop", "group": "apps", "resource": "deployments", "name": "*"}]}]}`;
  it("값 자리, actions 목록, 키 자리", async () => {
    expect((await at(JSON_DOC.replace('"namespace": "shop"', '"namespace": "sh|"'), "json"))?.labels).toContain("shop");
    expect((await at(JSON_DOC.replace('"name": "*"', '"name": "w|"'), "json"))?.labels).toEqual(["*", "web", "worker"]);
    expect((await at(JSON_DOC.replace('["resource.view"]', '["resource.view", "po|"]'), "json"))?.labels).toEqual(["resource.view", "pod.exec"]);
    expect((await at(JSON_DOC.replace('{"namespace"', '{"na|", "namespace"'), "json"))?.labels).toContain("namespace");
    expect((await at(JSON_DOC.replace('{"actions"', '{"exp|", "actions"'), "json"))?.labels).toEqual(["actions", "resources", "expires", "delegable"]);
    expect((await at('{"st|', "json"))?.labels).toEqual(["statements"]);
  });
});
