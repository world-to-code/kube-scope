# KubeScope — Backend Design

> 결정 반영: **Helm 인클러스터 에이전트 + 중앙 백엔드**, **단일 클러스터부터**(데이터 모델엔 `cluster_id` 시드), 언어 **Go 권장**(Rust 대안 매핑 포함).
> 프론트엔드가 이미 소비하는 계약(`events / graph / snapshots / incidents / namespaces`)을 백엔드가 그대로 내려준다 — 목업→실데이터 교체가 매끄럽도록.
>
> **이 문서는 처음의 설계다. 지금 구현과 다른 곳이 있다.** 지금의 API 는 [docs/api.md](./docs/api.md), 부품과 권한은 [README.md](./README.md) 가 기준이다. 달라진 것:
> - **Secret 은 watch 하지도 저장하지도 않는다** (아래의 "Secret(메타만)" 과 다르다). ConfigMap 은 키 이름만 남긴다. 값은 볼 때 `live` 가 사용자의 쿠버네티스 신원으로 읽는다.
> - 부품이 늘었다: 조회와 수집의 `backend` 말고, 사용자 신원으로 읽고 바꾸는 `live`, 권한에 맞춰 RoleBinding 을 만드는 `binder` 가 따로 있다. 로그인(자체, OIDC), 세밀한 권한, 감사 기록, 채널, MCP 가 더해졌다.
> - API 는 `/api/v1` 아래의 `resources`, `graph`, `events`, `changes`, `timeline`, `rollouts`, `story`, `incidents` 등이다. 아래에 적힌 계약 이름과 다르다.

---

## 0. 설계를 가르는 사실 (왜 이 구조인가)

1. **Kubernetes Event는 휘발성**이다(apiserver `--event-ttl` 기본 1h). 과거 시점을 보려면 **장애 순간에 항상 켜진 수집기**가 영구 저장해야 한다 → 인클러스터 에이전트 필수, Lens식 불가.
2. **Event만으론 에러를 다 못 잡는다.** 진짜 신호는 리소스 `status`에 있다 → Event API + Informer(status 포함)를 **둘 다** 수집.
3. **Time Travel = 이벤트 소싱**이다. 임의 시각 t의 상태를 재구성하려면 관측(observation)을 append-only로 쌓고 t까지 리플레이한다.
4. **Secret/ConfigMap의 `.data`는 절대 수집·저장하지 않는다** (OSS 신뢰의 마지노선).

---

## 1. 토폴로지

```text
  ┌─────────────────────── Kubernetes Cluster ───────────────────────┐
  │                                                                   │
  │   kube-apiserver ──watch/list──┐                                  │
  │     (Events + Resources)       │                                  │
  │                                ▼                                  │
  │                    ┌───────────────────────┐                      │
  │                    │  KubeScope Agent       │  (Deployment, 1~N    │
  │                    │  - Informers (status)  │   replica + leader   │
  │                    │  - Event watcher       │   election)          │
  │                    │  - Normalizer          │   read-only SA       │
  │                    │  - Buffer/backpressure │                      │
  │                    └───────────┬───────────┘                      │
  └────────────────────────────────┼─────────────────────────────────┘
                                    │ gRPC/HTTP (mTLS or token), at-least-once
                                    ▼
                    ┌───────────────────────────────┐
                    │  KubeScope Backend            │
                    │  ┌─────────┐  ┌─────────────┐ │
                    │  │ Ingest  │→ │ Event store │ │  PostgreSQL (v1)
                    │  └─────────┘  └─────────────┘ │  → ClickHouse (확장)
                    │  ┌─────────────────────────┐  │
                    │  │ State / Graph / Incident │  │  (read models)
                    │  │ / Causal-chain builders  │  │
                    │  └─────────────────────────┘  │
                    │  REST/GraphQL + SSE/WS API     │
                    └───────────────┬───────────────┘
                                    ▼
                          React + Lovable UI
```

- **단일 클러스터 v1**: 에이전트 1개 → 백엔드 1개. 백엔드는 클러스터 밖(별도 네임스페이스/외부 VM/별도 클러스터) 어디든.
- **에이전트리스 라이브 모드**(부가): 백엔드가 kubeconfig로 직접 watch — 이력 없음 명시, 데모/체험용.

---

## 2. 컴포넌트

### 2.1 Agent (인클러스터, 항상 켜짐)
책임: 관측 → 정규화 → 안정적 전송. **상태(state)는 백엔드가 갖고 에이전트는 얇게.**

- **Informers**: Deployment, ReplicaSet, StatefulSet, DaemonSet, Pod, Service, Endpoints/EndpointSlice, Ingress, ConfigMap(메타만), Secret(메타만), PVC, PV, Node, Job/CronJob, Event.
- **Event watcher**: `events.k8s.io/v1` + core `v1.Event`.
- **Normalizer**: 위 둘을 `RuntimeEvent` + `ResourceObservation`으로 변환(§4).
- **Buffer**: 디스크 백업 큐(WAL) + 배치 전송 + 백프레셔. 백엔드 다운 시 유실 최소화(at-least-once, `event.id`로 멱등).
- **토폴로지**: **단일 Deployment + leader election**(HA 시 1 active). API 레벨 watch라 **DaemonSet 아님**(노드/eBPF 레벨은 v2+).
- **footprint**: 리소스 요청 ~50m CPU / 64–128Mi. 대형 클러스터는 informer 메모리 주의(label/namespace 필터로 스코프 축소 옵션).

### 2.2 Backend (Ingest + Query)
- **Ingest**: 에이전트 스트림 수신 → append-only 저장, 멱등 업서트.
- **Read-model builders**(이벤트 소싱 투영):
  - **State builder**: 관측 → 리소스별 status 타임라인.
  - **Graph builder**: ownerReference + spec 참조 → 관계 엣지(유효구간 포함).
  - **Incident builder**: 연속/연관 에러 이벤트를 incident로 묶음(§6.3).
  - **Causal-chain builder**: 엣지+시간 인접으로 원인 사슬 추론(§6.4).
- **API**: REST(v1) + 추후 GraphQL(그래프 탐색), 실시간은 SSE/WebSocket.

### 2.3 Storage
- **v1: PostgreSQL** — append-only 이벤트/관측 + 투영 테이블. 단순·충분.
- **확장: ClickHouse** — 이벤트량 폭증 시 시계열/집계 최적화. 인터페이스 뒤에 숨겨 교체 가능하게.

---

## 3. RBAC & 보안 (OSS 신뢰의 핵심)

- **read-only ClusterRole**: 위 리소스에 `get/list/watch`만. `create/update/delete` 없음.
- **Secret 취급**: `secrets`를 watch하되 **정규화 단계에서 `.data`/`.stringData`를 즉시 드롭**. 저장되는 건 name/namespace/uid/ownerRef/타입뿐. (가능하면 `metadata.managedFields`도 제거.)
- **ConfigMap**: 기본은 메타만. `.data` 수집은 **opt-in 플래그**(기본 off).
- **에이전트→백엔드 인증**: mTLS 또는 부트스트랩 토큰. 클러스터당 토큰 → `cluster_id` 매핑.
- **PII/민감 메시지**: 이벤트 message 정규식 스크럽 옵션(토큰/이메일 마스킹).
- 크레덴셜이 중앙에 안 모인다(에이전트 모델의 보안 이점). 에이전트리스 모드만 kubeconfig 보관 → 그 모드는 명시적 경고.

---

## 4. 정규 데이터 모델

수집은 **두 스트림**이다. (idea.txt의 단일 `RuntimeEvent`를 확장 — 상태 재구성을 위해 관측을 분리.)

### 4.1 RuntimeEvent — "무슨 일이 일어났나" (point-in-time)
```go
type RuntimeEvent struct {
    ID         string            // 멱등 키: hash(cluster, source, srcId)
    ClusterID  string            // v1은 "default"; 멀티클러스터 시드
    Timestamp  time.Time         // 발생 시각 (event.eventTime/lastTimestamp)
    ObservedAt time.Time         // 에이전트 수신 시각
    Source     string            // kubernetes | opentelemetry | argocd ...
    Type       string            // LIFECYCLE | STATE_CHANGE | WARNING | TRACE
    ObjectKind string            // Pod | Deployment | ...
    ObjectName string
    Namespace  string
    UID        string            // 대상 리소스 UID (관계 키)
    ParentID   string            // 직속 ownerReference UID
    Reason     string            // OOMKilled | ImagePullBackOff | FailedScheduling
    Message    string
    Severity   string            // INFO | WARN | ERROR
    Count      int               // 집계 이벤트 횟수
    Metadata   map[string]any    // exitCode, restartCount, image, node ...
}
```
프론트의 `events.json`과 1:1. (소스가 OTel/ArgoCD여도 동일 형태 → 플러그인 수집기 그대로.)

### 4.2 ResourceObservation — "그 순간 리소스가 어땠나" (state, 내부용)
```go
type ResourceObservation struct {
    ClusterID       string
    UID             string
    Kind, Namespace, Name string
    ObservedAt      time.Time
    ResourceVersion string
    DerivedStatus   string         // healthy|degraded|error|pending|terminating|gone
    StatusReason    string         // 왜 그 상태인지 (CrashLoopBackOff ...)
    OwnerUIDs       []string       // ownerReferences
    RefUIDs         []EdgeRef      // {uid, type: mounts|selects|routesTo|runsOn}
    Deleted         bool
    StatusJSON      json.RawMessage // 필요한 status 필드만 (Secret data 제외)
}
```
- `DerivedStatus` 산출 규칙(에러 최적 수집의 핵심):
  - Pod: `containerStatuses[].state.waiting.reason ∈ {CrashLoopBackOff, ImagePullBackOff, CreateContainerConfigError}` → **error**; `lastState.terminated.reason=OOMKilled` 누적 → **error/degraded**; `Pending`+`FailedScheduling` → **pending**; 모두 Ready → **healthy**.
  - Deployment/RS: `status.availableReplicas < desired` → **degraded**, 0 → **error**.
  - Service: ready endpoints < desired → **degraded**.
  - Ingress: 백엔드 unavailable(이벤트/엔드포인트로 추론) → **error**.

---

## 5. 저장 스키마 (PostgreSQL v1)

```sql
-- append-only: 무슨 일이 일어났나
CREATE TABLE runtime_event (
  id           TEXT PRIMARY KEY,
  cluster_id   TEXT NOT NULL DEFAULT 'default',
  ts           TIMESTAMPTZ NOT NULL,
  observed_at  TIMESTAMPTZ NOT NULL,
  source       TEXT, type TEXT, severity TEXT,
  object_kind  TEXT, object_name TEXT, namespace TEXT,
  uid          TEXT, parent_id TEXT, reason TEXT, message TEXT,
  count        INT DEFAULT 1,
  metadata     JSONB
);
CREATE INDEX ON runtime_event (cluster_id, ts);
CREATE INDEX ON runtime_event (uid, ts);
CREATE INDEX ON runtime_event (namespace, severity, ts);

-- append-only: 리소스 상태 관측 (시간 재구성의 원천)
CREATE TABLE resource_observation (
  cluster_id   TEXT NOT NULL DEFAULT 'default',
  uid          TEXT NOT NULL,
  observed_at  TIMESTAMPTZ NOT NULL,
  kind TEXT, namespace TEXT, name TEXT,
  derived_status TEXT, status_reason TEXT,
  owner_uids   TEXT[], ref_uids JSONB,
  deleted      BOOLEAN DEFAULT FALSE,
  status_json  JSONB,
  PRIMARY KEY (uid, observed_at)
);
CREATE INDEX ON resource_observation (cluster_id, namespace, observed_at);

-- 투영(파생): 장애 묶음
CREATE TABLE incident (
  id TEXT PRIMARY KEY, cluster_id TEXT, namespace TEXT, app TEXT,
  type TEXT, severity TEXT, root_uid TEXT,
  starts_at TIMESTAMPTZ, resolved_at TIMESTAMPTZ NULL, summary TEXT
);
```
- **Retention**: 설정값(기본 7~30일). `ts` 파티셔닝 + TTL 잡으로 정리.
- 투영 테이블은 언제든 원천(event+observation)에서 재생성 가능(이벤트 소싱의 이점).

---

## 6. 핵심 로직

### 6.1 상태 재구성 (Time Travel)
"네임스페이스 N의 시각 t 상태" =
```
각 uid에 대해: observed_at ≤ t 인 마지막 관측을 취함.
그 관측이 deleted=true 이고 t 이후면 'gone'. 아니면 derived_status 사용.
```
- 빠른 스크럽을 위해 **주기적 머티리얼라이즈드 스냅샷**(예: 1분 간격) + 델타 리플레이. 프론트 `snapshots.json`은 이 결과를 프레임으로 내려준 것.

### 6.2 그래프 (시점 t)
```
노드 = t에 살아있는 관측 리소스.
엣지 = 각 노드의 ref_uids/owner_uids 중, 양끝이 t에 살아있는 것.
       (엣지는 유효구간을 가짐: 관측에 나타난 동안만 valid)
```
→ 프론트 `graph.json` 형태로 직렬화. 스케일 대응(Unhealthy-only, ns 클러스터링)은 **쿼리 파라미터**로(`?status=unhealthy&namespace=prod`).

### 6.3 Incident 빌더
- 같은 리소스(또는 owner 체인)의 연속 WARN/ERROR를 **시간 갭(예: 5분) 내**로 묶어 하나의 incident로.
- type = 대표 reason(OOMKilled/ImagePullBackOff/...). `resolved_at` = 해당 리소스가 healthy로 복귀한 시각(없으면 진행 중).
- 프론트 `incidents.json` / `namespaces.json` 집계로 제공.

### 6.4 Causal-chain 빌더 (차별점)
선택한 에러에서 원인 사슬 역추적:
```
Ingress(503) --routesTo--> Service(endpoints↓) --selects--> Pod(CrashLoop)
   --owns(rev)--> ReplicaSet(v2) <-- Deployment rollout(STATE_CHANGE: image v2)
근본원인 = 사슬 끝의 첫 ERROR (ImagePullBackOff @ 09:05)
```
- 규칙 기반: 그래프 엣지(역방향 포함) + 시간 인접(원인은 결과보다 앞섬) + reason 우선순위.
- API: `GET /api/causes?uid=...&at=...` → 정렬된 원인 노드/이벤트 리스트. 프론트 "Trace cause" 버튼이 소비.

---

## 7. API 표면 (프론트 계약과 일치)

```
GET  /api/namespaces                         -> namespaces.json (요약)
GET  /api/incidents?namespace=&open=&type=   -> incidents.json
GET  /api/events?namespace=&from=&to=&severity=&uid=&kind=  -> events.json (페이지네이션)
GET  /api/graph?namespace=&at=&status=       -> graph.json (status=unhealthy 기본 옵션)
GET  /api/state?namespace=&at=               -> 시점 t 노드 상태맵
GET  /api/snapshots?namespace=&from=&to=&step=  -> snapshots.json (Time Travel 프레임)
GET  /api/causes?uid=&at=                     -> 원인 사슬
GET  /api/resources/{uid}                     -> 상세(이벤트+메타+related)
WS   /api/stream?namespace=                    -> 라이브 이벤트(SSE/WebSocket)
```
- 전부 `cluster_id` 쿼리 옵션(기본 default) — 멀티클러스터 시드.
- 응답 shape은 `mock/large/*.json`과 동일하게 유지(프론트 무수정 교체).

---

## 8. 에이전트 ↔ 백엔드 전송
- **프로토콜**: gRPC 스트리밍(권장) 또는 HTTP/2 배치 POST. OTLP 유사 패턴.
- **보장**: at-least-once + `event.id` 멱등 업서트 → 중복 안전.
- **백프레셔**: 백엔드 느리면 에이전트 로컬 WAL에 버퍼, 재연결 시 재전송.
- **압축/배치**: 100~500건/배치, gzip.

---

## 9. 언어/라이브러리 매핑 (Go 권장)

| 역할 | Go (권장) | Rust (대안) |
|------|-----------|-------------|
| K8s 클라이언트/Informer | client-go | kube-rs (`kube`, `k8s-openapi`) |
| Controller/leader election | controller-runtime | kube-runtime |
| 미래 Operator/CRD | kubebuilder / controller-gen | kube-derive (비표준) |
| 전송 | grpc-go / connect-go | tonic |
| 백엔드 API | chi/echo + sqlc, or gqlgen | axum + sqlx |
| DB | pgx (Postgres) | sqlx |

> 아키텍처는 동일. **Operator(v3) 경로 때문에 Go가 유리**. Rust는 footprint/팀선호가 결정적일 때만.
> (idea.txt의 `Collector` 인터페이스는 Go `type Collector interface { Source() string; Collect(ctx) <-chan RuntimeEvent }` 로 그대로 이식.)

---

## 10. Helm 차트 구조 (배포)
```
charts/kubescope/
  Chart.yaml
  values.yaml          # backend endpoint, retention, namespace 필터, configmap.data on/off
  templates/
    agent-deployment.yaml      # 인클러스터 에이전트
    agent-rbac.yaml            # read-only ClusterRole + SA + Binding
    backend-deployment.yaml    # (선택) 같은 클러스터 백엔드
    backend-service.yaml
    postgres.yaml              # 또는 외부 DB 참조
    networkpolicy.yaml
```
- `helm install kubescope ...` 한 줄. 에이전트만 깔고 백엔드는 외부로 빼는 값(value)도 지원.

---

## 11. 로드맵 (백엔드)
- **v1**: 단일 클러스터, K8s 수집기, Postgres, REST + Time Travel + Causal-chain, Helm 차트.
- **v2**: 멀티 클러스터(에이전트 N→백엔드 1, `cluster_id` 라우팅/인증), ClickHouse, OTel/ArgoCD/Prometheus 수집 플러그인, GraphQL.
- **v3**: **Operator + CRD**(`CollectorConfig`, `SourcePlugin`)로 선언적 설정·플러그인 라이프사이클 관리.

---

## 12. 열린 결정
- [ ] 백엔드 배포 위치: 모니터링 대상 클러스터 내부 vs 별도 클러스터/VM (기본: 내부 별도 namespace)
- [ ] 인증 방식: mTLS vs 부트스트랩 토큰 (기본: 토큰, mTLS 옵션)
- [ ] Retention 기본값(7d?) 및 ClickHouse 전환 임계 이벤트량
- [ ] Informer 스코프: 전체 vs namespace/label 필터(대형 클러스터 메모리)
- [ ] 에이전트리스 라이브 모드 v1 포함 여부
- [ ] `status_json`에 보존할 필드 화이트리스트(저장 용량 vs 디테일)
