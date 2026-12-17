---
title: "할 수 있는 일"
description: "기록 보기, 바로 하기, 알림, 관리, MCP"
sidebar:
  order: 1
---

## 기록으로 되짚기

![장애 화면: 진행 중인 장애와 이유, 시작 시각, 근거](../../../assets/screens/incidents.png)

KubeScope 가 쌓아 둔 기록으로 봅니다. 클러스터에서 이미 사라진 Pod 와 Event 도 보존 기간(기본 7일) 안이면 보입니다.

- **이벤트와 경고를 시간 순서로** 봅니다. 배포 중에 잠깐 나는 readiness 실패처럼 정상적인 것은 따로 표시해서 진짜 문제가 눈에 띄게 합니다.
- **장애를 워크로드별로 묶습니다.** 컨테이너 재시작, 크래시 루프, OOM, 이미지·볼륨·스케줄링 실패, 몇 분 넘게 이어진 준비 안 됨을 언제부터 얼마나 이어졌는지와 함께 보여 줍니다. 배포 중 새 Pod 가 뜨는 동안의 준비 전처럼 곧 회복한 전환은 장애로 세지 않습니다. 판정 규칙은 [장애 판정과 근거](/kube-scope/design/incidents/)에 있습니다.
- **장애마다 근거를 붙입니다.** 그때의 메모리 한도와 사용량, 종료 코드, 상태 검사 실패, CPU 스로틀링, 장애 앞의 이미지·한도·복제본 변경과 그것을 바꾼 도구, 배포, ConfigMap 변경을 모아 "원인", "가능성 높음", "참고" 로 나눕니다. 원인이라고 단정하지는 않습니다.
- **문제 하나의 앞뒤를 봅니다.** 문제가 시작되기 전후의 배포, 설정 변경, 노드·볼륨 문제, 첫 경고, 같은 것을 쓰는 다른 워크로드의 문제를 기록된 관계로 이어 시간 순서로 놓습니다.
- **배포와 장애를 재연합니다.** ReplicaSet 이 생기고 Pod 가 바뀌고 예전 것이 사라지는 과정을 그림으로 다시 재생합니다.
- **과거의 어느 시점으로든 돌아가** 그때의 목록, 관계 그래프, 상세를 봅니다.
- **격리된 파드의 사건 경과**를 봅니다. 보안 도구가 파드를 격리하면 셸에서 실행한 명령, Tetragon 이 막은 실행, 알림, 격리, 새로 뜬 파드를 시각 순으로 잇습니다. [격리된 파드](/kube-scope/guide/channels/#격리된-파드)를 봅니다.

![격리된 파드 탭: 접속, 권한 상승 시도, 차단, 격리가 시간 순으로 놓입니다](../../../assets/screens/security-quarantine.png)

## 지금 상태 살펴보기

![관계 그래프: 네임스페이스 상자 안의 워크로드, Pod, Service, 노드](../../../assets/screens/graph.png)

- 워크로드, Pod, Service, 네트워크 정책 등이 어떻게 이어져 있는지 관계 그래프로 봅니다.
- 클러스터에 설치된 거의 모든 종류(CRD 포함)의 목록과 상태를 봅니다.
- 노드와 Pod 의 CPU·메모리 사용량을 봅니다 (metrics-server 가 있을 때). Prometheus 를 이으면 더 오래된 사용량과 노드 추이도 봅니다.
- Pending 인 Pod 가 어느 노드에 배정될 수 있는지, 나머지 노드는 왜 빠졌는지 다시 계산해 설명합니다.
- 네트워크 정책이 Pod 를 덮고 있는지, 권한이 넓은 Pod, Kyverno 검사 결과, 강한 RBAC 권한을 받은 사람(최고 관리자만)을 보안 화면 한 곳에 모읍니다.

## 화면에서 바로 하기

로그인한 사람의 쿠버네티스 신원으로 API 서버에 요청합니다. KubeScope 권한과 쿠버네티스 RBAC 을 둘 다 통과해야 합니다.

- ConfigMap 과 Secret 값 보기, Pod 로그 보기(이어보기 포함), YAML 보기
- 재시작, 크기 조정, ConfigMap 값 수정, YAML 수정, 만들기, 삭제
- Pod 터미널 접속(exec)

YAML 을 만들거나 고칠 때 편집기가 커서 자리에 올 수 있는 키와 값을 추천합니다. `imagePullPolicy:` 에서는 쓸 수 있는 값을, ConfigMap·Secret·PVC·ServiceAccount 를 가리키는 자리(`configMapRef.name`, `secretKeyRef.name`, `imagePullSecrets`, `claimName`, `serviceAccountName` 등)에서는 그 네임스페이스에 실제로 있는 이름을, `storageClassName`·`priorityClassName`·`runtimeClassName` 에서는 클러스터에 있는 이름을, NetworkPolicy 의 `namespaceSelector` 에서는 네임스페이스 목록을 보여 줍니다. `nodeSelector` 에서는 노드에 있는 라벨 키와 그 값을, 셀렉터(`matchLabels`, Service `selector`, `matchExpressions` 의 키)에서는 그 네임스페이스 Pod 의 라벨을, `tolerations` 에서는 노드의 taint 키와 값을, `image` 에서는 지금 돌고 있는 이미지(같은 저장소의 다른 태그)를 보여 줍니다. Secret 은 이름만 보이고 값은 읽지 않습니다. 흐린 글씨로 보이는 첫 후보는 Tab 으로 넣습니다. 이름은 로그인한 사람이 볼 수 있는 것만 나옵니다.

쓰는 동안 잠깐 멈추면 편집기가 글을 그 종류의 API 서버 스키마로 봅니다 (CRD 포함). 문제가 있는 자리에 밑줄이 생기고, 마우스를 올리면 까닭이 나옵니다. 편집기 위 막대에는 문제 수가 보이고, 누르면 목록이 열립니다.

| 보는 것 | 예 |
|---|---|
| YAML 문법 | 들여쓰기, 같은 키 두 번 |
| 그 자리에 없는 칸 | `imagePullPolice` → "혹시 `imagePullPolicy`?" |
| 형식 | `replicas: "2"` (따옴표 없는 숫자여야 함), `paused: yes` |
| 쓸 수 없는 값 | `strategy.type: Rolling` → 쓸 수 있는 값 `Recreate, RollingUpdate` |
| 빠진 필수 칸 | Deployment `spec` 에 `selector` 가 없음 |

라벨·주석처럼 아무 키나 쓰는 칸, 숫자와 글자를 모두 받는 칸(`targetPort`, `maxSurge`, 메모리 수량), 다른 키도 받는다고 적힌 CRD 칸은 키와 형식을 따지지 않습니다. 이 검사는 먼저 알려 주는 것이고, 적용 전 미리보기의 dry-run 이 API 서버의 최종 판단입니다.

편집기 아래 **추천** 칸은 지금 값이 어떤지 알려 줍니다. **그 줄로** 를 누르면 편집기가 그 자리로 가고, 고칠 수 있는 것은 버튼을 눌러야 넣습니다. 넣은 뒤에도 **확인하기** 를 거쳐야 바뀝니다.

| 추천 | 근거 | 넣기 |
|---|---|---|
| 요청량이 실제 사용과 많이 다름 | 고치는 워크로드 Pod 들의 지난 7일(Prometheus 가 없으면 이틀) 사용량 p95. 하루가 안 되면 권하지 않음 | p95 에 20% 여유, 제한 안에서 |
| 준비 확인(readinessProbe) 없음 | 포트를 여는데 준비 확인이 없음 (Job·CronJob 제외) | 첫 포트에 TCP 확인 |
| 보안 설정 빠짐 | `allowPrivilegeEscalation: false`, `capabilities.drop: [ALL]`, `runAsNonRoot: true` | 하나씩 |
| 이미지가 latest 이거나 태그 없음 | 이미지 글자 | 없음 (고정할 판은 사람이 고름) |
| 참조한 ConfigMap·Secret·PVC·ServiceAccount 를 찾지 못함 | 카탈로그 (볼 수 있는 것만, `optional: true` 는 제외) | 없음 |

Secret 은 수집하지도 저장하지도 않습니다. 볼 권한이 있는 사람이 누른 그 순간에만 API 서버에서 읽어 보여 줍니다.

## 알림 받고 챗봇에게 묻기

Alertmanager 알림과 챗봇의 글을 **채널** 로 받습니다. 채널이나 리소스 상세에서 챗봇에게 물을 수 있고, 챗봇은 묻는 사람의 권한을 넘지 않습니다. [채널](/kube-scope/guide/channels/)을 봅니다.

## 사용자와 권한 관리

- 사용자, 그룹, 관리 영역을 만들고 권한을 줍니다. 화면에서 권한을 주면 쿠버네티스 RBAC 이 따라오므로, 사람마다 kubeconfig 나 토큰을 나눠 줄 필요가 없습니다.
- 필요한 사람이 권한을 요청하고 다른 관리자가 승인하면, 정한 시간(최대 24시간) 동안만 씁니다.
- 권한을 주기 전에 "이 사람이 여기서 무엇을 할 수 있나" 를 근거와 함께 확인하고, 리소스를 만들거나 고치기 전에 어느 Pod 와 Service 에 영향이 가는지 미리 봅니다.
- 누가 언제 무엇을 했는지 감사 기록에 남습니다. 터미널에서 입력한 명령도 줄 단위로 남습니다.
- KubeScope 하나로 여러 클러스터의 기록을 모아 봅니다. [여러 클러스터 보기](/kube-scope/guide/multicluster/)를 봅니다.

## AI 에이전트에 열기 (MCP)

AI 에이전트가 MCP 로 KubeScope 에 묻습니다. 리소스 찾기, 어느 시각의 상태(배포한 커밋·PR 포함), 최근 변화, 원인 사슬, 지금의 문제, 배포 기록, 지난 장애와 그 근거를 읽기만 하고, 답마다 화면 링크가 붙어 사람이 같은 것을 바로 엽니다. [AI 에이전트 잇기](/kube-scope/guide/mcp/)를 봅니다.
