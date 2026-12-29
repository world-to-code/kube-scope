// @ts-check
// KubeScope 소개 사이트. GitHub Pages 의 https://world-to-code.github.io/kube-scope/ 에 올라간다.
// 데모(web 의 데모 빌드)는 같은 사이트의 /kube-scope/demo/ 에 함께 올린다 (.github/workflows/site.yml).
import { defineConfig } from "astro/config";
import starlight from "@astrojs/starlight";
import starlightLinksValidator from "starlight-links-validator";
import mermaid from "astro-mermaid";

const repo = "https://github.com/world-to-code/kube-scope";

export default defineConfig({
  site: "https://world-to-code.github.io",
  base: "/kube-scope",
  trailingSlash: "always",
  integrations: [
    // 설계 문서의 그림(mermaid). Starlight 보다 먼저 와야 코드 블록을 그림으로 바꾼다. 테마는 사이트의 밝기를 따른다.
    mermaid({ theme: "default", autoTheme: true }),
    starlight({
      title: "KubeScope",
      description: "쿠버네티스 클러스터에서 무슨 일이 언제 일어났는지 시간 순서대로 되짚는 대시보드",
      logo: { src: "./src/assets/logo.svg" },
      favicon: "/favicon.svg",
      customCss: ["./src/styles/custom.css"],
      // 처음 온 사람에게는 어두운 테마를 보인다.
      components: { ThemeProvider: "./src/components/ThemeProvider.astro" },
      // 한국어가 기본(주소에 언어가 붙지 않음). 영어판은 locales 에 en 을 더하고 src/content/docs/en/ 에 같은 경로로 둔다.
      defaultLocale: "root",
      locales: { root: { label: "한국어", lang: "ko" } },
      social: [{ icon: "github", label: "GitHub", href: repo }],
      editLink: { baseUrl: `${repo}/edit/main/site/` },
      lastUpdated: true,
      // 데모의 깊은 주소(/kube-scope/demo/incidents 등)는 정적 호스팅에 파일이 없어 이 사이트의 404 로 온다.
      // 데모 쪽은 Starlight 쪽이 그리지 않으므로, 그 아래 주소에서 이 스크립트가 돈다면 404 다: 데모로 돌려보내고 원래 주소를 ?p= 로 넘긴다.
      head: [
        {
          tag: "script",
          content:
            '(function(){var b="/kube-scope/demo/",p=location.pathname;if(p.indexOf(b)===0&&p!==b){location.replace(b+"?p="+encodeURIComponent(p.slice(b.length-1)+location.search)+location.hash);}})();',
        },
      ],
      // Grafana Alloy 설정 예시의 코드 블록. 문법이 HCL 과 같다.
      expressiveCode: { shiki: { langAlias: { alloy: "hcl" } } },
      // 빌드할 때 사이트 안의 링크와 앵커가 모두 있는지 본다. 데모는 사이트 밖(web 의 데모 빌드)이라 뺀다.
      plugins: [starlightLinksValidator({ exclude: ["/kube-scope/demo/", "/kube-scope/demo/**"] })],
      sidebar: [
        { label: "시작하기", items: [{ autogenerate: { directory: "start" } }] },
        { label: "사용 안내", items: [{ autogenerate: { directory: "guide" } }] },
        { label: "운영", items: [{ autogenerate: { directory: "operate" } }] },
        { label: "설계", items: [{ autogenerate: { directory: "design" } }] },
        { label: "참고", items: [{ autogenerate: { directory: "reference" } }] },
        { label: "데모 열기", link: "/demo/", attrs: { target: "_blank" } },
      ],
    }),
  ],
});
