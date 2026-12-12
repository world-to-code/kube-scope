// 저장소의 docs/*.md 를 사이트 문서로 가져온다 (빌드·개발 서버 전에 돈다). 원본은 docs/ 하나뿐이고,
// 가져온 파일은 커밋하지 않는다 (.gitignore). 코드와 같은 PR 에서 고치는 API 문서가 사이트와 어긋나지 않게 하려는 것.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const out = join(root, "site", "src", "content", "docs");

const links = [
  ["../README.md#설치하기", "/kube-scope/start/install/"],
  ["README 의 \"채널\" 에 있다.", "[채널 안내](/kube-scope/guide/channels/)에 있다."],
  ["[README 의 설치하기](", "[설치하기]("],
  ["**README 의 버전을 맞춥니다.**", "**README 와 사이트의 버전을 맞춥니다.**"],
];

const read = (name) => {
  let text = readFileSync(join(root, "docs", name), "utf8").replace(/^# .*\n+/, "");
  for (const [a, b] of links) text = text.split(a).join(b);
  return text;
};
// "페이지 편집" 은 가져온 파일이 아니라 docs/ 의 원본을 연다.
const edit = (name) => `https://github.com/world-to-code/kube-scope/edit/main/docs/${name}`;
const front = (title, description, order, source) =>
  `---\ntitle: "${title}"\ndescription: "${description}"\neditUrl: ${edit(source)}\nsidebar:\n  order: ${order}\n---\n\n` +
  "<!-- 자동 생성: site/scripts/sync-docs.mjs 가 docs/ 에서 가져온다. 고칠 때는 docs/ 의 원본을 고친다. -->\n\n";
const write = (path, body) => {
  mkdirSync(dirname(join(out, path)), { recursive: true });
  writeFileSync(join(out, path), body);
};
const section = (md, heading) => {
  const m = md.match(new RegExp(`^## ${heading.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\n([\\s\\S]*?)(?=^## |(?![\\s\\S]))`, "m"));
  if (!m) throw new Error(`docs/releasing.md 에 "## ${heading}" 이 없다`);
  return m[1].trim();
};

const api = read("api.md");
write("reference/api.md", front("HTTP API", "backend 와 live 가 내보내는 /api/v1", 1, "api.md") + api);

const releasing = read("releasing.md");
write("reference/releasing.md", front("릴리스 내기", "관리자용: 태그 하나로 이미지·차트·install.yaml·Release 를 만드는 절차", 3, "releasing.md") + releasing);
write(
  "start/install-yaml.md",
  front("설치하기 (install.yaml)", "Helm 없이 릴리스의 한 파일로 설치하고 서명 확인하기", 4, "releasing.md") +
    "Helm 을 쓰지 않는다면 릴리스마다 첨부되는 `install.yaml` 한 파일로 설치합니다. 릴리스 목록은 [GitHub Releases](https://github.com/world-to-code/kube-scope/releases)에 있습니다.\n\n" +
    section(releasing, "install.yaml") +
    "\n\n## 서명 확인\n\n" +
    section(releasing, "서명 확인") +
    "\n\n릴리스가 어떻게 만들어지는지는 [릴리스 내기](/kube-scope/reference/releasing/)에 있습니다.\n",
);
console.log("docs/ 에서 가져옴: reference/api, reference/releasing, start/install-yaml");
