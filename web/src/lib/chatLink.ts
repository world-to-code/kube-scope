import type { ChatAccount } from "../api/types";

const PROVIDERS: Record<string, string> = { slack: "Slack", teams: "Microsoft Teams", discord: "Discord", mattermost: "Mattermost" };

/** 대화 도구의 이름. 모르는 것은 받은 이름 그대로. */
export function providerName(provider: string): string {
  return PROVIDERS[provider.toLowerCase()] ?? provider;
}

/** "Slack 사용자 U456 (T123)" */
export function chatAccountText(a: ChatAccount): string {
  return `${providerName(a.provider)} 사용자 ${a.user} (${a.team})`;
}
