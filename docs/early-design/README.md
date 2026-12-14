# 처음의 설계 문서

KubeScope 를 만들기 시작할 때(2026-11) 쓴 제품 구상과 설계입니다. 만들면서 바뀐 곳이 많으므로, 지금의 동작은 [문서 사이트](https://world-to-code.github.io/kube-scope/)와 [HTTP API](../api.md)를 기준으로 봅니다. 각 문서의 맨 위에 지금과 달라진 점을 적어 두었습니다.

| 문서 | 내용 |
|---|---|
| [SPEC.md](SPEC.md) | 제품 구상: 풀려는 문제, 화면, 기존 도구와 다른 점 |
| [BACKEND.md](BACKEND.md) | 처음의 백엔드 설계: 데이터 모델, 저장, API 계약 |
| [AGENT.md](AGENT.md) | 처음의 수집기(agent) 명세: 수집 범위, 정규화, 전송. 코드 주석의 `AGENT.md §n` 은 이 문서의 절을 가리킵니다 |
