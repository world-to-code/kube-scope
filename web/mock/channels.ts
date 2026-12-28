/**
 * 목·데모의 채널. 운영에서 한 사건이 채널에 남기는 글의 차례를 따른다:
 * Alertmanager 알림 → 챗봇 알림 카드 → (스레드) 조사 결과·세부 → 사람의 질문과 답 → 수정안 진행 → 해결.
 * 챗봇 글의 본문은 chat-gateway 가 Slack 글(mrkdwn)에서 옮긴 모양 그대로다.
 */
import type { AuditEntry, Channel, ChannelMessage, Proposal, QuestionAudit } from "../src/api/types";

/** cartPod: 알림이 가리키는 파드. 가짜 클러스터에 지금 있는 것이어야 한다. */
export function buildChannels(now: number, cartPod: string): { channels: Channel[]; messages: Record<string, ChannelMessage[]> } {
  const at = (min: number) => new Date(now - min * 60_000).toISOString();
  // 글 안의 시각도 지금에 맞춘다: "${day(106)} ${clock(106)}", "01:52", "${clock(106)}:10"
  const two = (n: number) => String(n).padStart(2, "0");
  const clock = (min: number) => { const d = new Date(now - min * 60_000); return `${two(d.getHours())}:${two(d.getMinutes())}`; };
  const day = (min: number) => { const d = new Date(now - min * 60_000); return `${two(d.getMonth() + 1)}-${two(d.getDate())}`; };
  let id = 100;
  const msg = (min: number, m: Partial<ChannelMessage> & Pick<ChannelMessage, "kind" | "title">): ChannelMessage => ({
    id: ++id, source: "chatops", labels: null, links: [], createdAt: at(min), updatedAt: at(min), ...m,
  });
  const labels = { alertname: "DemoPodRestarting", namespace: "shop", pod: cartPod, severity: "warning" };
  const card = "1734480600.000100";
  const fix = "1734481800.000300";
  const shop: ChannelMessage[] = [
    msg(185, {
      source: "alertmanager", kind: "alert", status: "resolved", severity: "warning", fingerprint: "a1", title: "KubeDeploymentReplicasMismatch",
      body: "Deployment shop/catalog 의 준비된 복제본이 15분 넘게 원하는 수와 다릅니다.", labels: { alertname: "KubeDeploymentReplicasMismatch", namespace: "shop", deployment: "catalog", severity: "warning" },
      startsAt: at(200), endsAt: at(185),
    }),
    msg(96, {
      source: "alertmanager", kind: "alert", status: "firing", severity: "warning", fingerprint: "a2", title: "DemoPodRestarting",
      body: "shop/cart 파드가 10분 동안 4번 다시 시작했습니다.", labels, startsAt: at(97),
      links: [{ label: "대응 문서", url: "https://example.com/runbooks/pod-restarting" }],
    }),
    msg(95, {
      kind: "bot", fingerprint: card, severity: "warning", labels,
      title: "주의 · cart 파드가 반복해서 다시 시작됨",
      body: `cart 파드가 반복해서 다시 시작됨\n영향: 장바구니 담기 요청 일부가 실패합니다 (5xx 2%)\n할 일: 조사 결과 확인\n\n재시작: 10분에 4회\n직전 종료: OOMKilled\n시작: ${day(106)} ${clock(106)}\n\n\`DemoPodRestarting\` · shop · 30~60초 뒤 이 스레드에 조사 결과가 달립니다`,
      links: [{ label: "대응 문서", url: "https://example.com/runbooks/pod-restarting" }, { label: "KubeScope 에서 보기", url: "/incidents" }],
    }),
    msg(94, {
      kind: "bot", fingerprint: "1734480660.000200", parent: card, severity: "warning", labels,
      title: "조사 결과 · cart 메모리 한도가 작아 OOMKilled 반복",
      body: `할 일: 재시작 제안 · \`shop/cart\` (위험 낮음) — 누수가 아니라 한도 문제라 재시작은 임시 조치입니다\n아래 버튼으로 승인하면 실행됩니다\n영향: 장바구니 담기 요청 일부가 실패합니다\n\n메모리: 251Mi / 한도 256Mi\n재시작: 4회 · 평소 0회\n시작: ${day(106)} ${clock(106)}\n\n원인 (확신 높음) ${clock(118)} 배포에서 캐시 크기를 늘린 뒤 메모리 한도 256Mi 가 작아짐\n\n사건 #812 · 경과·근거·확인 못 한 것은 스레드에 · \`DemoPodRestarting\``,
      actions: [
        { id: "act_restart", value: "p0", label: "cart 재시작", confirm: { title: "cart 재시작", text: "파드를 하나씩 다시 시작합니다.", ok: "실행" } },
        { id: "fix_make", value: "812", label: "수정안 만들기", style: "primary", confirm: { title: "수정안 만들기", text: "설정 파일 수정안을 만들어 검사합니다.", ok: "만들기" } },
      ],
    }),
    msg(93, {
      kind: "bot", fingerprint: "1734480670.000210", parent: card, labels, title: "-",
      body: `영향\n• 장바구니 담기 5xx 2% (평소 0.1%)\n• 결제 단계로 넘어가는 비율 변화 없음\n\n경과\n• \`${clock(118)}:02\` 배포 cart:2.4.0 (캐시 512 → 2048 항목)\n• \`${clock(106)}:10\` 첫 OOMKilled\n• \`${clock(97)}:44\` 네 번째 OOMKilled, 알림\n\n원인과 근거\n1. 캐시를 늘린 뒤 메모리 한도가 작아짐 (확신 높음, 85%)\n      ◦ 배포 전 최대 180Mi, 배포 뒤 251Mi 에서 종료\n      ◦ 종료 코드 137, 같은 컨테이너만\n2. 메모리 누수 (확신 낮음, 20%)\n      ◦ 재시작 직후부터 같은 기울기로 오름\n\n조치 제안 (승인 전에는 실행하지 않음)\n• 재시작 \`shop/cart\` · 위험 낮음\n      ◦ 임시로 서비스를 살린다. 한도를 올리기 전에는 다시 난다\n\n확인 못 한 것\n• 캐시 항목 하나의 크기 (앱 지표가 없음)\n\n조사 비용: $0.04 · LLM 3번 · 도구 7번 · 38초`,
    }),
    msg(80, { source: "kubescope", kind: "question", thread: String(id + 1), status: "taken", title: "한도를 얼마로 올리면 돼?", body: "한도를 얼마로 올리면 돼?", authorName: "dev" }),
    msg(79, {
      kind: "answer", thread: String(id), title: "지난 7일 최대 사용량은 배포 뒤 251Mi 입니다.", labels: { tools: "get_usage_history,get_rollouts" },
      body: "지난 7일 최대 사용량은 배포 뒤 251Mi 입니다.\n\n• 캐시 2048 항목이면 약 300Mi 를 씁니다 (배포 전 512 항목에서 180Mi)\n• 여유 20% 를 두면 한도 384Mi, 요청 256Mi 를 권합니다\n\n`kubectl -n shop set resources deploy/cart --limits=memory=384Mi` 대신 배포 저장소의 values 를 고치는 수정안을 만들 수 있습니다.",
    }),
    msg(60, {
      kind: "bot", fingerprint: fix, parent: card, labels, title: "수정안 · d3m0chk00002",
      body: "수정안 · PR 을 올릴 수 있음\ncart 메모리 한도 256Mi → 384Mi\n\nshop-deploy/apps/cart/values.yaml\n바뀌는 것: limits.memory 256Mi → 384Mi, requests.memory 192Mi → 256Mi\n검사: 렌더 비교 통과 · 서버 dry-run 통과 · 저장소 CI 통과",
      actions: [
        { id: "act_fix_pr", value: "d3m0chk00002", label: "PR 올리기", style: "primary", confirm: { title: "PR 올리기", text: "이 수정안을 PR 로 올립니다.", ok: "확인" } },
        { id: "act_fix_discard", value: "d3m0chk00002", label: "버리기" },
      ],
    }),
    msg(40, {
      kind: "bot", fingerprint: "1734482000.000400", labels: { ...labels, alertname: "DemoPodRestarting" }, title: "같은 상황 · cart",
      body: `같은 상황이 이어지고 있어 다시 조사하지 않았습니다 (\`DemoPodRestarting\`, 사건 #812, 첫 조사 ${clock(94)})\n그때의 결론: 메모리 한도 256Mi 가 작아 OOMKilled 반복`,
    }),
    msg(12, {
      source: "alertmanager", kind: "alert", status: "firing", severity: "critical", fingerprint: "a3", title: "PaymentsLatencyHigh",
      body: "payments/checkout-api 의 p99 응답 시간이 2초를 넘었습니다.", labels: { alertname: "PaymentsLatencyHigh", namespace: "payments", service: "checkout-api", severity: "critical" }, startsAt: at(13),
    }),
  ];
  const channels: Channel[] = [
    { id: "demo", unit: "top", name: "shop 알림", description: "shop·payments 네임스페이스의 알림과 챗봇", routes: null, unread: 2, firing: 2, canManage: false, canAsk: true, canAct: false },
    { id: "security", unit: "top", name: "보안", description: "보안 알림", routes: null, unread: 0, firing: 0, canManage: false, canAsk: false, canAct: false },
  ];
  return { channels, messages: { demo: shop.reverse(), security: [] } };
}

/** 정책 제안 둘: 결정을 기다리는 것과 적용된 것 */
export function buildProposals(now: number): Proposal[] {
  const make = (hours: number, id: number, proposal: string, state: string, title: string, body: string, more: Partial<Proposal>): Proposal => {
    const at = new Date(now - hours * 3_600_000).toISOString();
    return { id, source: "chatops", kind: "bot", title, body, labels: { proposal, state }, links: [], createdAt: at, updatedAt: at, channel: "security", channelName: "보안", proposal, applied: [], ...more };
  };
  return [
    make(5, 901, "7d1c40aa92fe", "waiting", "storefront 에서 su·curl 실행 막기", "지난 7일 정상 세션 214개에서 su 와 curl 을 쓴 적이 없습니다.\n공격 세션 1개에서 둘 다 썼습니다.\n\n지난 기록에 적용하면\n• 막히는 정상 실행 0번\n• 막히는 공격 실행 2번", {
      actions: [{ id: "policy_approve", value: "7d1c40aa92fe", label: "차단으로 PR", style: "primary" }, { id: "policy_ignore", value: "7d1c40aa92fe", label: "무시" }],
    }),
    make(78, 902, "31b0e85c6d47", "pr", "catalog 에서 컨테이너 안 패키지 설치 막기", "지난 14일 정상 세션 96개에서 apk·apt 를 쓴 적이 없습니다.\nPR #18 올림", {
      applied: [{ group: "cilium.io", resource: "tracingpolicies", name: "runtime-guard-learned-31b0e85c6d47-block" }],
    }),
  ];
}

/** 챗봇에게 한 질문의 감사 기록: 채널의 질문과 질문방의 질문 */
export function buildQuestions(now: number): QuestionAudit[] {
  const at = (min: number) => new Date(now - min * 60_000).toISOString();
  const by = { actorId: "u-dev", actor: "dev", actorLogin: "dev", actorNow: "dev", outcome: "allowed" as const, reason: "" };
  return [
    {
      ...by, seq: 1042, at: at(80), question: 106, channel: "demo", channelName: "shop 알림", room: false, text: "한도를 얼마로 올리면 돼?", about: null, answeredAt: at(79), mcpCalls: 2,
      run: {
        result: "ok", seconds: 21, costUsd: 0.012, llmCalls: 2, toolCalls: 2, denied: [],
        tools: [
          { tool: "prometheus_query", args: { query: 'max_over_time(container_memory_working_set_bytes{namespace="shop",pod=~"cart-.*"}[7d])' }, status: "ok", ms: 420 },
          { tool: "kubescope_resource", args: { kind: "Deployment", namespace: "shop", name: "cart" }, status: "ok", ms: 95 },
        ],
      },
    },
    {
      ...by, seq: 1017, at: at(1510), question: 88, channel: "demo", channelName: "shop 알림", room: false, text: "어제 catalog 배포가 왜 오래 걸렸어?", about: null, answeredAt: at(1509), mcpCalls: 1,
      run: { result: "ok", seconds: 34, costUsd: 0.019, llmCalls: 3, toolCalls: 1, denied: [], tools: [{ tool: "kubescope_changes", args: { namespace: "shop", name: "catalog" }, status: "ok", ms: 180 }] },
    },
  ];
}

/** 감사 기록 터미널 탭: kubectl 세션 하나와 노드 셸 하나 (최신 먼저) */
export function buildTerminalAudit(now: number, type: string): AuditEntry[] {
  if (type !== "terminal") return [];
  const at = (min: number) => new Date(now - min * 60_000).toISOString();
  const by = { actorId: "u-dev", actor: "dev", actorLogin: "dev", actorNow: "dev", outcome: "allowed" as const };
  return [
    { ...by, seq: 905, at: at(12), action: "terminal.api", target: "shop/deployments/cart", detail: { session: "t-1", method: "PATCH", path: "/apis/apps/v1/namespaces/shop/deployments/cart", verb: "patch" } },
    { ...by, seq: 904, at: at(12), action: "terminal.command", target: "kubectl", detail: { session: "t-1", command: "kubectl -n shop rollout restart deploy/cart" } },
    { ...by, seq: 903, at: at(25), action: "terminal.command", target: "kubectl", detail: { session: "t-1", command: "kubectl -n shop get pods" } },
    { ...by, seq: 902, at: at(30), action: "terminal.command", target: "kubectl", detail: { session: "t-1", command: "kubectl get ns" } },
    { ...by, seq: 901, at: at(300), action: "node.shell.command", target: "worker-2", detail: { kind: "Node", name: "worker-2", session: "n-1", command: "crictl ps" } },
    { ...by, seq: 900, at: at(310), action: "node.shell.command", target: "worker-2", detail: { kind: "Node", name: "worker-2", session: "n-1", command: "journalctl -u kubelet --since -1h" } },
  ];
}

