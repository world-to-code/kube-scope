---
title: "알고 써야 할 것"
description: "보안 경계와 주의"
sidebar:
  order: 7
---

- `live` 가 뚫리면 사용자들이 받은 모든 권한을 쓸 수 있습니다. 넓게 줄수록 피해도 넓어집니다. 그래서 바꾸는 권한은 기한을 두게 했습니다.
- backend 나 DB 가 뚫리면 가짜 세션이나 권한을 만들 수 있습니다. 이때도 한도는 admission 정책과 보호 네임스페이스입니다.
- 수정·만들기 권한이 있는 사람은 그 네임스페이스의 Secret 을 Pod 에 넣어 읽을 수 있습니다. 쿠버네티스 자체가 그렇습니다. 만들기는 `default` ServiceAccount 만 쓸 수 있게 막아 두었으니, **`default` 에는 권한을 연결하지 마세요.**
- 사용자 신원은 `system:serviceaccounts`, `system:authenticated` 그룹에도 들어갑니다. 이 그룹들에 바인딩을 걸면 KubeScope 사용자 모두에게 적용됩니다.
- `cluster-admin` 처럼 `*` 가 들어간 역할을 사용자 신원에 직접 연결하면 정책 일부를 지나칠 수 있습니다. 권한은 KubeScope 화면에서만 주세요.
