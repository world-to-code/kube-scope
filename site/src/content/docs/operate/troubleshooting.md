---
title: "문제가 생기면"
description: "증상별로 볼 곳"
sidebar:
  order: 6
---

| 증상 | 볼 곳 |
|---|---|
| 로그인 화면에서 넘어가지 않음 | `PUBLIC_URL` 이 브라우저 주소와 정확히 같은지 (끝의 `/`, 포트까지). backend 와 live 가 같은 값인지 |
| 화면은 뜨는데 "API 없음" 같은 오류 | 인그레스가 `/api/` 를 backend 로, `/api/v1/live/` 를 live 로 보내는지 |
| agent 가 Ready 가 되지 않음 | `kubectl -n kubescope logs deploy/agent`. API 서버로 나가는 네트워크 정책, agent 의 ClusterRole |
| 노드·Pod 사용량이 비어 있음 | metrics-server 가 있는지, agent 가 `metrics.k8s.io` 를 읽을 수 있는지 (agent 로그의 경고). [수집 대상 고르기](/kube-scope/guide/collection/) |
| 어떤 종류가 안 보임 | agent 로그의 "추가 종류를 건너뜀" 줄에 이유(API 서버에 없음, 권한 없음)가 있습니다 |
| 전체 종류 화면에 "권한 없음" | [전체 종류 화면의 읽기 권한](/kube-scope/start/after-install/#전체-종류-화면의-읽기-권한-만들기)을 만들지 않았거나, 그 뒤에 설치한 CRD 입니다. 역할을 다시 만들어 적용합니다 |
| 권한을 줬는데 "쿠버네티스 권한(RBAC)으로는 할 수 없습니다" | 권한 화면 위쪽의 binder 상태(최고 관리자). `kubectl -n kubescope logs deploy/binder` |
| 보호 네임스페이스에서 일반 사용자가 안 됨 | 의도한 동작입니다. 최고 관리자만 됩니다 |
| 터미널이 금방 끊김 | 인그레스의 WebSocket 읽기 제한 시간 (`ingress.yaml` 의 주석) |
