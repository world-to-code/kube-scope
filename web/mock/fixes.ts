/**
 * 데모·목의 수정안. 챗봇이 장애를 보고 만든 수정안이 저마다 다른 단계에 있다:
 * PR 검토 중(줄 댓글·검사), PR 을 올리기 전 초안, 반영했지만 나아지지 않음(원인 분석), 반영 확인.
 * 대상 이름은 목 세계의 워크로드(payments/checkout-api, monitoring/prometheus, shop/recommendation, monitoring/grafana)와 맞췄다.
 */
import type { Fix, FixPull, FixReview, FixTalk } from "../src/api/types";

const REPO = "example-org/shop-deploy";

export function buildFixes(now: number): { fixes: Fix[]; reviews: Record<string, FixReview>; pulls: Record<string, FixPull>; talks: Record<string, FixTalk> } {
  const at = (min: number) => new Date(now - min * 60_000).toISOString();
  const step = (min: number, from: string, to: string, note?: string, by?: string) => ({ at: at(min), from, to, ...(note ? { note } : {}), ...(by ? { by } : {}) });
  const base = { kind: "config", repo: REPO, attempts: 1, createdVia: "kubescope" as const, createdBy: "admin", terminal: false };

  const prometheus: Fix = {
    ...base, id: "d3m0prom0001", state: "pr_open", label: "PR 을 올림 · 검토와 병합을 기다리는 중", pr: 128,
    title: "prometheus 메모리 한도 2Gi → 3Gi",
    reason: "3시간 전 OOMKilled 로 다시 떴습니다. 직전 최대 사용량이 한도의 98% 였습니다.",
    hypothesis: "보존 기간을 늘린 뒤 메모리 한도가 작아졌다",
    path: "monitoring/prometheus/values.yaml", branch: "fix/d3m0prom0001",
    targets: [{ kind: "StatefulSet", namespace: "monitoring", name: "prometheus" }],
    changes: ["StatefulSet monitoring/prometheus · limits.memory 2Gi → 3Gi", "requests.memory 1536Mi → 2Gi"],
    impact: ["Pod 가 하나 다시 뜹니다 (복제본 1개라 1~2분 수집이 빕니다)", "노드 worker-2 의 메모리 요청 합계가 71% → 77%"],
    diff: "--- a/monitoring/prometheus/values.yaml\n+++ b/monitoring/prometheus/values.yaml\n@@ -18,6 +18,6 @@ prometheus:\n     retention: 15d\n     resources:\n       requests:\n-        memory: 1536Mi\n+        memory: 2Gi\n       limits:\n-        memory: 2Gi\n+        memory: 3Gi",
    history: [
      step(170, "", "queued", "장애에서 수정안 만들기", "admin"), step(169, "queued", "locating"), step(168, "locating", "writing"),
      step(167, "writing", "checking"), step(165, "checking", "ready", "dry-run 통과"), step(150, "ready", "pr_open", "PR 올리기", "admin"),
    ],
    report: {
      subject: "StatefulSet monitoring/prometheus", category: "config", frames: [],
      evidence: [
        { source: "k8s__get_events", summary: "prometheus-0 OOMKilled 3번 (지난 6시간)", at: "09:12" },
        { source: "prometheus__query_range", summary: "재시작 직전 메모리 2008Mi, 한도 2Gi 의 98%", at: "09:14" },
        { source: "argocd__app_history", summary: "6일 전 retention 7d → 15d 로 바꾼 뒤부터 사용량이 늘었음", at: "09:15" },
      ],
      checks: [
      { name: "렌더 · 서버 dry-run", detail: "Argo CD 로 매니페스트를 그려 클러스터에 넣지 않고 검사", result: "pass" },
      { name: "저장소 CI", detail: "kustomize build, kubeconform", result: "pass" },
    ],
      verify: { query: "sum(increase(kube_pod_container_status_restarts_total{namespace=\"monitoring\",pod=~\"prometheus-.*\"}[10m]))", op: "<", threshold: 1, window: "30m", waitMinutes: 40 },
    },
    createdAt: at(170), updatedAt: at(12), channel: "demo", channelName: "monitoring 알림",
    investigation: [
      { id: 9001, source: "chatops", kind: "bot", title: "monitoring/prometheus-0 OOMKilled", body: "prometheus-0 이 **OOMKilled** 로 다시 떴습니다.\n\n- 한도 `2Gi`, 직전 최대 사용량 `2008Mi`\n- 6일 전 보존 기간을 `7d → 15d` 로 늘린 변경이 있습니다", labels: {}, links: [], createdAt: at(178), updatedAt: at(178) },
    ],
  };

  const checkout: Fix = {
    ...base, id: "d3m0chk00002", state: "ready", label: "준비됨 · PR 을 올릴지 정해 주세요",
    title: "checkout-api DB 주소를 새 서비스 이름으로",
    reason: "95분 전부터 CrashLoopBackOff. 로그의 마지막 줄이 `dial tcp: lookup ledger-db: no such host` 입니다.",
    hypothesis: "ConfigMap 의 DB 주소가 이름이 바뀌기 전 서비스를 가리킨다",
    path: "payments/checkout-api/configmap.yaml", branch: "fix/d3m0chk00002",
    targets: [{ kind: "Deployment", namespace: "payments", name: "checkout-api" }],
    changes: ["ConfigMap payments/checkout-api-config · DB_HOST ledger-db → ledger-postgres"],
    impact: ["설정만 바뀝니다. Pod 는 다음 재시작에서 새 값을 읽습니다 (지금 CrashLoop 이라 곧 읽습니다)"],
    diff: "--- a/payments/checkout-api/configmap.yaml\n+++ b/payments/checkout-api/configmap.yaml\n@@ -6,4 +6,4 @@ metadata:\n data:\n   LOG_LEVEL: info\n-  DB_HOST: ledger-db\n+  DB_HOST: ledger-postgres\n   DB_PORT: \"5432\"",
    history: [step(80, "", "queued", "장애에서 수정안 만들기", "admin"), step(79, "queued", "writing"), step(77, "writing", "checking"), step(74, "checking", "ready", "dry-run 통과")],
    actions: [
      { id: "act_fix_pr", value: "d3m0chk00002", label: "PR 올리기", style: "primary" },
      { id: "act_fix_discard", value: "d3m0chk00002", label: "버리기" },
    ],
    report: {
      subject: "Deployment payments/checkout-api", category: "config", frames: [],
      evidence: [
        { source: "loki__error_summary", summary: "could not translate host name \"ledger-db\" 1,204번 (지난 1시간)", at: "10:41" },
        { source: "k8s__get_services", summary: "payments 네임스페이스에 ledger-db 서비스가 없고 ledger-postgres 가 있음", at: "10:42" },
      ],
      checks: [
      { name: "렌더 · 서버 dry-run", detail: "Argo CD 로 매니페스트를 그려 클러스터에 넣지 않고 검사", result: "pass" },
      { name: "저장소 CI", detail: "kustomize build, kubeconform", result: "pass" },
    ],
      verify: { query: "sum(increase(kube_pod_container_status_restarts_total{namespace=\"payments\",pod=~\"checkout-api-.*\"}[10m]))", op: "<", threshold: 1, window: "15m", waitMinutes: 25 },
    },
    createdAt: at(80), updatedAt: at(74), channel: "demo", channelName: "payments 알림",
  };

  const reco: Fix = {
    ...base, id: "d3m0reco0003", state: "not_improved", label: "반영했지만 나아지지 않음", pr: 121,
    title: "recommendation 준비 확인 시간 늘리기",
    reason: "배포가 ProgressDeadlineExceeded 로 멈췄습니다. 새 Pod 의 readiness 확인이 계속 실패합니다.",
    hypothesis: "시작이 느려 준비 확인 initialDelaySeconds 5초가 짧다",
    path: "shop/recommendation/deployment.yaml", branch: "fix/d3m0reco0003",
    targets: [{ kind: "Deployment", namespace: "shop", name: "recommendation" }],
    changes: ["Deployment shop/recommendation · readinessProbe.initialDelaySeconds 5 → 30"],
    impact: ["Pod 가 하나씩 다시 뜹니다"],
    diff: "--- a/shop/recommendation/deployment.yaml\n+++ b/shop/recommendation/deployment.yaml\n@@ -31,5 +31,5 @@ spec:\n           readinessProbe:\n             httpGet: { path: /ready, port: 8080 }\n-            initialDelaySeconds: 5\n+            initialDelaySeconds: 30\n             periodSeconds: 10",
    history: [
      step(300, "", "queued", "장애에서 수정안 만들기", "admin"), step(296, "checking", "ready", "dry-run 통과"), step(290, "ready", "pr_open", "PR 올리기", "admin"),
      step(260, "pr_open", "merged", "병합", "lee"), step(250, "merged", "deploying"), step(246, "deploying", "rolling_out"), step(240, "rolling_out", "verifying"),
      step(60, "verifying", "analyzing", "15분 동안 최댓값 3 (기준 < 1)"), step(58, "analyzing", "not_improved"),
    ],
    retro: {
      cause: "hypothesis_wrong", causeLabel: "원인 가설이 틀림",
      summary: "기다리는 시간을 30초로 늘렸지만 준비 확인은 여전히 `503` 을 받습니다. 시작이 느린 것이 아니라 `/ready` 가 검색 색인을 찾지 못합니다.",
      evidence: [
        { source: "event", summary: "Readiness probe failed: HTTP probe failed with statuscode: 503 (반영 뒤 3시간 동안 212회)" },
        { source: "log", summary: "index \"products-v2\" not found (Pod 시작 40초 뒤부터 반복)" },
        { source: "change", summary: "같은 날 ConfigMap recommendation-config 의 INDEX_NAME 이 products → products-v2 로 바뀜" },
      ],
      recommend: "undo", recommendLabel: "지금 변경을 물리고 다르게 고치기",
      nextHypothesis: "ConfigMap 의 INDEX_NAME 이 아직 만들지 않은 색인을 가리킨다",
      before: "준비 실패 시간당 70회", after: "준비 실패 시간당 71회", canRework: true, reworkLeft: 1,
    },
    actions: [
      { id: "act_fix_reverify", value: "d3m0reco0003", label: "다시 확인", style: "primary", confirm: { title: "다시 확인", text: "지금 자료로 반영 결과를 다시 봅니다. 기준을 지키면 ‘나아짐’ 으로 바뀝니다. 저장소는 바꾸지 않습니다.", ok: "다시 확인" } },
      { id: "act_fix_rework", value: "d3m0reco0003", label: "다시 고치기" },
      { id: "act_fix_revert", value: "d3m0reco0003", label: "되돌리기", style: "danger" },
      { id: "act_fix_discard", value: "d3m0reco0003", label: "그대로 두기" },
    ],
    report: {
      subject: "Deployment shop/recommendation", category: "config", frames: [],
      evidence: [
        { source: "k8s__get_events", summary: "Readiness probe failed 시간당 70회, ProgressDeadlineExceeded", at: "06:03" },
        { source: "k8s__get_pod_status", summary: "새 Pod 가 40초 뒤 Running 이지만 Ready 가 되지 않음", at: "06:04" },
      ],
      checks: [
      { name: "렌더 · 서버 dry-run", detail: "Argo CD 로 매니페스트를 그려 클러스터에 넣지 않고 검사", result: "pass" },
      { name: "저장소 CI", detail: "kustomize build, kubeconform", result: "pass" },
    ],
      verify: { query: "sum(increase(kube_pod_container_status_restarts_total{namespace=\"shop\",pod=~\"recommendation-.*\"}[10m]))", op: "<", threshold: 1, window: "15m", waitMinutes: 25,
        from: at(240), before: "15분 동안 최댓값 4 (기준 < 1)", after: "15분 동안 최댓값 3 (기준 < 1)" },
    },
    createdAt: at(300), updatedAt: at(58), channel: "demo", channelName: "shop 알림",
  };

  const grafana: Fix = {
    ...base, id: "d3m0graf0004", state: "verified", label: "반영 확인 · 나아짐", terminal: true, pr: 117, createdBy: "Slack 사용자", createdVia: "slack",
    title: "grafana 대시보드 ConfigMap 이름 고치기",
    reason: "grafana 가 대시보드 볼륨을 붙이지 못해 ContainerCreating 에 머물렀습니다.",
    path: "monitoring/grafana/values.yaml", branch: "fix/d3m0graf0004",
    targets: [{ kind: "Deployment", namespace: "monitoring", name: "grafana" }],
    changes: ["Deployment monitoring/grafana · volumes.dashboards.configMap.name grafana-dashboard → grafana-dashboards"],
    impact: ["Pod 가 다시 뜹니다"],
    history: [step(2900, "", "queued", "Slack 에서 수정안 만들기"), step(2880, "ready", "pr_open", "PR 올리기"), step(2820, "pr_open", "merged", "병합", "kim"), step(2760, "rolling_out", "verifying"), step(2700, "verifying", "verified", "30분 동안 최댓값 0 (기준 < 1)")],
    report: {
      subject: "Deployment monitoring/grafana", category: "config", frames: [],
      evidence: [{ source: "k8s__get_events", summary: "configmap \"grafana-dashboard\" not found 로 볼륨을 붙이지 못함", at: "어제 14:20" }],
      checks: [
      { name: "렌더 · 서버 dry-run", detail: "Argo CD 로 매니페스트를 그려 클러스터에 넣지 않고 검사", result: "pass" },
      { name: "저장소 CI", detail: "kustomize build, kubeconform", result: "pass" },
    ],
      verify: { query: "sum(kube_pod_container_status_waiting_reason{namespace=\"monitoring\",pod=~\"grafana-.*\"})", op: "<", threshold: 1, window: "30m", waitMinutes: 30,
        from: at(2760), before: "30분 동안 최댓값 1 (기준 < 1)", after: "30분 동안 최댓값 0 (기준 < 1)" },
    },
    createdAt: at(2900), updatedAt: at(2700), channel: "demo", channelName: "monitoring 알림",
  };

  const reviews: Record<string, FixReview> = {
    [prometheus.id]: {
      review: {
        repo: REPO, number: 128, headSha: "9f2c4e1a7b3d", readAt: at(1),
        files: [{
          path: "monitoring/prometheus/values.yaml", status: "modified", additions: 2, deletions: 2,
          patch: "@@ -16,8 +16,8 @@ prometheus:\n   prometheusSpec:\n     retention: 15d\n     resources:\n       requests:\n-        memory: 1536Mi\n+        memory: 2Gi\n       limits:\n-        memory: 2Gi\n+        memory: 3Gi\n     storageSpec:",
        }],
        threads: [{
          id: "PRRT_demo1", path: "monitoring/prometheus/values.yaml", line: 24, side: "RIGHT", resolved: false, outdated: false,
          comments: [
            { id: 1, author: "lee", body: "보존 기간을 다시 7일로 줄이는 쪽은 어떤가요?\n\n```suggestion\n    retention: 7d\n```", at: at(40), url: "" },
            { id: 2, author: "admin", body: "15일은 분기 보고서에 필요합니다. 한도를 올리는 쪽으로 가겠습니다.", at: at(25), url: "" },
          ],
        }],
        events: [
          { kind: "opened", actor: "kube-chatops", at: at(150), text: "OOMKilled 1회, 직전 최대 사용량이 한도의 98% 입니다." },
          { kind: "committed", actor: "kube-chatops", at: at(150), sha: "9f2c4e1a7b3d", text: "prometheus 메모리 한도 2Gi → 3Gi" },
          { kind: "reviewed", actor: "lee", at: at(40), state: "COMMENTED", text: "" },
          { kind: "commented", actor: "admin", at: at(12), text: "노드 여유는 확인했습니다 (요청 합계 77%)." },
        ],
      },
    },
    [reco.id]: { review: null, reason: "not_linked" },
    [grafana.id]: { review: null, reason: "not_linked" },
  };
  const pulls: Record<string, FixPull> = {
    [prometheus.id]: {
      pull: {
        repo: REPO, number: 128, title: prometheus.title, url: `https://github.com/${REPO}/pull/128`, state: "open", draft: false, author: "kube-chatops",
        reviews: [{ author: "lee", state: "COMMENTED" }],
        checks: [
          { name: "kustomize build", status: "completed", conclusion: "success", url: "" },
          { name: "kubeconform", status: "completed", conclusion: "success", url: "" },
        ],
        readAt: at(1),
      },
    },
  };
  // 데모는 읽기 전용이라 쓰는 칸을 닫아 둔다
  const talks: Record<string, FixTalk> = {
    d3m0chk00002: {
      draft: "demo", open: false, manage: false,
      members: [{ id: "u-kim", name: "kim", by: "admin", at: at(70) }, { id: "u-lee", name: "lee", by: "admin", at: at(70) }],
      comments: [
        { id: 1, line: 6, path: "payments/checkout-api/configmap.yaml", quote: "+  DB_HOST: ledger-postgres", body: "다른 네임스페이스에서도 이 설정을 씁니다. 전체 이름 `ledger-postgres.payments.svc` 로 적는 편이 좋겠습니다.", author: "kim", mine: false, createdAt: at(62), resolved: false },
        { id: 2, parent: 1, body: "지금은 payments 안에서만 읽지만, 옮길 계획이 있으니 전체 이름으로 해 주세요.", author: "lee", mine: false, createdAt: at(55), resolved: false },
        { id: 3, body: "주소를 바꾼 까닭을 주석으로 한 줄 남겨 주세요.", author: "lee", mine: false, createdAt: at(50), resolved: false },
      ],
    },
  };

  return { talks, fixes: [checkout, prometheus, reco, grafana], reviews, pulls };
}
