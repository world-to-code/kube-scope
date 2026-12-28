---
title: "사용자와 권한 나눠 주기"
description: "사용자·그룹·권한, 감사 기록, 로그인"
sidebar:
  order: 3
---

## 권한 나눠 주기

왼쪽 메뉴 **관리 › 권한** 에서 합니다. 탭은 사용자와 그룹, 역할, 권한 요청, 내 권한입니다.

```mermaid
flowchart TB
  A([관리자]) -->|"누구에게, 무엇을, 어디서"| K[KubeScope 권한]
  K --> BD[binder]
  BD -->|몇 초 안에| RB["RoleBinding<br/>사용자 신원에"]
  U([사용자]) -->|화면에서 요청| LV[live]
  LV -->|"① KubeScope 권한 확인"| K
  LV -->|"② 사용자 신원으로 요청"| API[("API 서버<br/>RBAC 확인")]
  RB -.-> API
```

권한을 화면에서 주면 쿠버네티스 RBAC 이 따라옵니다. 사람마다 kubeconfig 나 토큰을 나눠 줄 필요가 없습니다.

1. **사용자 만들기**: 이름을 정하고 **초대 링크** 를 만들어 전해 줍니다. 받은 사람이 링크를 열어 아이디와 비밀번호를 정합니다. 링크는 한 번만 쓸 수 있습니다.
2. **그룹** 을 만들어 사람을 묶어 두면 권한을 한꺼번에 주기 쉽습니다.
3. **권한 주기**: 사람이나 그룹의 상세에서 **권한 주기·고치기** 를 누릅니다. 이미 받은 권한도 같은 창에서 고칩니다.

   ![권한 주기: 왼쪽에서 분류, 가운데에서 대상과 권한을 고르고, 오른쪽에서 줄 권한과 기간을 확인합니다](../../../assets/screens/grant.png)

   - **분류**(왼쪽): 리소스, 노드, kubectl 터미널, 채널, 감사 기록, 보안 관제, 사용자·권한 관리, 설정.
   - **대상**(가운데 위): 이름으로 찾아 여러 개를 고르거나, 네임스페이스로 고릅니다. 워크로드를 고르면 그 워크로드가 만든 Pod 까지 함께 주고, 이어진 Service 나 ConfigMap 을 더할 수 있습니다.
   - **권한**(가운데 아래): 권한마다 되는 일이 한 줄로 적혀 있습니다. "보기만", "문제 확인", "운영", "개발" 묶음을 누르면 한꺼번에 들어갑니다.
   - **줄 권한**(오른쪽): 고른 것이 대상마다 쌓입니다. 바꾸는 권한은 기간을 꼭 정하고 최대 30일입니다.
   - **YAML·JSON**: 정책 글을 직접 씁니다. 쓰는 자리에 맞는 값을 추천하고 Tab 으로 넣습니다.
4. **역할로 주기**: 자주 주는 묶음은 **역할** 탭에서 미리 만들어 둡니다 (예: 보기 전용, 개발자, 운영자). 대상의 네임스페이스를 "할당할 때 정함"(`{namespace}`)으로 두면 같은 역할을 네임스페이스마다 줄 수 있습니다. 사람이나 그룹의 상세에서 **역할 할당** 으로 역할, 네임스페이스, 만료를 고르면 항목마다 권한이 생깁니다.
   - 역할을 고치면 받은 사람 모두에게 반영됩니다. 늘어난 항목은 고친 사람의 권한으로 주므로, 받은 사람 가운데 그 항목을 줄 수 없는 대상이 있으면 고치지 않습니다. 줄어든 항목은 거둡니다.
   - 역할에는 만드는 사람이 나눠 줄 수 있는 권한만 담을 수 있고(쿠버네티스 RBAC 의 escalate 와 같은 생각), 할당할 때도 할당하는 사람이 모두 줄 수 있어야 합니다. 바꾸는 동작이 든 역할은 할당할 때 만료(최대 30일)를 정합니다.
   - 역할로 받은 권한은 하나씩 거둘 수 없고 할당을 거둡니다. 할당이 남은 역할은 지울 수 없습니다. 직접 주기와 역할은 함께 쓸 수 있습니다.
   - 역할 관리 권한은 `role.view`(보기), `role.manage`(만들기·고치기·지우기)이고, 관리 영역마다 줍니다. 권한을 줄 수 있는 관리자에게는 자기 영역과 위 영역의 역할이 보입니다.
5. 저장하면 `binder` 가 몇 초 안에 RoleBinding 을 맞춥니다. 최고 관리자는 권한 화면 위쪽에서 `binder` 가 마지막으로 언제 맞췄는지, 실패한 것이 있는지 볼 수 있습니다.

## 권한 요청

```mermaid
stateDiagram-v2
  [*] --> 기다림: 사용자가 요청 (대상, 할 일, 30분~24시간, 이유)
  기다림 --> 승인: 다른 관리자가 승인
  기다림 --> 만료: 24시간 안에 결정 없음
  기다림 --> 취소: 거절하거나 요청을 거둠
  승인 --> 쓰는_중: 정한 시간 동안 권한
  쓰는_중 --> [*]: 시간이 지나면 거둠
```

**권한 요청** 탭에서는 사용자가 대상, 할 일, 쓸 시간(30분~24시간), 이유를 적어 요청합니다. 그 권한을 줄 수 있는 다른 관리자가 승인하면 그 시간 동안만 쓸 수 있는 권한이 생기고, 자기 요청은 승인할 수 없습니다. 24시간 안에 결정하지 않으면 요청이 만료됩니다. 터미널처럼 위험한 권한을 상시로 주지 않고 필요할 때만 쓰게 할 때 좋습니다.

요청이 기다리고 있다는 것을 알리려면 `deploy/components/prometheus` 의 규칙 `KubeScopeAccessRequestPending` 을 씁니다. backend 가 기다리는 요청 수를 메트릭 `kubescope_access_requests_pending` 으로 내보내고(30초마다 셈), 0보다 크면 Alertmanager 가 정한 곳(Slack 등)으로 알립니다. 누가 무엇을 요청했는지는 알림에 넣지 않습니다. Prometheus 의 `ruleSelector` 에 맞는 레이블(예: kube-prometheus-stack 의 `release`)을 덧씌우기에서 붙이고, `runbook_url` 에 요청 화면(`https://<주소>/access?view=requests`)을 적으면 알림에서 바로 열 수 있습니다.

## 관리 영역

**관리 영역** 을 만들면 팀마다 하위 관리자를 둘 수 있습니다. 하위 관리자는 자기 영역의 사람에게, 자기가 가진 것까지만 줄 수 있습니다.

## 화면 나눠 주기

감사 기록, 보안 관제, 채널, 설정은 최고 관리자가 아니어도 맡길 수 있습니다. 받은 사람에게만 그 메뉴가 보입니다.

- **채널**: 채널 하나만 고를 수 있고, 네임스페이스·심각도·출처로 볼 수 있는 알림을 좁힐 수 있습니다. 좁힌 사람에게는 맞는 알림과 그 답글만 보입니다.
- **감사 기록**: 하위 관리 영역에서 받으면 그 영역 사람들이 남긴 기록만 보입니다. 챗봇 질문의 내용은 `audit.questions.view` 가 따로 있어야 보입니다.
- **보안 관제**: 경보 보기, 처리하기, 이벤트 찾기, 규칙 고치기를 나눠 줍니다.
- **설정**: 비용 단가, 클러스터 등록, GitHub 연결을 하나씩 줍니다.

## 조심해서 줄 권한

**ConfigMap 과 Secret** 은 "키 이름 보기" 와 "값 보기" 가 나뉘어 있고, 키 단위로 줄 수도 있습니다. Secret 값은 **전체 종류 → Secret** 에서 네임스페이스를 고르고 **키 보기**, **값 보기** 를 차례로 누르면 볼 수 있습니다. 볼 때마다 감사 기록에 남습니다.

**터미널** 은 컨테이너가 할 수 있는 모든 것을 할 수 있게 해 줍니다. 그 Pod 의 Secret, 환경 변수, ServiceAccount 를 쓸 수 있습니다. 꼭 필요한 사람에게 짧은 기한으로 주세요. Enter 로 보낸 명령은 줄 단위로 감사 기록에 남고, 기록하지 못하면 그 명령은 실행되지 않고 터미널이 닫힙니다. 출력은 남기지 않습니다.

## 줄 수 있는 권한

권한은 "누가, 무엇을, 어디서" 로 이뤄집니다. "어디서" 는 네임스페이스, 종류(API 그룹과 리소스), 이름이고, 이름 대신 워크로드(`apps/deployments/web`)를 적으면 그 워크로드가 만든 Pod 까지 따라갑니다. 실시간 조회와 변경에 필요한 쿠버네티스 역할은 권한을 주면 `binder` 가 알아서 연결하므로 RBAC 을 따로 줄 필요가 없습니다.

| 권한 | 할 수 있는 일 |
|---|---|
| `resource.view` | 지금 상태, 관계, 전체 종류의 항목 보기 |
| `resource.history`, `resource.events` | 과거 시점·변화 기록·재연, 그리고 Event 보기 |
| `pod.metrics`, `pod.logs` | Pod 사용량, 로그 보기 |
| `resource.yaml.view` | YAML 보기 (비밀일 수 있는 값은 가림) |
| `configmap.keys.view`, `configmap.values.view` | ConfigMap 의 키 이름, 값 보기 (키 단위로 줄 수 있음) |
| `secret.view`, `secret.values.view` | Secret 의 목록, 키와 값 보기 |
| `workload.restart`, `workload.scale` | 재시작, 크기 조정 |
| `node.cordon` | 노드 배치 멈춤·재개. 범위는 종류 `nodes` 와 노드 이름이고, 네임스페이스는 비웁니다 |
| `node.logs` | 노드의 kubelet, 컨테이너 런타임 로그 보기. 쿠버네티스 역할의 `nodes/proxy` 는 kubelet API 전체(Pod exec 포함)로 가는 문이라, 읽기지만 만료를 꼭 정합니다 |
| `node.shell` | 긴급 노드 셸 (노드의 root). 바로 줄 수 없고, 역할에도 넣지 못합니다. 권한 요청(30분까지)을 다른 사람이 승인해야 생깁니다. 최고 관리자는 요청 없이 씁니다 |
| `node.drain` | 노드 비우기 (배치 멈춤 포함). 노드의 Pod 를 eviction 으로 옮깁니다. 쿠버네티스 역할은 모든 Pod 의 eviction 에 열리고, 어느 Pod 인지는 KubeScope 가 노드로 좁힙니다 |
| `configmap.values.edit`, `resource.patch`, `resource.create`, `resource.delete` | ConfigMap 값 수정, YAML 수정, 만들기, 삭제 |
| `pod.exec` | 터미널 접속 |
| `terminal.kubectl` | 브라우저의 kubectl 터미널. 네임스페이스마다 줍니다. 명령마다 맞는 권한도 있어야 합니다 |
| `channel.view`, `channel.ask`, `channel.act` | 채널 글 보기, 챗봇에게 묻기, 챗봇 조치 승인. 채널 하나나 알림 범위로 좁힐 수 있습니다 |
| `channel.edit`, `channel.hook`, `channel.manage` | 채널의 이름과 받는 조건, 받는 토큰, 만들기·지우기 |
| `audit.view`, `audit.questions.view` | 감사 기록, 챗봇 질문의 내용 보기 |
| `siem.alert.view`, `siem.alert.manage`, `siem.event.view`, `siem.rule.manage` | 보안 경보 보기와 처리, 보안 이벤트 찾기, 탐지 규칙 |
| `setting.cost`, `setting.clusters`, `setting.github` | 비용 단가, 클러스터 등록, GitHub 연결 |
| `role.*`, `user.*`, `group.*`, `unit.*`, `grant.*` | 관리 권한. 네임스페이스가 아니라 관리 영역마다 줍니다 |

클러스터를 바꾸는 권한(재시작부터 터미널까지, 그리고 `channel.act`)은 줄 때 만료를 꼭 정해야 합니다. 화면의 "쓸 수 있는 항목과 동작 보기" 에 같은 목록이 뜻과 함께 있고, 정확한 규칙은 `docs/api.md` 에 있습니다.

## 감사 기록

최고 관리자나 `audit.view` 를 받은 사람은 왼쪽 메뉴 **관리 › 감사 기록** 에서 누가 언제 무엇을 했는지 봅니다. 첫 장은 시간·종류·사람으로 나눈 요약이고, 그 아래는 종류별 표입니다: 챗봇 질문(질문마다 챗봇이 부른 도구까지), 조치 버튼, MCP 호출, 권한 변경, 로그인·토큰, 리소스 접근(값·로그·YAML 보기, 변경), 터미널(kubectl·노드·Pod 세션마다 친 명령), 채널 관리. 사람이나 터미널 세션 하나로 좁혀 볼 수 있고, 거부된 시도도 이유와 함께 남습니다. 값, 로그 내용, 터미널 출력은 남기지 않습니다. 접속 IP 를 남기려면 [설정](/kube-scope/operate/configuration/)의 `CLIENT_IP_HEADER` 를 넣습니다.

## 로그인 방식

로그인 방식은 하나만 씁니다. 기본 배포는 **자체 로그인**(`AUTH_LOCAL=true`)이라 따로 준비할 것이 없습니다. 사용자는 초대 링크로 아이디와 비밀번호(15자 이상)를 정하고, 세션은 8시간입니다. 2단계 인증은 없으므로 필요하면 OIDC 를 씁니다.

## OIDC 로 로그인하기

자체 로그인 대신 Keycloak 같은 OIDC 제공자를 쓸 수 있습니다. backend 와 live **둘 다** 에 같은 값을 넣습니다. OIDC 값을 모두 넣으면 `AUTH_LOCAL=true` 가 남아 있어도 자체 로그인은 꺼지고, 일부만 넣으면 부품이 시작하지 않습니다 (설정이 빠졌다고 로그인 없이 열리지 않게 하려는 것입니다).

| 환경 변수 | 값 |
|---|---|
| `OIDC_ISSUER` | 발급자 주소 (`https://...`) |
| `OIDC_CLIENT_ID`, `OIDC_CLIENT_SECRET` | 클라이언트. 비밀은 Secret 에서 `valueFrom` 으로 넣습니다 |
| `OIDC_ALLOWED_GROUP` | 이 그룹에 있는 사람만 들어올 수 있습니다. ID 토큰의 `groups` 값으로 봅니다 |
| `PUBLIC_URL` | 이미 들어 있는 값. 제공자에 등록할 리디렉션 주소는 `<PUBLIC_URL>/api/v1/auth/callback` 입니다 |
| `ACCESS_ROOT_SUBJECT` | (backend 만, 선택) 최고 관리자가 아직 없을 때 이 계정(subject)을 첫 최고 관리자로 만듭니다 |

Helm 으로 설치했다면 `extraEnv` 에 넣습니다. 클라이언트 비밀은 values 에 적지 말고 미리 만든 Secret 을 가리킵니다.

```yaml
extraEnv:
  backend: &oidc
    - { name: OIDC_ISSUER, value: "https://sso.example.com/realms/main" }
    - { name: OIDC_CLIENT_ID, value: kubescope }
    - name: OIDC_CLIENT_SECRET
      valueFrom: { secretKeyRef: { name: kubescope-oidc, key: client-secret } }
    - { name: OIDC_ALLOWED_GROUP, value: kubescope-users }
  live: *oidc
```

OIDC에서도 KubeScope 사용자와 로그인 계정은 초대 링크로 연결합니다. 그룹에 있다고 저절로 사용자가 되지는 않습니다. 첫 최고 관리자는 `ACCESS_ROOT_SUBJECT` 를 쓰거나, 자체 로그인과 같이 `root-link` 명령으로 링크를 만들어 연결합니다. 로그아웃은 KubeScope 세션만 끝내고 제공자의 로그인은 그대로 둡니다.
