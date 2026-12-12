---
title: "동작 구조"
description: "부품과 각 부품의 쿠버네티스 권한"
sidebar:
  order: 3
---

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
