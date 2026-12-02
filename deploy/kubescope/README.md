# 이 저장소를 만든 사람의 클러스터

Argo CD 가 이 폴더를 적용한다. `../base` 에 이 클러스터에만 있는 것을 덧씌운다:

- `components/external-secrets`: 비밀값을 External Secrets Operator 의 Password 생성기로 만든다
- `components/cilium`: API 서버와 게이트웨이를 Cilium 의 예약 신원으로 좁게 연다
- `components/prometheus`: ServiceMonitor
- `route.yaml`: Cloudflare Access 뒤의 Gateway 로 들어오는 HTTPRoute
- `PUBLIC_URL`, `CLIENT_IP_HEADER` (cloudflared 가 넣는 `CF-Connecting-IP`)

클러스터 범위의 권한과 정책(`deploy/cluster`)은 이 클러스터에서는 플랫폼 저장소가 같은 내용으로 적용한다.
다른 클러스터에 설치하려면 저장소 맨 위의 README.md 와 `deploy/install` 을 본다.

이미지를 바꿀 때는 `deploy/base/*.yaml` 의 태그를 고친다.
