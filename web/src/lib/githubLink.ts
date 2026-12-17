import { api } from "../api/client";

/** GitHub 계정 잇기에서 돌아왔을 때의 결과 (backend 가 돌아갈 주소에 ?github= 로 붙인다). */
const RESULT: Record<string, { ok: boolean; text: string }> = {
  linked: { ok: true, text: "GitHub 계정을 이었습니다." },
  denied: { ok: false, text: "GitHub 에서 허락하지 않아 잇지 않았습니다." },
  expired: { ok: false, text: "시작한 지 10분이 지났거나 이미 처리한 요청입니다. 다시 이으세요." },
  refused: { ok: false, text: "GitHub 가 요청을 받지 않았습니다. 관리자에게 앱의 Callback URL 과 client secret 을 확인해 달라고 하세요." },
  forbidden: { ok: false, text: "KubeScope 사용자로 등록된 계정만 이을 수 있습니다." },
  unavailable: { ok: false, text: "GitHub 연결을 쓸 수 없는 상태입니다." },
  failed: { ok: false, text: "계정을 저장하지 못했습니다. 다시 이으세요." },
};

export function githubLinkResult(code: string | null) {
  return code ? RESULT[code] : undefined;
}

/** 지금 화면으로 돌아오게 GitHub 의 허락 화면으로 간다. */
export async function startGitHubLink(app: number, navigate: (url: string) => void = (u) => window.location.assign(u)) {
  const here = new URL(window.location.href);
  here.searchParams.delete("github");
  const { url } = await api.githubUserLink(app, here.pathname + here.search);
  navigate(url);
}
