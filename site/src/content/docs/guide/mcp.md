---
title: "AI 에이전트 잇기 (MCP)"
description: "읽기 전용 MCP 도구"
sidebar:
  order: 8
---

backend 의 `/mcp` 는 [MCP](https://modelcontextprotocol.io) 서버입니다 (Streamable HTTP, 상태 없이 JSON 으로 답함). 에이전트는 사람처럼 로그인하지 않고 **API 토큰**으로 부릅니다.

```mermaid
sequenceDiagram
  participant A as AI 에이전트
  participant B as backend /mcp
  participant D as 기록 (PostgreSQL)
  participant L as 감사 기록
  A->>B: 도구 호출 + API 토큰
  B->>B: 토큰 → 사용자, 그 사용자의 resource.view 범위
  B->>L: mcp.tool (도구 이름, 인자)
  B->>D: 범위 안의 기록만 읽기
  B-->>A: 답 + 화면 링크 (60KiB 까지)
```

## 도구

여덟 개이고 모두 읽기만 합니다. 답마다 같은 것을 여는 화면 링크가 붙습니다.

| 도구 | 하는 일 |
|---|---|
| `find_resources` | 종류·네임스페이스·상태·이름 일부로 찾기. 문제 있는 것이 먼저 |
| `resource_state` | 리소스 하나의 상태, 요약, 소유자와 자식, 관계, 최근 이벤트, 배포 출처(Argo CD 배포와 커밋·PR·이슈). `at` 을 주면 그 시각의 모습 |
| `recent_changes` | 리소스 하나에 생긴 변화를 최근 것부터 |
| `cause_chain` | 문제가 어떻게 이어졌는지 시간 순서로 (기본은 1시간) |
| `current_problems` | 문제 상태인 리소스와, 여러 워크로드가 함께 겪는 문제 |
| `rollouts` | 기간(기본 6시간, 24시간까지) 안의 배포와 그 커밋·PR·이슈·원본 커밋 |
| `incidents` | 지난 기간(기본 24시간, 7일까지)의 장애: 언제부터 얼마나, 이유, 재시작·OOM 횟수, 그동안의 경고 |
| `incident_evidence` | 장애 하나의 근거: OOM 때의 메모리 한도와 최대 사용량, 종료 코드, 상태 검사 실패의 종류, CPU 스로틀링, 장애 앞의 이미지·한도·복제본 변경과 바꾼 도구(kubectl 직접 수정 표시), 배포, ConfigMap 변경, 자원 부족·볼륨·노드·보안 경고 |

## 연결하기

1. **에이전트용 사용자 만들기.** 권한 화면에서 사용자(예: `ops-agent`)를 만들고, 에이전트가 봐도 되는 곳에만 `resource.view` 를 줍니다. 에이전트는 이 사용자가 볼 수 있는 것만 봅니다. 보이지 않는 리소스는 "없다" 고만 답합니다.
2. **토큰 만들기.** 그 사용자의 상세에서 **API 토큰 → 토큰 만들기** 를 누릅니다 (최고 관리자만. 사람은 **내 권한** 에서 자기 토큰을 만듭니다). 토큰은 이때 한 번만 보이고 KubeScope 는 SHA-256 만 둡니다. 유효 기간은 최대 1년이고, 만료가 없는 토큰은 만들 수 없습니다.
   :::note
   사용자 관리 권한만 있는 관리자는 다른 사람의 토큰을 만들 수 없습니다. 토큰은 주인의 권한을 그대로 쓰므로, 만들 수 있으면 자기보다 큰 권한을 얻게 됩니다. 지우기는 그 사용자를 사용 중지할 수 있는 관리자도 할 수 있습니다.
   :::
3. **길 열기.** `/mcp` 는 공개 주소로 나가지 않습니다 (인그레스와 HTTPRoute 는 `/api/` 만 backend 로 넘기고 나머지는 web 으로 보냅니다). 클러스터 안의 에이전트 Pod 에 라벨 `kubescope.io/mcp-client: "true"` 를 붙이고 다음으로 설치합니다.
   ```sh
   helm upgrade kubescope charts/kubescope -n kubescope --reuse-values --set mcp.clients=true
   ```
   에이전트 쪽에 나가는 정책이 있으면 `kubescope` 네임스페이스의 backend 8080 도 엽니다.
4. **에이전트에 등록하기.** 주소는 `http://backend.kubescope.svc:8080/mcp`, 머리글은 `Authorization: Bearer <토큰>` 입니다.

## 알고 쓸 것

- 도구를 부를 때마다 감사 기록에 `mcp.tool` 로 남습니다 (도구 이름과 인자. 돌려준 내용은 남기지 않습니다). 감사 기록을 남기지 못하면 결과도 주지 않습니다.
- 토큰은 `/mcp` 에서만 받습니다. 토큰으로 다른 API 를 부르거나 무언가를 바꿀 수는 없습니다. 반대로 `/mcp` 는 로그인 세션을 받지 않습니다.
- 사용자를 사용 중지하거나 지우면 그 토큰도 바로 쓸 수 없습니다.
- 답은 60KiB 에서 자릅니다. 넓게 묻기보다 네임스페이스나 종류를 좁혀 묻는 것이 좋습니다.
