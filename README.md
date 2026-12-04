# KubeScope

KubeScope는 쿠버네티스 클러스터에서 **무슨 일이 언제 일어났는지** 시간 순서대로 보여 주는 도구입니다. 배포가 어떻게 진행됐는지, 어느 Pod가 왜 재시작했는지, 경고가 언제부터 쌓였는지를 한 화면에서 되짚어 볼 수 있습니다. 권한을 받은 사람은 화면에서 바로 로그를 보고, 재시작하고, YAML을 고치고, 터미널에 접속할 수도 있습니다.

이 문서는 처음 설치하는 사람을 위한 안내서입니다. 무엇이 설치되는지, 어떤 권한이 왜 필요한지, 설치한 뒤 사람들에게 권한을 어떻게 나눠 주는지를 순서대로 설명합니다.

- [할 수 있는 일](#할-수-있는-일)
- [어떻게 돌아가나](#어떻게-돌아가나)
- [설치하기](#설치하기)
- [만들어지는 것](#만들어지는-것)
- [권한 이야기](#권한-이야기)
- [사용자와 권한 나눠 주기](#사용자와-권한-나눠-주기)
- [설정](#설정)
- [업그레이드와 삭제](#업그레이드와-삭제)
- [문제가 생기면](#문제가-생기면)
- [알고 써야 할 것](#알고-써야-할-것)

## 할 수 있는 일

**보기 (저장된 기록으로)**
- 이벤트와 경고를 시간 순서대로 봅니다. 배포 중에 잠깐 나는 readiness 실패처럼 정상적인 것은 따로 표시해서, 진짜 문제만 눈에 띄게 합니다.
- **장애** 를 모아 봅니다. 컨테이너 재시작·크래시 루프·OOM·이미지·볼륨·스케줄링 실패, 몇 분 넘게 이어진 준비 안 됨을 워크로드별로 묶어, 언제부터 얼마나 이어졌는지와 그동안의 경고를 보여 줍니다. 배포 중 새 Pod 가 뜨는 동안의 준비 전, 새 ReplicaSet 의 Pod 0개처럼 곧 회복한 전환은 장애로 세지 않고, 변화 기록에서도 "잠깐" 으로 흐리게 둡니다 (판정 규칙: `internal/backend/incident`).
- 배포 한 번을 재연합니다. ReplicaSet이 생기고, Pod가 바뀌고, 예전 것이 사라지는 과정을 그림으로 다시 봅니다.
- 문제 하나의 앞뒤를 봅니다. 문제가 시작되기 전후의 배포, 설정 변경, 노드·볼륨의 문제, 첫 경고, 같은 것을 쓰는 다른 워크로드의 문제를 기록된 관계로 이어 시간 순서로 놓습니다. 원인이라고 단정하지 않습니다.
- 워크로드, Pod, Service, 네트워크 정책 등의 관계를 그래프로 봅니다.
- 클러스터에 설치된 거의 모든 종류(CRD 포함)의 목록과 상태를 봅니다.
- 노드와 Pod의 CPU·메모리 사용량을 봅니다 (metrics-server가 있을 때).

**바로 하기 (그 사람의 쿠버네티스 권한으로)**
- ConfigMap과 Secret 값 보기, Pod 로그 보기
- 재시작, 크기 조정, ConfigMap 값 수정, YAML 수정, 만들기, 삭제
- Pod 터미널 접속(exec)

**관리**
- 사용자, 그룹, 관리 영역을 만들고 권한을 줍니다. 화면에서 권한을 주면 쿠버네티스 RBAC이 자동으로 따라옵니다. 사람마다 kubeconfig나 토큰을 따로 나눠 줄 필요가 없습니다.
- 필요한 사람이 권한을 요청하고, 그 권한을 줄 수 있는 다른 관리자가 승인하면 정한 시간(최대 24시간) 동안만 쓸 수 있습니다.
- 권한을 주기 전에 "이 사람이 여기서 무엇을 할 수 있나"를 확인하고(근거와 RBAC 연결 상태까지), 리소스를 만들거나 고치기 전에 어느 Pod와 Service에 영향이 가는지 미리 봅니다.
- 누가 언제 무엇을 했는지 감사 기록에 남깁니다. 터미널에서 입력한 명령도 줄 단위로 남습니다.

**AI 에이전트와 잇기 (MCP)**
- AI 에이전트가 MCP로 KubeScope에 묻습니다: 리소스 찾기, 어느 시각의 상태, 최근 변화, 원인 사슬, 지금의 문제. 읽기만 하고, 답마다 화면 링크가 붙어 사람이 같은 것을 바로 엽니다. [아래](#ai-에이전트-잇기-mcp)를 봅니다.

## 어떻게 돌아가나

```
             ┌──────────── 네임스페이스 kubescope ─────────────┐
  API 서버 ──▶│ agent ──gRPC──▶ backend ──▶ PostgreSQL          │
  (watch)     │                   ▲  ▲                          │
              │       web ◀──┐    │  │ (세션·권한 읽기)          │
              │              │    │  live ──▶ API 서버          │
  브라우저 ───▶│ 인그레스 ─────┴────┘         (사용자 신원으로)     │
              │                   binder ──▶ RoleBinding 관리   │
              └─────────────────────────────────────────────────┘
```

| 부품 | 하는 일 | 쿠버네티스 권한 |
|---|---|---|
| `agent` | 클러스터의 리소스와 Event를 지켜보다가 바뀐 것을 backend로 보냅니다. 한 개만 띄웁니다. | 읽기만 (get, list, watch). Secret은 읽지 않습니다. |
| `backend` | 받은 것을 PostgreSQL에 저장하고, 화면이 쓰는 API와 로그인을 맡습니다. | 없음 (ServiceAccount 토큰을 마운트하지 않습니다) |
| `live` | 저장하지 않는 것(ConfigMap·Secret 값, 로그, YAML)을 읽고, 바꾸는 작업과 터미널을 맡습니다. **로그인한 사람의 쿠버네티스 신원으로** 요청합니다. | `kubescope-users` 의 ServiceAccount 이름을 대신(impersonate)하는 것뿐 |
| `binder` | 화면에서 준 권한에 맞춰 사용자 신원의 RoleBinding을 만들고 거둡니다. | 정해진 역할의 RoleBinding만 만들고 지울 수 있고, admission 정책이 한 번 더 좁힙니다. |
| `web` | 화면(정적 파일)만 내보내는 nginx | 없음 |
| `postgres` | 이벤트, 변경 이력, 사용자와 권한, 감사 기록 | 없음 |

`live` 가 사용자 신원으로 요청하기 때문에, 어떤 작업이든 **KubeScope 권한과 쿠버네티스 RBAC을 둘 다** 통과해야 합니다. KubeScope가 실수로 허락해도 RBAC이 막고, 누가 RBAC을 넓게 줘도 KubeScope 권한이 없으면 화면에서 할 수 없습니다.

## 설치하기

필요한 것:
- 쿠버네티스 1.30 이상 (ValidatingAdmissionPolicy를 씁니다)
- 기본 StorageClass (PostgreSQL이 5Gi를 씁니다)
- 인그레스 컨트롤러나 Gateway API, 그리고 TLS 인증서. 로그인 쿠키에 `Secure` 를 붙이므로 https로 열어야 합니다. 시험 삼아 쓸 때만 `http://localhost` 가 됩니다.
- `kubectl` 1.27 이상 (`-k` 와 `--server-side` 를 씁니다)
- 있으면 좋은 것: metrics-server (사용량), Prometheus Operator, External Secrets Operator, Cilium

### Helm으로 설치하기

kustomize 대신 Helm 차트 `charts/kubescope` 로 한 번에 설치할 수 있습니다. 차트의 내용은 `deploy/` 의 kustomize 묶음에서 만들어지므로(`go run ./hack/genchart`, CI가 같은지 확인합니다) 아래 1~3단계와 결과가 같습니다.

```sh
git clone https://github.com/world-to-code/kube-scope.git && cd kube-scope
helm template kubescope charts/kubescope -n kubescope --set publicUrl=https://kubescope.example.com | less   # 먼저 읽어 보기
helm install kubescope charts/kubescope -n kubescope --create-namespace \
  --set publicUrl=https://kubescope.example.com \
  --set ingress.className=nginx --set ingress.tlsSecret=kubescope-tls
```

저장소를 받지 않고 OCI 레지스트리에서 바로 깔 수도 있습니다. 차트의 버전마다 그때의 이미지 태그가 담겨 있습니다.

```sh
helm show values oci://ghcr.io/world-to-code/kube-scope/charts/kubescope --version 0.1.0
helm install kubescope oci://ghcr.io/world-to-code/kube-scope/charts/kubescope --version 0.1.0 -n kubescope --create-namespace \
  --set publicUrl=https://kubescope.example.com
```

| 값 | 기본값 | 뜻 |
|---|---|---|
| `publicUrl` | `https://kubescope.example.com` | 브라우저가 여는 주소 (경로 없이) |
| `clusterId` | `default` | 이 클러스터의 이름. 여러 클러스터를 볼 때 화면에 나옵니다. 바꾸면 그 앞의 기록은 옛 이름으로 남습니다 |
| `ingest.remote.*` | 끔 | 다른 클러스터의 agent 를 받습니다. 아래 [여러 클러스터 보기](#여러-클러스터-보기) |
| `expose` | `ingress` | `ingress`, `gateway`(`gateway.parentRefs`), `none` |
| `networkPolicy` | `portable` | `portable` 또는 `cilium` |
| `clusterResources` | `true` | 클러스터 범위의 역할·정책도 설치. 클러스터 관리자가 따로 적용한다면 `false` |
| `secrets.generate` | `true` | 비밀값 다섯 개를 만듭니다. 있으면 그대로 두고, `helm uninstall` 해도 남습니다. 직접 만들었다면 `false` |
| `prometheus.url` | 없음 | 48시간보다 앞의 사용량과 노드 사용 추이 ([설정](#설정)의 `PROMETHEUS_URL`) |
| `prometheus.serviceMonitors` | `false` | Prometheus Operator의 ServiceMonitor |
| `loki.url`, `loki.tetragonSelector` | 없음 | 격리된 파드의 경과에 Tetragon 이 잡은 실행 시도를 넣습니다 ([설정](#설정)의 `LOKI_URL`) |
| `image.tags.<부품>` | 차트에 담긴 태그 | 부품(agent, backend, live, binder, web)마다의 이미지 태그 |
| `clientIpHeader`, `extraEnv.<부품>` | 없음 | 감사 기록의 접속 IP 헤더, 더할 환경 변수 |

- 릴리스 네임스페이스는 `kubescope` 여야 합니다 (권한과 정책이 이 이름을 씁니다). 다른 이름이면 설치가 거절됩니다.
- 네임스페이스는 Helm이 만들므로 Pod 보안 레이블은 설치 뒤 붙입니다 (`helm install` 이 끝나면 명령이 나옵니다).
- 4단계(전체 종류 화면의 읽기 권한)와 5단계(처음 로그인)는 같습니다. 업그레이드는 `helm upgrade`, 삭제는 `helm uninstall` 뒤 아래 [업그레이드와 삭제](#업그레이드와-삭제)의 binder 바인딩과 PVC 안내를 따릅니다.

### 1. 클러스터 범위의 것 적용하기 (클러스터 관리자)

```sh
git clone https://github.com/world-to-code/kube-scope.git && cd kube-scope
kubectl apply --server-side -k deploy/cluster
```

네임스페이스 두 개(`kubescope`, `kubescope-users`), 부품들의 ClusterRole과 바인딩, 사용자에게 줄 역할, admission 정책 세 개가 만들어집니다. 무엇이 왜 들어가는지는 [권한 이야기](#권한-이야기)에 있습니다. 적용하기 전에 `kubectl kustomize deploy/cluster` 로 내용을 먼저 읽어 보기를 권합니다.

### 2. 비밀값 만들기

DB 비밀번호 네 개와 agent가 backend에 보내는 키 하나입니다. 영문과 숫자만 씁니다 (DB 연결 문자열에 그대로 들어갑니다).

```sh
for s in kubescope-postgres kubescope-app-db kubescope-live-db kubescope-binder-db; do
  kubectl -n kubescope create secret generic "$s" --from-literal=password="$(openssl rand -hex 20)"
done
kubectl -n kubescope create secret generic kubescope-ingest --from-literal=api-key="$(openssl rand -hex 32)"
```

External Secrets Operator가 있다면 이 단계 대신 `deploy/install/kustomization.yaml` 에서 `../components/external-secrets` 를 켜세요. 클러스터 안에서 값을 만들기 때문에 사람도 저장소도 값을 모르게 됩니다.

### 3. 주소 정하고 설치하기

`deploy/install/kustomization.yaml` 에서 `PUBLIC_URL` 을 브라우저로 열 주소로 바꿉니다. 이 값 하나가 backend와 live의 설정, 인그레스의 호스트 이름에 모두 들어갑니다.

```yaml
configMapGenerator:
  - name: kubescope-install
    literals:
      - PUBLIC_URL=https://kubescope.example.com   # ← 이것만 바꿉니다
```

인그레스를 쓴다면 `deploy/install/ingress.yaml` 의 TLS Secret 이름과 `ingressClassName` 을 확인하세요. Gateway API를 쓴다면 `kustomization.yaml` 에서 `ingress.yaml` 대신 `gateway.yaml` 을 켜고 `parentRefs` 를 고칩니다.

```sh
kubectl apply -k deploy/install
kubectl -n kubescope get pods -w
```

처음에는 `app-db-role-*`, `live-db-role-*`, `binder-db-role-*` Job이 몇 번 실패할 수 있습니다. backend가 표를 만들 때까지 기다렸다가 다시 시도하는 것이라 정상입니다. 모든 Deployment가 Ready가 되고 Job이 `Completed` 가 되면 끝입니다.

> 네트워크 정책: `components/portable-network` 가 API 서버(443, 6443)로 나가는 길과 8080으로 들어오는 길을 엽니다. 어느 CNI에서나 쓰려고 포트로만 좁혔습니다. 인그레스 컨트롤러의 네임스페이스를 안다면 `from` 을 좁히세요. Cilium이라면 대신 `components/cilium` 을 쓰면 예약 신원(`kube-apiserver`, `ingress`)으로 더 좁게 열립니다.

### 4. 전체 종류 화면의 읽기 권한 만들기 (선택)

"전체 종류" 화면은 클러스터에 설치된 CRD까지 이름과 상태를 보여 줍니다. 무엇이 설치돼 있는지는 클러스터마다 달라서, 역할을 클러스터를 보고 만듭니다. 동작은 `list` 하나뿐이고 Secret, RBAC, Event, Lease는 넣지 않습니다.

```sh
docker run --rm -v ~/.kube:/kube:ro -e KUBECONFIG=/kube/config \
  ghcr.io/world-to-code/kube-scope/agent:<deploy/base/agent.yaml 의 태그> rbac > catalog-role.yaml
# Go가 있다면: go run ./cmd/agent rbac > catalog-role.yaml
less catalog-role.yaml        # 읽어 보고
kubectl apply -f catalog-role.yaml
```

바인딩은 1단계에서 이미 만들어졌습니다. 이 단계를 건너뛰면 그 종류들이 화면에 "권한 없음" 으로 나올 뿐 다른 것은 그대로 됩니다. 나중에 CRD를 새로 설치하면 다시 만들어 적용하세요.

### 5. 최고 관리자로 처음 로그인하기

```sh
kubectl -n kubescope exec deploy/backend -- /app root-link
```

한 시간 동안 한 번 쓸 수 있는 링크가 나옵니다. 열어서 아이디와 비밀번호를 정하면 최고 관리자로 들어갑니다. 비밀번호를 잊었을 때도 같은 명령을 쓰면 됩니다. 이때 예전 비밀번호와 세션은 없어집니다.

최고 관리자는 모든 네임스페이스에서 모든 것을 할 수 있습니다. 따로 권한을 줄 필요가 없고, `binder` 가 최고 관리자의 신원에 역할을 자동으로 연결합니다.

## 여러 클러스터 보기

KubeScope 하나로 여러 클러스터를 봅니다. 다른 클러스터에는 agent 만 깔고, 기록과 화면은 본체가 있는 클러스터에 모입니다.

1. **받는 길 열기 (본체 클러스터).** agent 는 backend 의 gRPC(9090)로 보냅니다. backend 는 TLS 를 하지 않으므로 TLS 를 끝내는 게이트웨이 뒤에 둡니다.
   ```sh
   helm upgrade kubescope charts/kubescope -n kubescope --reuse-values \
     --set ingest.remote.enabled=true --set expose=gateway --set ingest.remote.hostname=ingest.example.com
   ```
   `GRPCRoute` 를 쓰지 않는 인그레스 컨트롤러라면 `backend-ingest` Service(9090, h2c)를 gRPC 로 넘기도록 직접 설정합니다. `ingest.remote.from` 으로 들어올 수 있는 출처(인그레스 컨트롤러의 네임스페이스 등)를 좁힐 수 있습니다.
2. **등록하기.** 최고 관리자가 **권한 → 클러스터** 에서 이름(예: `prod-east`)을 넣고 **등록하고 키 받기** 를 누릅니다. 키는 이때 한 번만 보입니다. KubeScope 는 키의 SHA-256 만 둡니다.
3. **agent 깔기 (다른 클러스터).** 화면에 나온 명령과 같습니다. 키는 명령줄이나 values 에 두지 않고 Secret 으로 넣습니다.
   ```sh
   kubectl create namespace kubescope
   read -rs KEY && kubectl -n kubescope create secret generic kubescope-agent-key --from-literal=api-key="$KEY"
   helm install kubescope-agent oci://ghcr.io/world-to-code/kube-scope/charts/kubescope-agent --version 0.1.0 -n kubescope \
     --set clusterId=prod-east --set backend.address=ingest.example.com:443
   ```
   agent 는 backend 에 연결돼야 Ready 가 됩니다. 전체 종류 화면의 읽기 권한은 그 클러스터에서도 [4단계](#4-전체-종류-화면의-읽기-권한-만들기-선택)처럼 따로 만듭니다.
4. **보기.** 클러스터가 둘 이상이면 상단 바에 **클러스터** 고르기가 나옵니다.

알고 쓸 것:

- **클러스터는 키로 정해집니다.** agent 가 보낸 클러스터 이름은 믿지 않습니다. 키를 지우면(권한 → 클러스터 → 지우기) 그 agent 는 1분 안에 끊기고, 받은 기록은 보존 기간 동안 남습니다.
- **다른 클러스터는 지금 최고 관리자만 봅니다.** 권한(네임스페이스, 종류, 이름)에 아직 클러스터가 없어서, 그대로 넓히면 `shop` 의 권한이 모든 클러스터의 `shop` 을 열게 됩니다.
- **지금 값, 로그, YAML, 바꾸기, 터미널, Secret 보기는 본체 클러스터에서만 됩니다.** live 는 본체 클러스터의 API 서버에만 닿고, 다른 클러스터의 자격 증명을 backend 에 두지 않습니다.
- Prometheus(`prometheus.url`)는 본체 클러스터의 것이라, 다른 클러스터에는 48시간보다 앞의 사용량과 노드 사용 추이가 없습니다.

## AI 에이전트 잇기 (MCP)

backend 의 `/mcp` 는 [MCP](https://modelcontextprotocol.io) 서버입니다 (Streamable HTTP, 상태 없이 JSON 으로 답함). 에이전트는 사람처럼 로그인하지 않고 **API 토큰**으로 부릅니다.

도구는 다섯 개이고 모두 읽기만 합니다.

| 도구 | 하는 일 |
|---|---|
| `find_resources` | 종류·네임스페이스·상태·이름 일부로 찾기. 문제 있는 것이 먼저 |
| `resource_state` | 리소스 하나의 상태, 요약, 소유자와 자식, 관계, 최근 이벤트. `at` 을 주면 그 시각의 모습 |
| `recent_changes` | 리소스 하나에 생긴 변화를 최근 것부터 |
| `cause_chain` | 문제가 어떻게 이어졌는지 시간 순서로 (기본은 1시간) |
| `current_problems` | 문제 상태인 리소스와, 여러 워크로드가 함께 겪는 문제 |
| `incidents` | 지난 기간(기본 24시간, 7일까지)의 장애: 언제부터 얼마나, 이유, 재시작·OOM 횟수, 그동안의 경고 |
| `incident_evidence` | 장애 하나의 근거: OOM 때의 메모리 한도와 최대 사용량, 종료 코드, 장애 앞의 이미지·한도·복제본 변경과 바꾼 도구(kubectl 직접 수정 표시), 배포, ConfigMap 변경, 자원 부족·볼륨·노드 경고 |

1. **에이전트용 사용자 만들기.** 권한 화면에서 사용자(예: `kube-chatops`)를 만들고, 에이전트가 봐도 되는 곳에만 `resource.view` 를 줍니다. 에이전트는 이 사용자가 볼 수 있는 것만 봅니다. 보이지 않는 리소스는 "없다" 고만 답합니다.
2. **토큰 만들기.** 그 사용자의 상세에서 **API 토큰 → 토큰 만들기** 를 누릅니다 (최고 관리자만. 사람은 **내 권한** 에서 자기 토큰을 만듭니다). 토큰은 이때 한 번만 보이고 KubeScope 는 SHA-256 만 둡니다. 유효 기간은 최대 1년이고, 만료가 없는 토큰은 만들 수 없습니다.
   > 사용자 관리 권한만 있는 관리자는 다른 사람의 토큰을 만들 수 없습니다. 토큰은 주인의 권한을 그대로 쓰므로, 만들 수 있으면 자기보다 큰 권한을 얻게 됩니다. 지우기는 그 사용자를 사용 중지할 수 있는 관리자도 할 수 있습니다.
3. **길 열기.** `/mcp` 는 공개 주소로 나가지 않습니다 (web 은 `/api/` 만 넘깁니다). 클러스터 안의 에이전트 Pod 에 라벨 `kubescope.io/mcp-client: "true"` 를 붙이고 다음으로 설치합니다.
   ```sh
   helm upgrade kubescope charts/kubescope -n kubescope --reuse-values --set mcp.clients=true
   ```
   에이전트 쪽에 나가는 정책이 있으면 `kubescope` 네임스페이스의 backend 8080 도 엽니다.
4. **에이전트에 등록하기.** 주소는 `http://backend.kubescope.svc:8080/mcp`, 머리글은 `Authorization: Bearer <토큰>` 입니다.

알고 쓸 것:

- 도구를 부를 때마다 감사 기록에 `mcp.tool` 로 남습니다 (도구 이름과 인자. 돌려준 내용은 남기지 않습니다). 감사 기록을 남기지 못하면 결과도 주지 않습니다.
- 토큰은 `/mcp` 에서만 받습니다. 토큰으로 다른 API 를 부르거나 무언가를 바꿀 수는 없습니다. 반대로 `/mcp` 는 로그인 세션을 받지 않습니다.
- 사용자를 사용 중지하거나 지우면 그 토큰도 바로 쓸 수 없습니다. 답은 60KiB 에서 자르므로, 넓게 묻기보다 네임스페이스나 종류를 좁혀 묻는 것이 좋습니다.

## 채널 (알림함)

Alertmanager 알림과 챗봇의 알림을 KubeScope 안에서 받아 봅니다. 왼쪽 메뉴의 "채널" 아래에 볼 수 있는 채널마다 항목이 생기고, 읽지 않은 수가 붙습니다.

- **권한** (관리 영역마다): `channel.view`(보기), `channel.ask`(챗봇에게 묻기), `channel.act`(챗봇 글의 조치 버튼 누르기, 만료 필수), `channel.manage`(만들기·연결 조건·받는 토큰·지우기). 채널은 관리 영역 하나에 속하고, 하위 영역까지 권한이 내려갑니다.
  만들기·바꾸기·지우기와 받는 토큰 만들기·지우기는 감사 기록에 남습니다.
- **연결 조건**: 채널마다 라벨 조건을 정합니다. 출처는 기본이 "모든 알림"(Alertmanager·챗봇)이고, 한쪽만 받게 좁힐 수 있습니다 (`namespace = demo`, `severity =~ critical|warning`). 조건 안의 라벨이 모두 맞으면 그 채널로 가고, 알림 하나가 여러 채널에 갈 수 있습니다.
  어느 조건에도 맞지 않으면 "기타 알림"(최고 관리자만)에 모입니다.
- **같은 알림은 한 줄**: 발생과 해소가 같은 fingerprint 로 묶입니다. annotations 는 `summary`, `description`, `runbook_url` 만 씁니다.
- **보관**: 30일, 채널마다 최대 1만 건. 발생 중인 알림은 오래돼도 남깁니다.

### Alertmanager 잇기

1. 최고 관리자로 채널 › 기타 알림 › 설정에서 받는 토큰을 만듭니다 (특정 채널에만 넣으려면 그 채널의 설정에서 만듭니다).
2. 차트 값 `hooks.from` 에 Alertmanager Pod 를 적어 backend 로 오는 길을 엽니다. 받는 주소(`/hooks/`)는 `/api` 밖이라 공개 주소로는 닿지 않습니다.
3. Alertmanager 에 receiver 를 더합니다 (기존 receiver 는 그대로 두고 `continue: true` 로 함께 보냅니다):

```yaml
receivers:
  - name: kubescope
    webhook_configs:
      - url: http://backend.kubescope.svc:8080/hooks/alertmanager
        send_resolved: true
        http_config:
          authorization: { type: Bearer, credentials_file: /etc/alertmanager/secrets/kubescope-hook/token }
route:
  routes:
    - { receiver: kubescope, matchers: [], continue: true }
```

챗봇 같은 다른 프로그램은 `POST /hooks/messages` 에 `{"title": "...", "text": "...", "labels": {...}, "links": [{"label": "...", "url": "https://..."}]}` 를 보냅니다.

### 챗봇에게 묻기

`channel.ask` 가 있는 사람은 채널 화면의 "챗봇에게 묻기" 에서 질문하고, 답을 같은 스레드에서 받습니다. 질문 글은 감사 기록(`channel.ask`)에 남고, 한 사람이 1분에 5번까지 물을 수 있습니다.
탐색기의 상세 패널에서도 **챗봇에게 묻기**로 물을 수 있습니다. 채널은 고르지 않습니다. 그 리소스의 그래프(맨 위 소유자, 예: Deployment 와 그 ReplicaSet·Pod)마다 **나만 보는 질문방**이 저절로 생기고, 같은 그래프에서 다시 물으면 그 방을 다시 씁니다. 보고 있던 리소스와 과거 시점이 질문에 맥락으로 붙고(`about`), 질문 아래에 그 리소스·시점으로 돌아가는 링크가 붙습니다. 질문방은 어느 영역에서든 `channel.ask` 를 받은 사람이 쓸 수 있고, 주인만 보고 지웁니다.

**챗봇은 묻는 사람의 권한을 넘지 않습니다.** 챗봇이 질문을 가져갈 때 KubeScope 는 그 질문 하나만을 위한 토큰을 묻는 사람 이름으로 만들어 함께 넘깁니다. 이 토큰은 15분 동안 유효하고, `/mcp` 에서만 쓰이며, 사용자의 토큰 목록에는 보이지 않습니다. 질문방이면 그 네임스페이스로 더 줄입니다. 함께 넘기는 `scope` 는 챗봇이 KubeScope 밖의 도구(쿠버네티스, 로그, 지표)에서 지킬 범위입니다. 묻는 사람이 그 네임스페이스의 워크로드와 이벤트를 모두 볼 수 있는 곳만 들어가고, 로그와 사용량은 각각의 권한이 있는 곳만 들어갑니다. 범위를 정하지 못하면 빈 범위를 넘겨, 챗봇이 아무것도 조회하지 않게 합니다. 챗봇이 이 토큰으로 부른 도구는 감사 기록에 `chatbot:question/<질문 번호>` 로 남습니다.
KubeScope 는 챗봇을 직접 부르지 않습니다. 챗봇 쪽이 채널에 묶이지 않은 받는 토큰으로 질문을 가져가고(최고 관리자가 만든 토큰만), 답을 같은 토큰으로 넣습니다. 새 비밀값이나 KubeScope 에서 나가는 길이 필요 없습니다.

- `GET /hooks/questions?wait=20`: 아직 가져가지 않은 질문을 최대 5개 줍니다. 없으면 `wait` 초(최대 20)까지 기다립니다. 한 번 준 질문은 다시 주지 않고, 10분 넘게 아무도 가져가지 않은 질문은 화면에 "받지 못함" 으로 보입니다.
  `{"items": [{"id": 12, "channel": "<채널 ID, 기타 알림이면 빈 값>", "thread": "12", "text": "...", "user": "<사용자 ID>"}]}`
- 답: `POST /hooks/messages` 에 `{"reply_to": 12, "key": "...", "title": "...", "text": "..."}`. 질문의 채널·스레드에 들어가고, 같은 `key` 로 다시 보내면 그 답을 고칩니다 ("조사 중" → 결과).

질문에는 답만 합니다. 조치는 아래의 버튼으로 합니다.

### 챗봇 글의 버튼 (조치 승인)

챗봇 글에 버튼(재시작·롤백·증설 승인, 격리 파드 삭제, 재학습·승격)이 있으면 채널에서도 같은 버튼이 보입니다. `channel.act` 가 있는 사람만 누를 수 있고, 누르기 전에 챗봇이 정한 확인 문구를 보여 줍니다.
KubeScope 는 조치를 실행하지 않습니다. 누른 것을 적어 두면(감사 기록 `channel.act`) 챗봇이 질문과 같은 길(`GET /hooks/questions` 의 `actions`)로 가져가 원래 글에서 누른 것처럼 처리하고, 원래 규칙(제안 확인, 허용 대상, 승인 정책)이 그대로 적용됩니다.
처리가 끝나면 챗봇이 카드를 고쳐 버튼이 빠지고, 결과 글이 이어서 들어옵니다. 같은 버튼은 1분 안에 다시 누를 수 없고, 2분 안에 챗봇이 가져가지 않은 것은 실행하지 않습니다.

- 챗봇 글: `POST /hooks/messages` 에 `key`(원래 글 하나), `actions`(`act_`·`sec_`·`mlops_` 버튼, 확인 문구), `origin`(원래 글, 챗봇에게 돌려줄 값). 같은 `key` 면 한 줄을 고칩니다.
- 카드 고치기: `{"key": "...", "update_only": true, ...}` 는 그 key 의 글을 모든 채널에서 고칩니다 (제목·라벨은 그대로).
- 채널에 묶인 토큰은 버튼·원래 글·고치기를 넣을 수 없습니다.

### 격리된 파드 (보기만)

kube-chatops 처럼 보안 탐지로 파드를 격리하는 도구가 `security.kube-chatops/quarantine` 라벨을 붙이면, 보안 화면의 **격리된 파드** 탭에 최근 7일의 격리가 나옵니다.
격리 근거(`security.kube-chatops/reason`), 시각(`…/quarantined-at`), 원래 앱(`…/original-labels`), 지금 상태(격리 중, 지워짐, 풀림)를 보이고, 격리 전 워크로드의 격리 앞뒤 재연과 격리 직후의 파드로 잇습니다.
라벨과 어노테이션은 이미 모으는 메타데이터라 따로 수집하지 않으며, 볼 수 있는 파드만 나옵니다 (`GET /api/v1/quarantine`). 채널의 알림·챗봇 글이 가리키는 파드(`namespace`·`pod` 라벨)가 격리됐으면 카드에 🔒 표시가 붙습니다.
카드의 **사건 경과**는 한 격리의 흐름을 시각 순으로 잇습니다: 셸에서 실행한 명령(컨테이너 밖에서 들어온 `kubectl exec` 인지까지), Tetragon 이 막은 실행(대상, 정책, 프로세스 종료·호출 거부·기록만), 같은 파드를 가리키는 알림과 챗봇 조사·조치 글, 격리, ReplicaSet 이 띄운 새 파드, 삭제 (`GET /api/v1/quarantine/{uid}`, `GET /api/v1/channel-messages`).
실행한 명령줄은 로그와 같이 다뤄 그 파드의 **로그 보기** 권한이 있어야 보이고, 알림·챗봇 글은 볼 수 있는 채널의 것만 나옵니다. Tetragon 이벤트는 `LOKI_URL` 을 설정해야 보입니다.
격리 도구는 쿠버네티스 Event 를 남기지 않으므로, backend 가 격리 라벨이 처음 보인 관측에서 파드마다 경고 이벤트(`Quarantined`, 보고자 `kubescope (격리 라벨)`)를 하나 만들어 이벤트 화면과 재연에 보입니다. 격리로 ReplicaSet 이 놓아 준 파드도 워크로드 재연에 남습니다. 또 격리된 파드는 수집기가 오류(`Quarantined`)로 기록하므로 개요·워크로드 목록·변경 이력에도 드러나고, 파드 목록 이름 옆에 🔒 격리 표시가, 개요 맨 위에 격리 중인 파드 안내가 붙습니다.
KubeScope 는 격리하거나 풀거나 지우지 않습니다. 지우기는 챗봇 글의 ‘격리 파드 삭제’ 버튼(`channel.act`)으로 합니다.

## 만들어지는 것

**`deploy/cluster` (클러스터 관리자가 적용)**

| 종류 | 이름 | 왜 |
|---|---|---|
| Namespace | `kubescope` | KubeScope가 도는 곳. Pod Security `baseline` 강제, `restricted` 경고 |
| Namespace | `kubescope-users` | 사용자 신원의 이름만 있는 곳. 여기엔 아무것도 만들지 않습니다 (정책이 막습니다) |
| ClusterRole, ClusterRoleBinding | `kubescope-agent` | agent의 읽기 권한 |
| ClusterRoleBinding | `kubescope-agent-catalog` | 4단계에서 만드는 역할을 agent에 연결 |
| Role, RoleBinding | `kubescope-users/kubescope-live-impersonate` | `live` 가 사용자 신원을 대신하는 권한 |
| ClusterRole | `kubescope-user-*` (16개) | 사용자 신원에 연결할 역할. 보기, 로그, ConfigMap·Secret 읽기, 재시작, 수정, 터미널 등 |
| ClusterRole | `kubescope-user-root` | 최고 관리자만 받는 표시 역할 (보호 네임스페이스용) |
| ClusterRole, ClusterRoleBinding | `kubescope-access` | `binder` 의 권한 |
| ValidatingAdmissionPolicy (+Binding) | `kubescope-users-no-identities` | `kubescope-users` 에 진짜 ServiceAccount나 Pod를 만들지 못하게 |
| ValidatingAdmissionPolicy (+Binding) | `kubescope-users-changes` | 사용자 신원이 바꿀 수 있는 것을 좁힘 |
| ValidatingAdmissionPolicy (+Binding) | `kubescope-access-manager` | `binder` 가 만들 수 있는 RoleBinding을 좁힘 |

**`deploy/install` (네임스페이스 `kubescope`)**

| 종류 | 이름 |
|---|---|
| StatefulSet, Service | `postgres` (PVC `data-postgres-0`, 5Gi) |
| Deployment, Service | `backend`, `agent`, `live`, `web` |
| Deployment | `binder` |
| ServiceAccount | `kubescope-agent`, `kubescope-live`, `kubescope-access` |
| Job, ConfigMap | `app-db-role-N`, `live-db-role-N`, `binder-db-role-N` (부품마다 DB 계정과 권한을 따로 만듭니다) |
| NetworkPolicy | 부품 사이에 필요한 길만 엽니다 |
| Ingress 또는 HTTPRoute | `kubescope` |

부품마다 DB 계정이 다릅니다. backend는 표를 가진 일반 계정이고, live는 로그인과 권한을 읽고 감사 기록을 쓰기만 하며, binder는 권한을 읽고 자기 상태만 씁니다. 하나가 뚫려도 다른 부품의 일까지 할 수 없게 하려는 것입니다.

## 권한 이야기

KubeScope를 설치하는 것은 클러스터에 꽤 강한 권한을 들이는 일입니다. 무엇이 어디까지 할 수 있는지 숨김없이 적습니다.

### agent: 읽기만

`deploy/kubescope-agent/rbac.yaml` 에 적힌 종류를 get, list, watch 합니다. **Secret은 목록에도 없고, agent 설정으로도 수집하지 않습니다.** ConfigMap은 이름과 소유자만 보내고 값은 버립니다. 그 밖에도 비밀이 섞일 수 있는 곳(어노테이션의 last-applied, StorageClass의 parameters, ServiceAccount의 Secret 이름 등)은 agent가 보내기 전에 버립니다. RBAC 객체는 모으지만 최고 관리자에게만 보여 줍니다. 다른 사람의 권한이 드러나기 때문입니다.

### live: 사용자 신원으로만

`live` 는 사람마다 `system:serviceaccount:kubescope-users:u-<사용자 ID>` 라는 신원으로 API 서버에 요청합니다. 실제 ServiceAccount나 토큰은 만들지 않고 이름만 대신(impersonate)합니다. `live` 자신에게는 이 대신하기 권한 말고는 아무 권한이 없습니다. 그래서 어떤 사람이 무엇을 할 수 있는지는 **그 신원에 연결된 RoleBinding** 이 정합니다.

ConfigMap·Secret 값, 로그, YAML은 요청할 때 그 자리에서 읽어 보여 주고, 저장하거나 로그에 남기지 않습니다. 감사 기록에는 누가 어느 것의 어떤 키를 봤는지만 남습니다.

### binder: 정해진 역할만, 정해진 곳에만

화면에서 "dev 그룹에게 team-a 네임스페이스의 재시작" 을 주면, `binder` 가 그 그룹 사람들의 신원에 `kubescope-user-workload-restart` 를 연결하는 RoleBinding을 만듭니다. 권한을 거두거나 기한이 지나면 지웁니다. `*` 나 `team-*` 로 주면 나중에 생긴 네임스페이스에도 따라 붙습니다. ClusterRoleBinding은 만들지 않습니다.

`binder` 가 뚫렸을 때를 생각해 admission 정책 `kubescope-access-manager` 가 다음만 허락합니다.
- `kubescope-user-` 로 시작하는 정해진 역할만
- 대상은 `kubescope-users` 의 사용자 신원만
- 이름과 표시(`app.kubernetes.io/managed-by=kubescope-access`)가 정해진 꼴일 때만

### 보호하는 네임스페이스

`kube-system`, `kube-public`, `kube-node-lease`, `kubescope`, `kubescope-users` 다섯 곳에는 **최고 관리자만** 권한이 연결됩니다. 일반 사용자에게 `*` 로 줘도 이 다섯은 빠집니다. 정책 `kubescope-users-changes` 는 이 다섯 곳에서의 변경과 터미널을 최고 관리자의 표시 역할(`kubescope-user-root`)이 있을 때만 허락합니다. 목록을 바꾸려면 `deploy/kubescope-access/policy.yaml`, `deploy/kubescope-live/changes-policy.yaml`, `internal/backend/access/cluster.go`, `web/src/lib/policy.ts` 를 함께 고쳐야 합니다 (시험이 서로 같은지 확인합니다).

### 사용자 신원이 바꿀 수 있는 것

RBAC만으로는 "재시작은 되고 이미지 변경은 안 되는" 식의 구분을 할 수 없습니다. 둘 다 `patch` 이기 때문입니다. 그래서 `kubescope-users-changes` 정책이 사용자 신원의 변경을 한 번 더 봅니다. 재시작은 재시작 어노테이션만, 크기 조정은 replicas만 바꿀 수 있습니다. 호스트에 닿는 Pod(hostPath, hostNetwork, privileged 등)는 만들거나 그렇게 고칠 수 없습니다. attach, port-forward, proxy는 막혀 있습니다. 자세한 규칙은 `deploy/kubescope-live/changes-policy.yaml` 에 주석과 함께 있습니다.

## 사용자와 권한 나눠 주기

화면의 **권한 관리** 에서 합니다.

1. **사용자 만들기**: 이름을 정하고 **초대 링크** 를 만들어 전해 줍니다. 받은 사람이 링크를 열어 아이디와 비밀번호를 정합니다. 링크는 한 번만 쓸 수 있습니다.
2. **그룹** 을 만들어 사람을 묶어 두면 권한을 한꺼번에 주기 쉽습니다.
3. **권한 주기**: 누구에게(사용자나 그룹), 무엇을(보기, 로그, ConfigMap 값, 재시작, 터미널 등), 어디서(네임스페이스, `team-*`, `*`, 또는 특정 리소스 이름)를 고릅니다. 바꾸는 권한은 기한이 있어야 하고 최대 30일입니다.
   - **한 번에 고르기**(기본): 네임스페이스·종류·동작을 여러 개 고릅니다. "앱 운영에 쓰는 것", "워크로드", "네트워크" 같은 종류 묶음과 "보기만", "문제 확인", "운영", "개발" 같은 동작 묶음을 누르면 한꺼번에 들어갑니다. 앱 하나(예: Deployment `web`)를 고르면 그 앱이 만든 Pod, 연결된 Service·Ingress·ConfigMap·HPA 를 관계 그래프에서 찾아 함께 줍니다(뺄 수 있습니다). 오른쪽 요약에서 줄 권한의 수, 맞지 않아 빠진 조합, 이미 받은 것을 확인합니다. 한 번에 300개까지 줄 수 있습니다.
   - **하나씩 고르기**: 대상 하나씩 정확히 고릅니다.
   - **YAML·JSON**: 정책 글을 직접 씁니다. 쓰는 자리에 맞는 값을 추천합니다. `namespace:` 옆에서 `de` 까지 치면 `demo` 가 흐리게 보이고 Tab 으로 넣고, `name:` 에서는 같은 대상에 적은 네임스페이스와 종류로 실제 이름을 찾습니다. 항목과 동작은 "쓸 수 있는 항목과 동작 보기" 표에 뜻과 예가 있습니다.
   - 받은 권한은 네임스페이스와 대상으로 묶어서 보여 주고(묶어 보기), 동작 칩의 ×로 거둡니다. 하나씩 보기에서는 쿠버네티스 권한(RBAC) 연결 상태를 자세히 봅니다.
4. **역할로 주기**: 자주 주는 묶음은 **역할** 탭에서 미리 만들어 둡니다 (예: 보기 전용, 개발자, 운영자). 대상의 네임스페이스를 "할당할 때 정함"(`{namespace}`)으로 두면 같은 역할을 네임스페이스마다 줄 수 있습니다. 사람이나 그룹의 상세에서 **역할 할당** 으로 역할, 네임스페이스, 만료를 고르면 항목마다 권한이 생깁니다.
   - 역할을 고치면 받은 사람 모두에게 반영됩니다. 늘어난 항목은 고친 사람의 권한으로 주므로, 받은 사람 가운데 그 항목을 줄 수 없는 대상이 있으면 고치지 않습니다. 줄어든 항목은 거둡니다.
   - 역할에는 만드는 사람이 나눠 줄 수 있는 권한만 담을 수 있고(쿠버네티스 RBAC 의 escalate 와 같은 생각), 할당할 때도 할당하는 사람이 모두 줄 수 있어야 합니다. 바꾸는 동작이 든 역할은 할당할 때 만료(최대 30일)를 정합니다.
   - 역할로 받은 권한은 하나씩 거둘 수 없고 할당을 거둡니다. 할당이 남은 역할은 지울 수 없습니다. 직접 주기와 역할은 함께 쓸 수 있습니다.
   - 역할 관리 권한은 `role.view`(보기), `role.manage`(만들기·고치기·지우기)이고, 관리 영역마다 줍니다. 권한을 줄 수 있는 관리자에게는 자기 영역과 위 영역의 역할이 보입니다.
5. 저장하면 `binder` 가 몇 초 안에 RoleBinding을 맞춥니다. 권한 관리 화면 위쪽에서 `binder` 가 마지막으로 언제 맞췄는지, 실패한 것이 있는지 볼 수 있습니다.

**권한 요청** 탭에서는 사용자가 대상, 할 일, 쓸 시간(30분~24시간), 이유를 적어 요청합니다. 그 권한을 줄 수 있는 다른 관리자가 승인하면 그 시간 동안만 쓸 수 있는 권한이 생기고, 자기 요청은 승인할 수 없습니다. 24시간 안에 결정하지 않으면 요청이 만료됩니다. 터미널처럼 위험한 권한을 상시로 주지 않고 필요할 때만 쓰게 할 때 좋습니다.

요청이 기다리고 있다는 것을 알리려면 `deploy/components/prometheus` 의 규칙 `KubeScopeAccessRequestPending` 을 씁니다. backend 가 기다리는 요청 수를 메트릭 `kubescope_access_requests_pending` 으로 내보내고(30초마다 셈), 0보다 크면 Alertmanager 가 정한 곳(Slack 등)으로 알립니다. 누가 무엇을 요청했는지는 알림에 넣지 않습니다. Prometheus 의 `ruleSelector` 에 맞는 레이블(예: kube-prometheus-stack 의 `release`)을 덧씌우기에서 붙이고, `runbook_url` 에 요청 화면(`https://<주소>/access?view=requests`)을 적으면 알림에서 바로 열 수 있습니다.

**관리 영역** 을 만들면 팀마다 하위 관리자를 둘 수 있습니다. 하위 관리자는 자기 영역의 사람에게, 자기가 가진 것까지만 줄 수 있습니다.

**ConfigMap과 Secret** 은 "키 이름 보기" 와 "값 보기" 가 나뉘어 있고, 키 단위로 줄 수도 있습니다. Secret 값은 **전체 종류 → Secret** 에서 네임스페이스를 고르고 **키 보기**, **값 보기** 를 차례로 누르면 볼 수 있습니다. 볼 때마다 감사 기록에 남습니다.

**터미널** 은 컨테이너가 할 수 있는 모든 것을 할 수 있게 해 줍니다. 그 Pod의 Secret, 환경 변수, ServiceAccount를 쓸 수 있습니다. 꼭 필요한 사람에게 짧은 기한으로 주세요. Enter로 보낸 명령은 줄 단위로 감사 기록에 남고, 기록하지 못하면 그 명령은 실행되지 않고 터미널이 닫힙니다. 출력은 남기지 않습니다.

### OIDC로 로그인하기

자체 로그인 대신 Keycloak 같은 OIDC 제공자를 쓸 수 있습니다. backend와 live **둘 다** 에 같은 값을 넣고 `AUTH_LOCAL` 을 뺍니다.

| 환경 변수 | 값 |
|---|---|
| `OIDC_ISSUER` | 발급자 주소 |
| `OIDC_CLIENT_ID`, `OIDC_CLIENT_SECRET` | 클라이언트. 비밀은 Secret에서 `valueFrom` 으로 넣습니다 |
| `OIDC_ALLOWED_GROUP` | 이 그룹에 있는 사람만 들어올 수 있습니다 |
| `ACCESS_ROOT_SUBJECT` | (backend만, 선택) 최고 관리자가 아직 없을 때 이 계정을 첫 최고 관리자로 만듭니다 |

OIDC에서도 KubeScope 사용자와 로그인 계정은 초대 링크로 연결합니다. 그룹에 있다고 저절로 사용자가 되지는 않습니다.

## 설정

자주 바꾸는 것만 적습니다. 나머지는 각 `cmd/*/main.go` 위쪽 주석과 `docs/api.md` 에 있습니다.

| 부품 | 환경 변수 | 기본값 | 뜻 |
|---|---|---|---|
| backend | `RETENTION_DAYS` | `7` | 이벤트와 변경 이력을 두는 날 수. `0` 이면 지우지 않습니다 |
| backend | `USAGE_RETENTION_HOURS` | `48` | Pod 사용량을 두는 시간 |
| backend | `PROMETHEUS_URL` | 없음 | 있으면 48시간보다 앞의 사용량(보존 기간까지)과 노드 사용 추이를 Prometheus 에서 읽습니다 (예: `http://kube-prometheus-kube-prome-prometheus.monitoring.svc:9090`). backend 가 Prometheus 의 9090 에 닿아야 하고(`deploy/components/prometheus` 의 NetworkPolicy), Prometheus 쪽에 들어오는 정책이 있으면 kubescope 의 backend 를 허용해야 합니다. cAdvisor(kubelet)와 node-exporter 를 긁고 있어야 합니다 |
| backend | `LOKI_URL`, `TETRAGON_LOKI_SELECTOR` | 없음 | 있으면 격리된 파드의 경과에 Tetragon 이벤트(셸에서 실행한 명령, 정책이 막은 실행과 그 조치)를 Loki 에서 읽어 넣습니다. 셀렉터는 Tetragon 의 JSON 이벤트 줄이 있는 스트림입니다 (예: `{namespace="kube-system", container="export-stdout"}`). 파드 하나, 격리 전 2시간~격리 뒤 30분, 2000줄까지만 읽습니다. backend 가 Loki 의 3100 에 닿아야 합니다(`deploy/components/loki` 의 NetworkPolicy) |
| backend, live | `CLIENT_IP_HEADER` | 없음 | 감사 기록에 남길 접속 IP의 헤더 (예: `X-Forwarded-For`). **믿을 수 있는 프록시가 덮어쓰는 헤더만** 쓰세요 |
| agent | `KUBESCOPE_EXTRA_RESOURCES` | `all` | 기본 종류 말고 더 볼 종류. 쉼표로 이름을 적거나 `all`. 없는 CRD나 권한 없는 종류는 건너뜁니다 |
| agent | `KUBESCOPE_EXCLUDE_NAMESPACES` | `kube-public,kube-node-lease` | 지켜보지 않을 네임스페이스 |
| agent | `KUBESCOPE_QUARANTINE_LABELS` | `security.kube-chatops/quarantine` | 값이 `true` 면 격리로 보는 라벨 키 (쉼표로 여럿). 격리된 파드는 컨테이너가 멀쩡해도 오류(`Quarantined`)로 기록됩니다. `-` 면 끕니다 |
| agent | `KUBESCOPE_EXCLUDE_RESOURCES` | `secrets` | 지켜보지 않을 종류. `secrets` 는 빼지 마세요 |
| agent | `KUBESCOPE_CATALOG_EXCLUDE` | `reports.kyverno.io` | 전체 종류 화면에서 뺄 것 (`그룹` 이나 `그룹/리소스`) |
| agent | `KUBESCOPE_NODE_METRICS`, `KUBESCOPE_POD_METRICS` | `true` | 사용량 수집 (metrics-server 필요) |

설정을 바꿀 때는 `deploy/base` 를 직접 고치기보다 `deploy/install/kustomization.yaml` 에 `patches` 를 더하는 편이 업그레이드할 때 편합니다. 이 저장소를 만든 사람의 설정(`deploy/kubescope`)이 그렇게 만든 예입니다.

**감사 기록은 자동으로 지우지 않습니다.** `RETENTION_DAYS` 는 이벤트와 변경 이력만 정리합니다. 감사 기록에는 터미널에서 입력한 명령도 들어 있으니, 오래 두고 싶지 않다면 DB에서 직접 정리하는 절차를 정해 두세요.

## 업그레이드와 삭제

**업그레이드**: 저장소를 새로 받고 1단계와 3단계를 다시 적용합니다. 역할이나 정책이 바뀌는 업그레이드는 `deploy/cluster` 를 **먼저** 적용해야 합니다. 새 부품이 새 역할을 쓰기 때문입니다. DB 표는 backend가 시작하면서 맞춥니다.

**삭제**:
```sh
kubectl delete -k deploy/install
# binder가 만든 사용자 바인딩 (모든 네임스페이스)
kubectl delete rolebindings -A -l app.kubernetes.io/managed-by=kubescope-access
kubectl delete -k deploy/cluster
kubectl delete clusterrole kubescope-agent-catalog   # 4단계에서 만들었다면
```
PVC `kubescope/data-postgres-0` 은 StatefulSet을 지워도 남습니다. 기록까지 지우려면 네임스페이스와 함께 지워집니다 (`deploy/cluster` 삭제). **되돌릴 수 없으니** 먼저 백업하세요.

## 문제가 생기면

| 증상 | 볼 곳 |
|---|---|
| 로그인 화면에서 넘어가지 않음 | `PUBLIC_URL` 이 브라우저 주소와 정확히 같은지 (끝의 `/`, 포트까지). backend와 live가 같은 값인지 |
| 화면은 뜨는데 "API 없음" 같은 오류 | 인그레스가 `/api/` 를 backend로, `/api/v1/live/` 를 live로 보내는지 |
| agent가 Ready가 되지 않음 | `kubectl -n kubescope logs deploy/agent`. API 서버로 나가는 네트워크 정책, agent의 ClusterRole |
| 어떤 종류가 안 보임 | agent 로그의 "추가 종류를 건너뜀" 줄에 이유(API 서버에 없음, 권한 없음)가 있습니다 |
| 전체 종류 화면에 "권한 없음" | 4단계의 역할을 만들지 않았거나, 그 뒤에 설치한 CRD |
| 권한을 줬는데 "쿠버네티스 권한(RBAC)으로는 할 수 없습니다" | 권한 관리 화면 위쪽의 binder 상태. `kubectl -n kubescope logs deploy/binder` |
| 보호 네임스페이스에서 일반 사용자가 안 됨 | 의도한 동작입니다. 최고 관리자만 됩니다 |
| 터미널이 금방 끊김 | 인그레스의 WebSocket 읽기 제한 시간 (`ingress.yaml` 의 주석) |

## 알고 써야 할 것

- `live` 가 뚫리면 사용자들이 받은 모든 권한을 쓸 수 있습니다. 넓게 줄수록 피해도 넓어집니다. 그래서 바꾸는 권한은 기한을 두게 했습니다.
- backend나 DB가 뚫리면 가짜 세션이나 권한을 만들 수 있습니다. 이때도 한도는 admission 정책과 보호 네임스페이스입니다.
- 수정·만들기 권한이 있는 사람은 그 네임스페이스의 Secret을 Pod에 넣어 읽을 수 있습니다. 쿠버네티스 자체가 그렇습니다. 만들기는 `default` ServiceAccount만 쓸 수 있게 막아 두었으니, **`default` 에는 권한을 연결하지 마세요.**
- 사용자 신원은 `system:serviceaccounts`, `system:authenticated` 그룹에도 들어갑니다. 이 그룹들에 바인딩을 걸면 KubeScope 사용자 모두에게 적용됩니다.
- `cluster-admin` 처럼 `*` 가 들어간 역할을 사용자 신원에 직접 연결하면 정책 일부를 지나칠 수 있습니다. 권한은 KubeScope 화면에서만 주세요.

## 개발

```sh
go test ./...                           # PostgreSQL 시험은 KUBESCOPE_TEST_DSN 이 있을 때만
cd web && pnpm install && pnpm test
```

API는 `docs/api.md`, 권한 설계는 `deploy/kubescope-live/README.md` 와 `deploy/kubescope-access/README.md` 에 있습니다.
