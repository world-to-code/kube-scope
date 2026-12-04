# KubeScope — Agent Specification (MVP)

> 인클러스터 read-only 수집 에이전트의 구현 명세. 처음 확정한 결정을 적어 둔 문서다.
> 상위 설계는 [SPEC.md](./SPEC.md) · [BACKEND.md](./BACKEND.md) 참고. 언어 **Go**, 단일 클러스터(데이터에 `cluster_id` 시드).
>
> **이 문서는 처음의 설계(MVP)다. 지금 구현과 다른 곳이 있다.** 설치와 설정은 [README.md](./README.md), 수집 필드와 API 는 [docs/api.md](./docs/api.md) 가 기준이다. 달라진 것:
> - **Secret 은 수집하지 않는다.** 아래 표의 `Secret(meta)` 와 달리 agent 의 ClusterRole 에 `secrets` 가 없고 배포 설정(`KUBESCOPE_EXCLUDE_RESOURCES=secrets`)에서도 뺀다. Secret 은 볼 때 `live` 가 사용자의 신원으로 읽는다.
> - 16개 기본 종류 말고도 `KUBESCOPE_EXTRA_RESOURCES` 로 HPA, Gateway API, NetworkPolicy, RBAC, 오퍼레이터 리소스 등을 켜고, 전체 종류 목록(`KUBESCOPE_CATALOG`)과 노드·Pod 사용량(`KUBESCOPE_NODE_METRICS`, `KUBESCOPE_POD_METRICS`)도 보낸다. 라벨·어노테이션·스케줄링 조건 등 수집 필드도 늘었다.
> - 설정은 Helm 값(`excludeNamespaces`, `clusterSize` 프로파일 등)이 아니라 **환경 변수**(`internal/agent/config`)로 받는다. 차트는 `charts/kubescope`(본체에 포함)와 `charts/kubescope-agent`(다른 클러스터용)이고, 값은 `extraEnv.agent` 로 넘긴다.
> - 배포 기본값의 네임스페이스 제외는 `kube-public,kube-node-lease` 다 (`kube-system` 은 본다).
> - 여러 클러스터를 받는다: backend 가 수집 키로 클러스터를 정한다.

**goal:** KubeScope의 인클러스터 Go 에이전트 — 단일 레플리카·read-only Deployment로 16개 K8s 리소스 타입을 클러스터 전역 + 양쪽 Events API로 watch하고, 2-스트림 모델(타입별 하드코딩 화이트리스트로 diff-gate된 ResourceObservation + 네이티브 Event)로 정규화한 뒤, 인증된 gRPC 스트림으로 중앙 백엔드에 전송하되 인메모리 drop-oldest 버퍼 + at-least-once 멱등 전달을 보장하고, 최소권한 RBAC·restricted 파드시큐리티·Prometheus 관측성·clusterSize 프로파일을 갖춘 Helm 차트로 배포한다.

---

## 1. 수집 범위 (Collection Scope)

- **토폴로지**: 단일 replica Deployment, PVC 없음. API 레벨 watch이므로 **DaemonSet 아님**.
- **Informer**: client-go SharedInformerFactory, **클러스터 전역** watch.
- **네임스페이스 필터**: Helm `excludeNamespaces` (기본 `kube-system, kube-public, kube-node-lease`). cluster-scoped 리소스(Node/PV)는 필터와 무관하게 항상 포함.
- **resyncPeriod**: 기본 10분 (Helm `informer.resyncPeriodMinutes`). diff-gate 덕분에 변화 없는 resync는 observation 0건 → egress 비용 없음.

### 16개 리소스 타입 + 양쪽 Events API
| 그룹 | 타입 |
|------|------|
| workloads | Deployment, ReplicaSet, StatefulSet, DaemonSet, Pod, Job, CronJob |
| networking | Service, Endpoints/EndpointSlice, Ingress |
| config | ConfigMap(meta), Secret(meta) |
| storage | PVC, PV |
| node | Node |
| events | `events.k8s.io/v1` **및** core `v1.Event` (둘 다) |

---

## 2. 2-스트림 정규화 (Two-Stream Normalization)

informer/event → 두 종류 레코드. 백엔드는 `cluster_id`(기본 `default`) 태깅.

### Stream 1 — ResourceObservation (리소스 상태)
- **Hybrid emit**: `OnAdd`/`OnDelete`는 항상 emit, `OnUpdate`는 **diff-gate**(화이트리스트 필드 변경 시에만).
- annotation/label churn, managedFields, resourceVersion-only/resync 업데이트는 **emit 안 함**.
- **idempotency key** = `resource_uid + resourceVersion`.
- `DerivedStatus` 산출(BACKEND.md §4.2): Pod waiting reason ∈ {CrashLoopBackOff, ImagePullBackOff, CreateContainerConfigError} → `error`; lastState OOMKilled → `error/degraded`; Pending+FailedScheduling → `pending`.

### Stream 2 — RuntimeEvent (네이티브 K8s Event)
- **B + upsert**: 유니크 Event당 **1 레코드**. idempotency key = `event_uid`.
- `OnAdd`와 `OnUpdate`(count bump) 모두 같은 키 → 백엔드 in-place upsert. `count`/`lastTimestamp`는 가변 필드로 재발 빈도 반영 (`kubectl get events` 집계 의미).
- Normalizer가 두 Event 스키마를 단일 형태로 매핑: core `involvedObject` ↔ events.k8s.io `regarding`/`related`.

### 통합 레코드 필드 (전송 단위)
`cluster_id, resource_uid, kind, namespace, name, event_type(Created|Updated|Deleted|EventLogged), timestamp, status_json(또는 event 필드), snapshot(bool), idempotency_key`

---

## 3. diff-gate 화이트리스트 (status_json)

- **방식 B + 크기 상한**: 타입별 화이트리스트 필드만 저장, 직렬화 status가 **~8KB 초과 시 절단 + 플래그**.
- **바이너리 하드코딩** (Helm 설정 불가) — 화이트리스트 = diff 면 = 코드. 노출하면 fragile.

| 리소스 | 관심 필드 |
|--------|-----------|
| Pod | `status.phase`, `conditions[type,status]`, `containerStatuses[].state`(+`lastState.terminated.reason/exitCode`), `.ready`, `.restartCount`, `status.podIP`, `spec.nodeName`, `ownerReferences` |
| Deployment | `status.replicas/availableReplicas/readyReplicas/updatedReplicas`, `conditions`, `spec.replicas` |
| ReplicaSet | `status.replicas/availableReplicas/readyReplicas`, `spec.replicas`, `ownerReferences` |
| StatefulSet | `status.replicas/readyReplicas/currentReplicas`, `spec.replicas` |
| DaemonSet | `status.desiredNumberScheduled/numberReady/numberAvailable` |
| Service | `spec.type`, `spec.selector`, `spec.clusterIP` |
| Endpoints/EndpointSlice | ready/notReady 주소 수 (derived) |
| Ingress | `spec.rules`(host/path→service), `status.loadBalancer.ingress` |
| ConfigMap | metadata + data **키 이름만** (값 절대 X) |
| Secret | metadata만 (`type` 포함, data/stringData 절대 X) |
| PVC | `status.phase`, `spec.storageClassName`, `spec.volumeName` |
| PV | `status.phase`, `spec.storageClassName`, `spec.claimRef` |
| Node | `status.conditions`(Ready/MemoryPressure/DiskPressure/PIDPressure), `status.allocatable`, `spec.unschedulable` |
| Job | `status.active/succeeded/failed`, `conditions` |
| CronJob | `status.lastScheduleTime`, `status.active` |

> **보안 마지노선**: Secret `.data`/`.stringData`는 정규화 단계에서 즉시 드롭. ConfigMap은 키 이름까지만.

---

## 4. 시작 스냅샷 (Startup)

- List-then-Watch (타입별). 초기 List는 `snapshot=true` 배치로 전송 → 백엔드가 point-in-time 전체상태로 인식 + 다운타임 중 삭제된 리소스 reconcile.
- owner→dependent 순서를 존중하도록 시퀀싱.
- **시작 모드 flush 오버라이드**: 초기 스냅샷은 `max(5s, 500)` 게이트 무시하고 즉시 flush → UI 빠르게 채움.

---

## 5. 버퍼 & 백압 (Buffer / Backpressure)

- **인메모리 ring buffer** (디스크 WAL 없음, 크로스-재시작 내구성은 v2).
- **drop-oldest**: 가득 차면 오래된 레코드 드롭, `dropped_records_total` 메트릭 노출. informer는 **절대 블록 안 함**.
- 근거: 백엔드 재연결 시 informer가 현재 상태를 재구성하므로 oldest 드롭이 least-harmful.
- **수용된 한계**: 백엔드 장애 중 버퍼 오버플로로 잃은 **이벤트는 진짜 손실**(K8s 이벤트는 휘발성, resync로 복구 불가). observation은 자가복구. MVP에서 수용.
- 크기는 clusterSize 프로파일(§9)로 결정, `buffer.maxRecords`로 오버라이드.

---

## 6. 전송 (Transport)

- **gRPC 서버 스트리밍**: 장수명 연결로 배치 전송, 백압 시그널 지원. 백엔드는 REST/GraphQL 쿼리 API와 **별도 포트**로 gRPC ingest 서버 노출.
- **단일 스트림 다중화**: observation + event를 discriminator(record type) 필드로 한 스트림에 (연결 1개).
- **flush 트리거**: `max(5s 경과, 500 records, ~2MB 직렬화)` 중 먼저 도달. gRPC MaxRecv/SendMsgSize는 **8MB**로 상향(헤드룸).
- **at-least-once + 멱등**: 에이전트가 idempotency key 부착, 백엔드가 멱등 upsert. dedup은 query 시점이 아니라 ingest 시점.
- **인증**: 정적 API 키(Helm Secret의 bearer 토큰). 인클러스터/외부 백엔드 모두 동작(배포 위치에 안 묶임), 회전 가능.
- **TLS**: 기본 on(권장). 둘 다 신뢰 사설망 인클러스터면 Helm `backend.tls.enabled=false`로 off 가능. mTLS는 v2 opt-in.

### 재연결
- 지수 백오프 + jitter, 초기 1s → 상한 30s.
- **핵심**: informer는 kube-apiserver에 연결(인클러스터 항상 도달) — 백엔드 gRPC와 **별개 연결**. 백엔드 장애 중에도 informer 캐시는 최신.
- 재연결 시: **현재 informer 캐시에서 fresh `snapshot=true` 먼저 재전송**(백엔드 reconcile) → 그 후 증분 재개. stale 버퍼 델타를 현재상태의 source of truth로 맹목 replay 안 함.

---

## 7. 라이프사이클 (Lifecycle)

- **Graceful shutdown**: SIGTERM → preStop/시그널 핸들러가 `terminationGracePeriodSeconds`(30s) 내 최종 flush 시도(~25s) 후 종료. 실패 시 버퍼 손실 수용(§5 한계와 동일).
- **HA**: 단일 replica. 팟 사망/재시작 시 수집 공백 수용 — 재시작 후 resync로 상태 복구, 공백 구간 이벤트만 손실. leader-election standby는 v2.

---

## 8. RBAC & 파드 시큐리티

- **단일 read-only ClusterRole** + ClusterRoleBinding + 전용 ServiceAccount.
- 16개 타입에 **`get/list/watch`만** 명시 열거(와일드카드 금지, 최소권한). 새 타입 추가 = Helm upgrade(감사 가능성 우선).
- **Pod Security: restricted** — `runAsNonRoot: true`, `readOnlyRootFilesystem: true`, capabilities `drop: [ALL]`, `seccompProfile: RuntimeDefault`.

---

## 9. 풋프린트 & clusterSize 프로파일

| 프로파일 | requests | limits | buffer | flush |
|----------|----------|--------|--------|-------|
| `small` (기본) | cpu 100m / mem 256Mi | cpu 500m / mem 512Mi | 10,000 records | max(5s, 500) |
| `medium` | cpu 250m / mem 512Mi | cpu 1 / mem 1Gi | 50,000 records | max(5s, 500) |
| `large` | cpu 500m / mem 1Gi | cpu 2 / mem 2Gi | 200,000 records | max(5s, 1000) |

모두 Helm 개별 노브로 오버라이드 가능.

---

## 10. 자기 관측성 (Self-Observability)

- **Probes**: liveness `/healthz`(프로세스 alive, deadlock 아님), readiness `/readyz`(informers synced AND gRPC ingest 스트림 연결).
- **Metrics**: Prometheus `/metrics` — `observations_produced_total`, `events_produced_total`, `flush_batches_sent_total`, `flush_failures_total`, `buffer_utilization_pct`, `dropped_records_total`(+ informer sync 상태 게이지).
- **Logging**: 구조화 JSON, Helm `logLevel`(기본 `info`, `debug` 트러블슈팅).

---

## 11. Helm values 표면 (전체)

| Knob | Default |
|------|---------|
| `clusterSize` | `small` |
| `excludeNamespaces` | `[kube-system, kube-public, kube-node-lease]` |
| `backend.address` | *(required)* gRPC host:port |
| `backend.apiKey` | *(required, from Secret)* |
| `backend.tls.enabled` | `true` |
| `resources.requests` / `limits` | 프로파일별, 오버라이드 |
| `image.repository` / `tag` | — |
| `flush.intervalSeconds` | 프로파일별 (5) |
| `flush.maxRecords` | 프로파일별 (500/1000) |
| `buffer.maxRecords` | 프로파일별, 오버라이드 |
| `informer.resyncPeriodMinutes` | `10` |
| `logLevel` | `info` |
| `podLabels` / `podAnnotations` | `{}` |
| `nodeSelector` / `tolerations` / `affinity` | `{}` |
| `priorityClassName` | `""` |

---

## 12. 구현 체크리스트 (AGENT.md → 코드)
- [ ] proto 정의: ingest gRPC service + record(discriminator) 메시지
- [ ] SharedInformerFactory 16타입 등록 + excludeNamespaces 필터
- [ ] Normalizer: 두 Event 스키마 → RuntimeEvent, informer obj → ResourceObservation
- [ ] diff-gate + 하드코딩 화이트리스트 + 8KB 캡
- [ ] ring buffer + drop-oldest + 메트릭
- [ ] gRPC 클라이언트: 스트리밍, flush 트리거, 백오프 재연결, snapshot 재전송
- [ ] 정적 API 키 + 선택 TLS
- [ ] probes / `/metrics` / 구조화 로그
- [ ] graceful shutdown 핸들러
- [ ] Helm chart: Deployment, ClusterRole/Binding, SA, Secret, values(§11), clusterSize 프로파일, restricted securityContext

---

## 13. 명시적 비범위 (v2+)
디스크 WAL/크로스-재시작 내구성 · leader-election HA · mTLS · 멀티 클러스터 · 노드/eBPF 레벨 수집 · OTel/ArgoCD 등 추가 Collector 플러그인.
