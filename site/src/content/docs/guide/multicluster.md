---
title: "여러 클러스터 보기"
description: "다른 클러스터의 agent 를 붙이기"
sidebar:
  order: 6
---

KubeScope 하나로 여러 클러스터를 봅니다. 다른 클러스터에는 agent 만 깔고, 기록과 화면은 본체가 있는 클러스터에 모입니다.

```mermaid
flowchart TB
  subgraph east["다른 클러스터 prod-east"]
    AG1["agent<br/>(클러스터 키)"]
  end
  subgraph west["다른 클러스터 prod-west"]
    AG2["agent<br/>(클러스터 키)"]
  end
  subgraph main["본체 클러스터"]
    GW["TLS 게이트웨이"] -->|"gRPC 9090"| BE[backend]
    AG0[agent] --> BE
    BE --> DB[(PostgreSQL)]
    LV[live] --> API0[("API 서버")]
  end
  AG1 -->|443| GW
  AG2 -->|443| GW
  U([브라우저]) --> BE
  U --> LV
```

다른 클러스터에서는 agent 만 돌고, 지금 값과 바꾸기를 맡는 live 는 본체 클러스터에만 있습니다.

## 붙이는 순서

1. **받는 길 열기 (본체 클러스터).** agent 는 backend 의 gRPC(9090)로 보냅니다. backend 는 TLS 를 하지 않으므로 TLS 를 끝내는 게이트웨이 뒤에 둡니다.
   ```sh
   helm upgrade kubescope charts/kubescope -n kubescope --reuse-values \
     --set ingest.remote.enabled=true --set expose=gateway --set ingest.remote.hostname=ingest.example.com
   ```
   `GRPCRoute` 를 쓰지 않는 인그레스 컨트롤러라면 `backend-ingest` Service(9090, h2c)를 gRPC 로 넘기도록 직접 설정합니다. `ingest.remote.from` 으로 들어올 수 있는 출처(인그레스 컨트롤러의 네임스페이스 등)를 좁힐 수 있습니다.
2. **등록하기.** 최고 관리자나 `setting.clusters` 를 받은 사람이 **연결 → 클러스터** 에서 이름(예: `prod-east`)을 넣고 **등록하고 키 받기** 를 누릅니다. 키는 이때 한 번만 보입니다. KubeScope 는 키의 SHA-256 만 둡니다.
3. **agent 깔기 (다른 클러스터).** 화면에 나온 명령에 차트 버전(본체와 같은 버전)을 붙입니다. 키는 명령줄이나 values 에 두지 않고 Secret 으로 넣습니다.
   ```sh
   kubectl create namespace kubescope
   read -rs KEY && kubectl -n kubescope create secret generic kubescope-agent-key --from-literal=api-key="$KEY"
   helm install kubescope-agent oci://ghcr.io/world-to-code/kube-scope/charts/kubescope-agent --version 0.3.0 -n kubescope \
     --set clusterId=prod-east --set backend.address=ingest.example.com:443
   ```
   agent 는 backend 에 연결돼야 Ready 가 됩니다. 전체 종류 화면의 읽기 권한은 그 클러스터에서도 [본체와 같은 방법](/kube-scope/start/after-install/#전체-종류-화면의-읽기-권한-만들기)으로 따로 만듭니다.
4. **보기.** 상단 바의 **클러스터** 단추에 지금 보는 클러스터가 나옵니다. 누르면 클러스터 목록과 연결 상태가 나옵니다.
   - 연결 상태는 agent 가 2분 안에 보냈으면 연결됨이고, 아니면 마지막으로 받은 때가 나옵니다.
   - 이름을 누르면 그 클러스터로 바꿉니다.
   - 여러 개에 체크하고 **함께 보기** 를 누르면 **클러스터 한눈에**(`/clusters?ids=a,b`)에서 나란히 봅니다.
   - 한눈에 화면의 카드에는 리소스 수와 상태별 수, 경고가 있는 리소스, 문제가 많은 네임스페이스, 마지막 변화가 나옵니다.

## 알고 쓸 것

- **클러스터는 키로 정해집니다.** agent 가 보낸 클러스터 이름은 믿지 않습니다. 키를 지우면(연결 → 클러스터 → 지우기) 그 agent 는 1분 안에 끊기고, 받은 기록은 보존 기간 동안 남습니다.
- **다른 클러스터는 지금 최고 관리자만 봅니다.** 권한(네임스페이스, 종류, 이름)에 아직 클러스터가 없어서, 그대로 넓히면 `shop` 의 권한이 모든 클러스터의 `shop` 을 열게 됩니다.
- **지금 값, 로그, YAML, 바꾸기, 터미널, Secret 보기는 본체 클러스터에서만 됩니다.** live 는 본체 클러스터의 API 서버에만 닿고, 다른 클러스터의 자격 증명을 backend 에 두지 않습니다.
- Prometheus(`prometheus.url`)는 본체 클러스터의 것이라, 다른 클러스터에는 48시간보다 앞의 사용량과 노드 사용 추이가 없습니다.
