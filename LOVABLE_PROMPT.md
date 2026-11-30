# Lovable 프롬프트 — KubeScope UI

> 사용법: 아래 **"메인 프롬프트"** 블록을 통째로 Lovable에 붙여넣어 첫 생성을 한 뒤,
> **"후속 프롬프트"** 들을 하나씩 보내며 화면을 다듬는다.
> 목업 데이터는 프롬프트에 포함돼 있으니 Lovable이 `src/mock/` 에 직접 만들게 한다.
> (전체 데이터는 이 레포의 `mock/events.json`, `mock/graph.json`, `mock/snapshots.json` 참고 — 더 풍부한 버전으로 교체 가능)

---

## 메인 프롬프트 (붙여넣기)

```
Build "KubeScope" — a Kubernetes Runtime Explorer. It's a read-only operational
debugging tool that shows WHY a cluster ended up in a broken state, by combining
a time-ordered event Timeline, a resource Relationship Graph, and a Time Travel
slider that replays cluster state over time. Think "Jaeger + Temporal + Git
timeline, but for Kubernetes operations". This is a dark-themed, dense,
data-focused dashboard for SREs — not a marketing page.

TECH: React + TypeScript + Vite + Tailwind. Use React Flow for the graph view.
All data is static mock JSON in src/mock/ for now (no backend).

LAYOUT (single page, full viewport height, dark theme):
- Top bar: app name "KubeScope" on the left; a Namespace dropdown (default "prod");
  a resource search input; a live status pill ("● Live"); and the currently
  scrubbed timestamp on the right.
- Main area split into 3 columns:
  - Left sidebar (260px): a Resource Tree — Deployment > ReplicaSet > Pod, with a
    small colored status dot per node. Clicking a resource selects it.
  - Center (flex): a tab switcher with two tabs — "Timeline" and "Graph".
  - Right panel (340px): Detail Panel for the selected resource (empty state when
    nothing selected).
- Bottom bar (fixed, ~88px tall): the Time Travel slider with a Play/Pause button,
  the current frame label, and a scrubbable track across the time range.

STATUS COLORS (use consistently everywhere — dots, nodes, badges):
  healthy = green, degraded = amber, error = red, pending = blue,
  terminating = gray, gone = faded/hidden.
SEVERITY COLORS for events: INFO = slate/gray, WARN = amber, ERROR = red.

TIMELINE TAB:
- A vertical time axis (top = earliest, bottom = latest).
- Each event is a row/card showing: time (HH:mm:ss), a severity-colored left
  border, an icon by objectKind, "<objectKind> <objectName>", the reason as a
  badge, and the message.
- Optional grouping into swimlanes by objectKind (Deployment / ReplicaSet / Pod /
  Service / Ingress) — add a toggle "Group by kind".
- Clicking an event selects its resource and opens the Detail Panel.
- The currently scrubbed time (from the bottom slider) is drawn as a horizontal
  marker line; events after that time are dimmed to ~30% opacity.

GRAPH TAB (React Flow):
- Render nodes from graph mock data with edges. Layout top-to-bottom:
  Deployment at top, then ReplicaSets, then Pods, then Pods' dependencies
  (ConfigMap, Secret, Node) below, and Service -> Ingress on the side.
- Node = a card with the kind label, the name, a status dot, and one meta line.
- Color the node border by status. Edges are labeled by type (owns / mounts /
  runsOn / selects / routesTo).
- Clicking a node selects it and opens the Detail Panel.
- Provide zoom/pan and a "fit view" button.

TIME TRAVEL (bottom bar):
- A slider whose stops are the snapshot frames (8 frames across 08:50–09:10).
- Show the active frame's label (e.g. "ImagePullBackOff — web:v2 not found") and
  an overallStatus pill.
- Play button auto-advances through frames every ~1.2s, updating BOTH the Timeline
  marker line AND the Graph node colors live so you can watch the cluster go
  healthy -> degraded -> error -> recovered.
- Scrubbing the slider sets the "current time": Timeline dims future events, and
  Graph node statuses update to that frame's snapshot.

DETAIL PANEL (right):
- Header: kind icon + name + namespace + status badge.
- Tabs: "Events" (all events for this resource, time-ordered), "Metadata"
  (key/value from the event metadata + uid/parentId), "Related" (clickable list of
  directly connected resources from the graph edges).

INTERACTIONS that must work end-to-end:
1. Click a Pod in the left tree -> Detail Panel shows its events.
2. Switch to Graph tab -> see the resource topology with colored statuses.
3. Press Play on the bottom slider -> watch nodes turn red around 09:05–09:08,
   then green again at 09:10, while the Timeline marker sweeps down.

Make it feel like a real SRE tool: compact spacing, monospace for timestamps and
names, subtle borders, no rounded-cartoon look. Keep it responsive down to 1280px.

MOCK DATA — create these files in src/mock/ and use them as the data source:

src/mock/events.json (sample — a time-ordered event stream):
[
  {"id":"evt-001","timestamp":"2026-06-26T08:50:00Z","source":"kubernetes","type":"LIFECYCLE","objectKind":"Deployment","objectName":"web","namespace":"prod","uid":"deploy-web","parentId":null,"reason":"DeploymentAvailable","message":"Deployment is healthy, 2/2 replicas available","severity":"INFO","metadata":{"replicas":2,"available":2,"image":"web:v1"}},
  {"id":"evt-010","timestamp":"2026-06-26T09:01:00Z","source":"kubernetes","type":"STATE_CHANGE","objectKind":"Deployment","objectName":"web","namespace":"prod","uid":"deploy-web","parentId":null,"reason":"ScalingReplicaSet","message":"Scaled up replica set web-8a2c to 2 (new image web:v2)","severity":"INFO","metadata":{"newReplicaSet":"web-8a2c","image":"web:v2"}},
  {"id":"evt-030","timestamp":"2026-06-26T09:05:10Z","source":"kubernetes","type":"WARNING","objectKind":"Pod","objectName":"web-8a2c-cc","namespace":"prod","uid":"pod-v2-c","parentId":"rs-v2","reason":"Failed","message":"Failed to pull image \"web:v2\": manifest not found","severity":"ERROR","metadata":{"image":"web:v2"}},
  {"id":"evt-031","timestamp":"2026-06-26T09:05:12Z","source":"kubernetes","type":"WARNING","objectKind":"Pod","objectName":"web-8a2c-cc","namespace":"prod","uid":"pod-v2-c","parentId":"rs-v2","reason":"ImagePullBackOff","message":"Back-off pulling image \"web:v2\"","severity":"ERROR","metadata":{"restartCount":0}},
  {"id":"evt-040","timestamp":"2026-06-26T09:06:00Z","source":"kubernetes","type":"WARNING","objectKind":"Pod","objectName":"web-8a2c-cc","namespace":"prod","uid":"pod-v2-c","parentId":"rs-v2","reason":"CrashLoopBackOff","message":"Back-off restarting failed container web","severity":"ERROR","metadata":{"restartCount":3}},
  {"id":"evt-050","timestamp":"2026-06-26T09:07:00Z","source":"kubernetes","type":"WARNING","objectKind":"Service","objectName":"web","namespace":"prod","uid":"svc-web","parentId":null,"reason":"EndpointsReduced","message":"Ready endpoints reduced to 1 (new pods not ready)","severity":"WARN","metadata":{"readyEndpoints":1,"desiredEndpoints":2}},
  {"id":"evt-060","timestamp":"2026-06-26T09:08:00Z","source":"kubernetes","type":"WARNING","objectKind":"Ingress","objectName":"web","namespace":"prod","uid":"ing-web","parentId":null,"reason":"UpstreamUnavailable","message":"503 Service Unavailable: insufficient healthy upstreams","severity":"ERROR","metadata":{"statusCode":503}},
  {"id":"evt-070","timestamp":"2026-06-26T09:09:00Z","source":"kubernetes","type":"STATE_CHANGE","objectKind":"Deployment","objectName":"web","namespace":"prod","uid":"deploy-web","parentId":null,"reason":"DeploymentRollback","message":"Rolled back to ReplicaSet web-7d9f (image web:v1)","severity":"INFO","metadata":{"rollbackTo":"web-7d9f"}},
  {"id":"evt-083","timestamp":"2026-06-26T09:10:30Z","source":"kubernetes","type":"LIFECYCLE","objectKind":"Deployment","objectName":"web","namespace":"prod","uid":"deploy-web","parentId":null,"reason":"DeploymentAvailable","message":"Deployment recovered, 2/2 replicas available","severity":"INFO","metadata":{"replicas":2,"available":2,"image":"web:v1"}}
]

src/mock/graph.json (resource relationship graph at the degraded peak):
{
  "nodes":[
    {"id":"deploy-web","kind":"Deployment","name":"web","status":"degraded","meta":{"available":"1/2"}},
    {"id":"rs-v1","kind":"ReplicaSet","name":"web-7d9f","status":"healthy","meta":{"replicas":"1/1"}},
    {"id":"rs-v2","kind":"ReplicaSet","name":"web-8a2c","status":"error","meta":{"replicas":"0/2"}},
    {"id":"pod-v1-a","kind":"Pod","name":"web-7d9f-aa","status":"healthy","meta":{"node":"node-1"}},
    {"id":"pod-v2-c","kind":"Pod","name":"web-8a2c-cc","status":"error","meta":{"reason":"CrashLoopBackOff"}},
    {"id":"pod-v2-d","kind":"Pod","name":"web-8a2c-dd","status":"error","meta":{"reason":"ImagePullBackOff"}},
    {"id":"cm-web","kind":"ConfigMap","name":"web-config","status":"healthy","meta":{}},
    {"id":"sec-web","kind":"Secret","name":"web-secret","status":"healthy","meta":{}},
    {"id":"svc-web","kind":"Service","name":"web","status":"degraded","meta":{"readyEndpoints":"1/2"}},
    {"id":"ing-web","kind":"Ingress","name":"web","status":"error","meta":{"statusCode":503}},
    {"id":"node-1","kind":"Node","name":"node-1","status":"healthy","meta":{}},
    {"id":"node-2","kind":"Node","name":"node-2","status":"healthy","meta":{}}
  ],
  "edges":[
    {"source":"deploy-web","target":"rs-v1","type":"owns"},
    {"source":"deploy-web","target":"rs-v2","type":"owns"},
    {"source":"rs-v1","target":"pod-v1-a","type":"owns"},
    {"source":"rs-v2","target":"pod-v2-c","type":"owns"},
    {"source":"rs-v2","target":"pod-v2-d","type":"owns"},
    {"source":"pod-v1-a","target":"cm-web","type":"mounts"},
    {"source":"pod-v1-a","target":"sec-web","type":"mounts"},
    {"source":"pod-v1-a","target":"node-1","type":"runsOn"},
    {"source":"pod-v2-c","target":"node-2","type":"runsOn"},
    {"source":"svc-web","target":"pod-v1-a","type":"selects"},
    {"source":"ing-web","target":"svc-web","type":"routesTo"}
  ]
}

src/mock/snapshots.json (Time Travel frames — drives slider + node colors):
{
  "frames":[
    {"at":"2026-06-26T08:50:00Z","label":"Healthy — v1 running, 2/2","overallStatus":"healthy","nodes":{"deploy-web":"healthy","rs-v1":"healthy","pod-v1-a":"healthy","svc-web":"healthy","ing-web":"healthy"}},
    {"at":"2026-06-26T09:01:00Z","label":"New deploy v2 — RS web-8a2c created","overallStatus":"healthy","nodes":{"deploy-web":"degraded","rs-v1":"healthy","pod-v1-a":"healthy","rs-v2":"pending","pod-v2-c":"pending","pod-v2-d":"pending","svc-web":"healthy","ing-web":"healthy"}},
    {"at":"2026-06-26T09:05:12Z","label":"ImagePullBackOff — web:v2 not found","overallStatus":"degraded","nodes":{"deploy-web":"degraded","rs-v1":"healthy","pod-v1-a":"healthy","rs-v2":"error","pod-v2-c":"error","pod-v2-d":"error","svc-web":"healthy","ing-web":"healthy"}},
    {"at":"2026-06-26T09:06:00Z","label":"CrashLoopBackOff","overallStatus":"degraded","nodes":{"deploy-web":"degraded","rs-v1":"healthy","pod-v1-a":"healthy","rs-v2":"error","pod-v2-c":"error","pod-v2-d":"error","svc-web":"degraded","ing-web":"healthy"}},
    {"at":"2026-06-26T09:08:00Z","label":"Ingress 503 — insufficient healthy upstreams","overallStatus":"error","nodes":{"deploy-web":"degraded","rs-v1":"healthy","pod-v1-a":"healthy","rs-v2":"error","pod-v2-c":"error","pod-v2-d":"error","svc-web":"degraded","ing-web":"error"}},
    {"at":"2026-06-26T09:09:00Z","label":"Rollback to v1 in progress","overallStatus":"degraded","nodes":{"deploy-web":"degraded","rs-v1":"healthy","pod-v1-a":"healthy","pod-v1-e":"pending","rs-v2":"terminating","pod-v2-c":"terminating","svc-web":"degraded","ing-web":"degraded"}},
    {"at":"2026-06-26T09:10:30Z","label":"Recovered — v1 restored, 2/2","overallStatus":"healthy","nodes":{"deploy-web":"healthy","rs-v1":"healthy","pod-v1-a":"healthy","pod-v1-e":"healthy","svc-web":"healthy","ing-web":"healthy"}}
  ]
}
```

---

## 후속 프롬프트 (한 번에 하나씩)

1. **Time Travel 연결 강화**
   ```
   When I scrub the bottom Time Travel slider, update the Graph node border colors
   to match that frame's snapshot nodes, and dim Timeline events that occur after
   the scrubbed time to 30% opacity. Pressing Play should auto-advance frame by
   frame every 1.2 seconds and loop. Show the active frame label and overallStatus
   pill prominently in the bottom bar.
   ```

2. **장애 구간 하이라이트**
   ```
   On the Timeline, draw a subtle red vertical band spanning from the first ERROR
   event (09:05) to the recovery event (09:10:30) so the incident window is obvious.
   Add a "Jump to incident" button in the top bar that scrubs the slider to 09:08.
   ```

3. **그래프 워크플로우 모드(Temporal 느낌)**
   ```
   Add a third Graph layout mode toggle: "Workflow". In Workflow mode, lay the
   Deployment lifecycle out left-to-right as ordered stages: Deployment -> RS
   created -> Scheduling -> Image Pull -> Init -> Container Start -> Readiness ->
   Ready, coloring each stage by whether it succeeded or failed in the current
   incident (Image Pull = failed/red).
   ```

4. **Detail Panel Related 탭**
   ```
   In the Detail Panel "Related" tab, list every resource directly connected to the
   selected one via graph edges, grouped by edge type (owns / mounts / runsOn /
   selects / routesTo). Each item is clickable and selects that resource.
   ```

5. **빈 상태 / 로딩 / 반응형 정리**
   ```
   Polish empty states (no resource selected), add skeleton loaders, and make the
   3-column layout collapse gracefully: below 1280px, the right Detail Panel becomes
   a slide-over drawer instead of a fixed column.
   ```

---

## 비주얼 톤 참고 (필요 시 프롬프트에 추가)
- 다크 테마, 배경 `#0d1117`~`#161b22` 계열(GitHub dark 느낌), 보더 `#30363d`.
- 타임스탬프/리소스명은 monospace, 본문은 sans-serif.
- 상태색: healthy `#3fb950`, degraded `#d29922`, error `#f85149`, pending `#58a6ff`, terminating `#8b949e`.
- 둥근 만화풍 지양 — 보더 radius 4~6px, 정보 밀도 높게.

---

# 스케일 & 다중 네임스페이스 대응 (중요)

작은 목업(장애 1개)으로는 UI가 너무 쉽게 예뻐 보인다. 실전은 **네임스페이스마다
수십 개 리소스 + 동시다발 장애 + 정상 리소스 노이즈**다. 아래 데이터/화면 요구사항으로
규모를 견디게 만든다.

> 대규모 목업은 이 레포의 생성기로 만든다: `node mock/generate.mjs`
> → `mock/large/{events,graph,snapshots,incidents,namespaces}.json`
> 기본 출력: **5 네임스페이스 · 360 리소스 · 15개 동시 장애(유형 7종) · 10 프레임**.
> 규모 조절: `node mock/generate.mjs --apps 12 --ns prod,staging,payments,data,infra --out src/mock`

## 추가 목업 파일 2종 (대규모용)

`incidents.json` — 개별 장애 목록 (스케일에선 이게 메인 진입점):
```json
[
  { "id":"inc-001","namespace":"payments","app":"cart-1","type":"OOMKilled",
    "severity":"ERROR","rootResource":"payments/Pod/cart-1-2",
    "startsAt":"2026-06-26T08:55:00Z","resolvedAt":null,
    "summary":"cart-1: pod OOMKilled x3 (256Mi limit)" }
]
```
incident `type` 종류: `ImagePullBackOff · OOMKilled · FailedScheduling · PVCPending ·
CreateContainerConfigError · ReadinessFlapping · NodeNotReady`. `resolvedAt:null` = 진행 중.

`namespaces.json` — 네임스페이스별 요약(개요 화면용):
```json
[
  { "namespace":"prod","resources":69,"incidents":3,"openIncidents":3,"status":"error" },
  { "namespace":"data","resources":70,"incidents":0,"openIncidents":0,"status":"healthy" }
]
```

## 스케일 대응 UX 요구사항

**1. 네임스페이스가 1급 시민**
- 상단 Namespace 드롭다운이 Timeline/Graph/Tree를 **실제로 필터**한다(전체 보기 = "All namespaces").
- 드롭다운 각 항목에 상태 점 + open incident 수 배지. error 네임스페이스가 위로 정렬.

**2. Cluster Overview (새 첫 화면 / 좌상단)**
- `namespaces.json` 기반 네임스페이스 카드 그리드(또는 히트맵). 각 카드: 이름, 리소스 수,
  진행 중 장애 수, 상태색. 클릭하면 그 네임스페이스로 진입(필터 적용).
- 정상 네임스페이스(`data`)와 장애 네임스페이스(`payments`)가 색으로 확 구분돼야 한다.

**3. Incidents 패널 (스케일의 핵심 진입점)**
- `incidents.json`을 severity↓, 진행중 우선으로 정렬한 리스트.
- 각 행: severity 색 막대, type 배지, 네임스페이스, summary, 시작시각, "진행 중/해결됨" 상태.
- type/namespace/진행여부로 필터. 행 클릭 → rootResource 선택 + Graph가 그 리소스로 focus +
  Timeline이 그 incident 시간창으로 스크롤.
- 상단에 집계 칩: "ERROR 9 · WARN 6 · 진행 중 12 / 15".

**4. Graph가 360개 노드에서도 안 터지게**
- 기본은 **전체를 그리지 않는다.** 기본 뷰 = "Unhealthy only": error/degraded/pending 노드 +
  그 직접 이웃만. 토글로 "Show all" 가능하되 경고 표시.
- 네임스페이스별 **그룹 박스(클러스터링)** 로 묶고, 정상 워크로드는 접힌(collapsed) 그룹으로.
- 리소스 클릭 시 **Focus 모드**: 선택 노드 + 1~2홉 이웃만 남기고 나머지 페이드.
- 미니맵 + fit view + 노드 수 카운터("표시 24 / 전체 360").

**5. Timeline이 127+ 이벤트에서도 읽히게**
- 리스트 **가상 스크롤**(virtualization).
- 필터 바: severity(ERROR/WARN/INFO), namespace, objectKind, incident, 텍스트 검색.
- 기본 필터 = "WARN 이상"으로 노이즈 숨김(INFO 토글로 표시).
- 같은 리소스의 연속 이벤트는 접어서 카운트(`OOMKilled ×5`)로 묶기.
- 좌측에 시간대별 이벤트 밀도 막대(미니 히스토그램) — 장애 급증 구간이 한눈에.

**6. Time Travel이 연쇄 장애를 보여주게**
- 슬라이더 트랙 위에 프레임별 **error 개수 스파크라인**을 깐다(`snapshots.json`의 `errorCount`).
- Play 재생 시 09:12 NodeNotReady → 09:20에 에러 5개→31개로 **우르르 번지는** 연쇄가 보이도록
  Graph 노드 색과 Overview 카드 색이 동시에 갱신.
- 각 프레임 라벨에 "31 error / 9 degraded" 집계 표시.

## 스케일용 후속 프롬프트 (하나씩)

7. **Incidents 패널 추가**
   ```
   Add an "Incidents" panel (a third center tab next to Timeline and Graph) driven by
   src/mock/incidents.json. Sort by severity then open-first. Each row shows a
   severity color bar, a type badge, the namespace, the summary, the start time, and
   an open/resolved pill. Add filter chips for type, namespace, and open-only, plus a
   header tally "ERROR n · WARN n · open x/total". Clicking a row selects its
   rootResource, focuses the Graph on it, and scrolls the Timeline to its time window.
   ```

8. **Cluster Overview + 네임스페이스 필터**
   ```
   Add a "Cluster Overview" home view: a grid of namespace cards from
   src/mock/namespaces.json showing name, resource count, open incident count, and a
   status color. Make the top Namespace dropdown actually filter Timeline/Graph/Tree,
   with an "All namespaces" option, and show a status dot + open-incident badge on each
   dropdown item. Clicking a namespace card enters that namespace.
   ```

9. **Graph 스케일 처리**
   ```
   The graph has ~360 nodes — do not render them all by default. Default to
   "Unhealthy only": show error/degraded/pending nodes plus their direct neighbors,
   with a "Show all" toggle. Group nodes into per-namespace cluster boxes and render
   healthy workloads as collapsed groups. On node click, enter Focus mode (selected
   node + 1–2 hops, fade the rest). Add a minimap and a "showing X / total" counter.
   ```

10. **Timeline 밀도 처리**
    ```
    The timeline can have hundreds of events. Virtualize the list. Add a filter bar:
    severity (ERROR/WARN/INFO), namespace, objectKind, and text search, defaulting to
    "WARN and above". Collapse consecutive same-resource events into a single row with
    a count (e.g. "OOMKilled ×5"). Add a small left-side density histogram of events
    over time so spikes are obvious.
    ```

11. **Time Travel 연쇄 장애 시각화**
    ```
    Put a sparkline of errorCount-per-frame (from src/mock/snapshots.json) on the Time
    Travel track. When playing, update Graph node colors AND the Overview namespace
    cards together so the cascade is visible: at 09:12 a node goes NotReady and around
    09:20 errors jump from ~5 to ~31. Show "X error / Y degraded" on each frame label.
    ```
