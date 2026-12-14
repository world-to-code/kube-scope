# KubeScope — Kubernetes Runtime Explorer

> "장애가 **왜** 이렇게 됐는지"를 시간축 + 리소스 관계로 한 화면에서 탐색하는 운영 탐색기(Operational Explorer).
> Jaeger(트레이스) · Temporal(워크플로우) · Git Timeline(이력)의 감각을 Kubernetes 운영에 가져온다.
>
> **이 문서는 처음의 제품 구상이다.** 지금 있는 기능과 화면, 설치 방법은 [README.md](../../README.md) 를 본다. 여기 적힌 것 가운데 만들지 않았거나 다르게 만든 것이 있고(예: Secret 은 수집하지 않아 관계 그래프에 없다), 여기 없는 것(로그인과 권한, 실시간 조회와 변경, 장애, 보안, 채널, MCP)이 더해졌다.

---

## 1. 제품 정의

### 1.1 한 문장 정의
Kubernetes의 모든 변화(Event, 상태 전이, 리소스 관계)를 **하나의 통일된 이벤트 스트림**으로 모아, **Timeline · Relationship Graph · Time Travel**로 보여주는 운영 탐색기.

### 1.2 해결하는 문제
지금은 장애 하나를 분석하려면 아래를 전부 따로 본다:
```
kubectl describe / get events / logs / rollout / top / get rs / get deployment / get ingress
```
→ 맥락이 흩어져 있고, "시간 순서"와 "리소스 인과관계"가 머릿속에서만 재구성된다.

### 1.3 기존 도구와의 차별점
| 도구 | 보여주는 것 | KubeScope가 더하는 것 |
|------|-------------|----------------------|
| Grafana | CPU/Mem/Disk 메트릭 | 메트릭을 **이벤트 타임라인 위에** 배치 |
| Jaeger | 서비스 호출 트레이스 | 트레이스를 **K8s 리소스 그래프와 연결** |
| Temporal | 워크플로우 단계 | Deployment를 **하나의 워크플로우처럼** 시각화 |
| kubectl events | 단발 이벤트 목록 | 이벤트를 **시간·관계·상태**로 구조화 |

핵심 한 줄: **"메트릭/트레이스/로그/워크플로우를 따로 보는 게 아니라, '장애 원인'을 시간축과 리소스 관계로 함께 탐색한다."**

### 1.4 타깃 사용자
- SRE / 플랫폼 엔지니어: 장애 사후분석(postmortem), 온콜 대응
- 백엔드 개발자: 내 서비스 배포가 왜 안 떴는지 추적
- (확장) 오픈소스 K8s 운영자 커뮤니티

---

## 2. 핵심 개념 — 통일 이벤트 모델

모든 데이터 소스를 같은 형태로 정규화하는 것이 이 프로젝트의 심장이다.

### 2.1 RuntimeEvent (정규화된 이벤트)
```java
record RuntimeEvent(
    String   id,           // 고유 ID (소스+원본ID 해시)
    Instant  timestamp,    // 발생 시각
    String   source,       // kubernetes | opentelemetry | argocd | git ...
    String   type,         // STATE_CHANGE | WARNING | LIFECYCLE | TRACE ...
    String   objectKind,   // Deployment | ReplicaSet | Pod | Container | Service ...
    String   objectName,   // resource name
    String   namespace,
    String   uid,          // K8s object UID (관계 추적 키)
    String   parentId,     // 부모 리소스 UID (트리 구성)
    String   reason,       // OOMKilled | ImagePullBackOff | Scheduled ...
    String   message,      // 사람이 읽는 설명
    Severity severity,     // INFO | WARN | ERROR
    Map<String,Object> metadata
)
```

### 2.2 통일이 만드는 효과
Kubernetes Event도, OTel Trace도, ArgoCD Sync도, Git Commit도 **전부 같은 `RuntimeEvent`**가 된다.
→ Timeline/Graph/State 빌더는 소스를 몰라도 동일하게 동작한다.
→ 새 소스 추가 = Collector 하나 구현 (아래 플러그인 구조).

### 2.3 세 가지 파생 뷰 (같은 이벤트에서 생성)
- **Timeline** : 이벤트를 시간순 정렬 → "무슨 일이 순서대로 일어났나"
- **Relationship Graph** : `uid`/`parentId`로 리소스 트리/그래프 구성 → "무엇이 무엇에 연결됐나"
- **State Snapshot** : 특정 시각 t의 클러스터 상태 재구성 → "그때 상태가 어땠나" (Time Travel의 기반)

---

## 3. MVP 범위 (가장 중요)

전체 비전(Collector 11종 + Temporal + Git + Trace)은 v2~v3. **MVP는 Kubernetes 단일 소스로 차별점을 증명**한다.

### 3.1 MVP에 포함 (v1)
- ✅ **Kubernetes Collector 1종** : Watch API + Events API
- ✅ **통일 이벤트 모델** + 저장소(PostgreSQL)
- ✅ **Timeline 뷰** : 네임스페이스/리소스 필터 + 시간순 이벤트
- ✅ **Relationship Graph** : Deployment→RS→Pod→(Container/PVC/ConfigMap/Service) 트리
- ✅ **Time Travel 슬라이더** : 시간 구간 재생 → 상태 변화 애니메이션
- ✅ **리소스 상세 패널** : 클릭 시 해당 리소스의 이벤트 전체 펼침

### 3.2 MVP에서 제외 (나중에)
- ❌ OpenTelemetry / Jaeger 트레이스 연결 (v2)
- ❌ Temporal 워크플로우 (v2)
- ❌ ArgoCD / Helm / Git / GitHub / Harbor / Jenkins (v3)
- ❌ ClickHouse (데이터 커지면 도입)

> MVP의 목표: **"Pod Crash → 원인까지의 인과사슬을 한 화면에서 보여준다"** 를 K8s 데이터만으로 완성.

### 3.3 MVP 성공 기준 (데모 시나리오)
ImagePull 실패로 CrashLoop 난 Deployment를 띄우고:
1. Timeline에서 `Deployment 생성 → RS → Pod → ImagePullBackOff → CrashLoop` 순서가 보인다
2. Pod를 클릭하면 관계 그래프에서 연결된 Service/ConfigMap이 보인다
3. Time Travel 슬라이더로 정상→장애→복구 구간을 재생할 수 있다

---

## 4. 아키텍처

```text
                 +----------------------+
                 | Kubernetes Cluster   |
                 +----------+-----------+
                            |
          +-----------------+------------------+
          |                 |                  |
     Watch API         Event API         Metrics API   (MVP는 Watch + Event)
          |                 |                  |
          +-----------------+------------------+
                            |
                   Collector (plugin)          ← interface Collector { source(); Flux<Event> collect(); }
                            |
                   Event Normalizer            ← 소스별 Event → RuntimeEvent
                            |
       +-----------+--------+--------+----------+
       |           |                 |
 Timeline     Graph Builder     State Builder
  Builder          |                 |
       +-----------+--------+--------+
                            |
                   PostgreSQL (MVP) / ClickHouse (확장)
                            |
                   REST / GraphQL API
                            |
                   React + Lovable UI
```

### 4.1 플러그인 구조 (확장의 핵심)
```java
public interface Collector {
    String source();          // "kubernetes", "opentelemetry", ...
    Flux<RuntimeEvent> collect();  // 정규화된 이벤트 스트림
}
```
새 소스 = 이 인터페이스 1개 구현 + 등록. 파이프라인 나머지는 그대로.

확장 로드맵상의 Collector 후보:
`Kubernetes · OpenTelemetry · Jaeger · Temporal · Prometheus · Loki · ArgoCD · Helm · GitHub · Harbor · Jenkins`

### 4.2 기술 스택 제안
| 영역 | 선택 | 이유 |
|------|------|------|
| Backend | Java 21 + Spring Boot 3 (WebFlux) | `Flux<Event>` 스트리밍, idea.txt의 Java 인터페이스와 일치 |
| K8s 클라이언트 | fabric8 kubernetes-client | Watch/Informer 지원 우수 |
| 저장소 | PostgreSQL (MVP) → ClickHouse (대용량 이벤트) | MVP는 단순, 확장 시 시계열 최적화 |
| API | REST (MVP) → GraphQL (관계 쿼리 많아지면) | 그래프 탐색에 GraphQL이 유리 |
| 실시간 | SSE / WebSocket | Timeline 실시간 추가 |
| Frontend | React + Vite + TypeScript (Lovable 생성) | |
| 그래프 시각화 | React Flow | 노드/엣지 인터랙션, 줌/팬 |
| 타임라인 | visx 또는 커스텀 SVG | 슬라이더·줌 제어 |

---

## 5. Lovable 프론트엔드 명세

> Lovable에 넣을 화면/컴포넌트/데이터 모양 정의. 이 섹션을 프롬프트 재료로 쓰면 된다.

### 5.1 화면 구성 (3-pane 레이아웃)
```
┌────────────────────────────────────────────────────────────┐
│  Top bar: [Namespace ▾] [Resource filter] [Live ●] [⏱ Time] │
├──────────────┬──────────────────────────┬──────────────────┤
│              │                          │                  │
│  Left:       │   Center:                │  Right:          │
│  Resource    │   Timeline (메인)         │  Detail Panel    │
│  Tree /      │   + Relationship Graph    │  (선택 리소스의   │
│  Graph       │     탭 전환                │   이벤트/메타)    │
│              │                          │                  │
├──────────────┴──────────────────────────┴──────────────────┤
│  Bottom: Time Travel 슬라이더 [08:50 ──●────── 09:30] ▶ 재생 │
└────────────────────────────────────────────────────────────┘
```

### 5.2 핵심 화면 4개

**A. Timeline View (메인)**
- 세로 시간축, 이벤트를 카드/도트로 표시
- severity 색상: INFO(회색) / WARN(노랑) / ERROR(빨강)
- 리소스별 swimlane(레인) 옵션 — Deployment / RS / Pod 레인 분리
- 이벤트 클릭 → 우측 Detail Panel 열림
- 예시 흐름: `Deployment 생성 → ReplicaSet → Pod → Image Pull → Init → Container Start → Readiness 실패 → Restart → OOMKilled → Probe Success → Ready`

**B. Relationship Graph View**
- React Flow 노드 트리:
  `Deployment → ReplicaSet → Pod → {Container, PVC→PV→StorageClass, ConfigMap, Secret, Service→Ingress→NetworkPolicy}`
- 노드 상태색(정상/경고/오류), 클릭 시 해당 리소스 이벤트 펼침
- "Deployment as Workflow" 모드: 좌→우 단계 진행(Temporal 느낌)
  `Deployment → RS 생성 → Replica 계산 → Scheduling → Node 선택 → Image Pull → Volume Mount → Init → Container Start → Readiness → Ready`

**C. Time Travel (하단 슬라이더 + 재생)**
- 시간 구간 선택 → ▶ 누르면 상태 변화 재생
- 슬라이더를 끌면 Timeline/Graph가 **그 시각 t의 스냅샷**으로 갱신
- 데모: `08:50 Healthy → 09:01 새 배포 → 09:05 ImagePull 실패 → 09:06 CrashLoop → 09:08 Ingress 503 → 09:09 Rollback → 09:10 복구`

**D. Detail Panel (우측)**
- 선택한 리소스: kind/name/namespace/상태
- 탭: Events(시간순) / Metadata(labels, owner refs) / Related(연결 리소스 링크)

### 5.3 프론트가 소비할 API (목업 데이터용 JSON)

`GET /api/events?namespace=&from=&to=` → 이벤트 배열
```json
[
  {
    "id": "k8s-abc123",
    "timestamp": "2026-06-26T09:05:12Z",
    "source": "kubernetes",
    "type": "WARNING",
    "objectKind": "Pod",
    "objectName": "web-7d9f-x2k",
    "namespace": "prod",
    "uid": "pod-uid-1",
    "parentId": "rs-uid-1",
    "reason": "ImagePullBackOff",
    "message": "Back-off pulling image \"web:v2\"",
    "severity": "ERROR",
    "metadata": { "image": "web:v2", "restartCount": 4 }
  }
]
```

`GET /api/graph?namespace=&at=<timestamp>` → 관계 그래프
```json
{
  "nodes": [
    { "id": "deploy-uid-1", "kind": "Deployment", "name": "web", "status": "degraded" },
    { "id": "rs-uid-1",     "kind": "ReplicaSet", "name": "web-7d9f", "status": "degraded" },
    { "id": "pod-uid-1",    "kind": "Pod", "name": "web-7d9f-x2k", "status": "error" }
  ],
  "edges": [
    { "source": "deploy-uid-1", "target": "rs-uid-1", "type": "owns" },
    { "source": "rs-uid-1", "target": "pod-uid-1", "type": "owns" }
  ]
}
```

`GET /api/state?namespace=&at=<timestamp>` → Time Travel 스냅샷 (그 시각의 nodes 상태)

> Lovable 초기 단계에서는 위 JSON을 **정적 목업**으로 박아두고 UI를 완성한 뒤, 나중에 실제 API로 교체하면 된다.

---

## 6. 로드맵

### v1 — MVP (K8s only)
Kubernetes Collector → 통일 이벤트 모델 → PostgreSQL → REST API → Timeline + Graph + Time Travel + Detail Panel.
목표: "Pod Crash 인과사슬을 한 화면에서" 데모 완성.

### v2 — Observability 연결
OpenTelemetry/Jaeger Collector 추가 → 트레이스를 K8s 그래프에 연결.
`Pod → Container → Application → HTTP → Redis → DB` 가 리소스 그래프와 이어짐.
Temporal Collector → Deployment뿐 아니라 실제 워크플로우 시각화.

### v3 — 배포 파이프라인 연결
ArgoCD / Helm / GitHub Collector → `Deployment → Git Commit → ArgoCD Sync → Helm Release` 연결.
Prometheus/Loki → 메트릭/로그를 타임라인 위에 오버레이.

### v4 — 오픈소스 공개
플러그인 SDK 문서화, Collector 작성 가이드, 데모 클러스터, 헬름 차트 배포.

---

## 7. 열린 결정 사항 (정해야 할 것)
- [ ] 제품명 확정: `KubeScope` vs `Kubernetes Runtime Explorer` vs `Flow Explorer`
- [ ] 백엔드 언어: Java(Spring WebFlux) 확정? (idea.txt 인터페이스는 Java 기준)
- [ ] 멀티 클러스터 지원 여부 (MVP는 단일 클러스터 권장)
- [ ] 이벤트 보존 기간 / 저장 용량 정책
- [ ] 인증/RBAC: 클러스터 권한과 어떻게 연동할지
