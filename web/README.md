# KubeScope web

KubeScope 의 웹 UI. 클러스터에서 "무엇이, 언제, 왜 바뀌었나" 를 시간축과 리소스 관계로 본다.
같은 출처의 `/api/v1` 만 부른다 (계약은 [`../docs/api.md`](../docs/api.md)). 저장된 기록의 조회와 권한 관리·채널은 백엔드가, 지금 값 읽기(ConfigMap·Secret 값, 로그, YAML)와 변경·터미널은 `live`(`/api/v1/live/`)가 받는다.

Vite · React 19 · TypeScript · TanStack Query · React Router 7 · Tailwind CSS 4 · React Flow + ELK.

## 준비

Node 22 이상, pnpm.

```sh
pnpm install
```

## 목 데이터로 실행 (백엔드 없이)

```sh
KUBESCOPE_MOCK=1 pnpm dev      # 또는 pnpm dev:mock
```

http://127.0.0.1:5173 에서 열린다. 개발 서버 안의 미들웨어(`mock/`)가 `docs/api.md` 의 모든 엔드포인트를
메모리 안의 가짜 클러스터로 응답한다.

- 네임스페이스 13개, 리소스 약 630개. 구조는 매번 같고(고정 시드), 시각만 서버를 띄운 때를 기준으로 놓인다.
- 최근 6시간에 사건이 흩어져 있다: `payments/checkout-api` CrashLoopBackOff(95분 전~), `search/search-api` 이미지 풀 실패(50분 전~),
  `ml/trainer-gpu` 스케줄 불가(20분 전~), `shop/storefront` 롤아웃(4시간 전), `monitoring/prometheus-0` OOMKilled(3시간 전) 등.
- `at` 을 바꾸면 답이 실제로 달라지고, LIVE 로 켜 두면 3분마다 흔들리는 Pod 과 30분마다 도는 CronJob 때문에 화면이 계속 바뀐다.
- 목 코드는 `vite.config.ts` 에서만 불러오므로 프로덕션 번들에 들어가지 않는다.

## 실제 백엔드에 붙여 실행

개발 서버가 `/api` 를 백엔드로 프록시한다. 기본 대상은 `http://127.0.0.1:18080`.

```sh
pnpm dev                                           # http://127.0.0.1:18080 으로 프록시
KUBESCOPE_API=http://192.0.2.10:8080 pnpm dev      # 다른 주소
```

예: `kubectl -n kubescope port-forward svc/backend 18080:8080` 을 띄워 두고 `pnpm dev`. 프록시는 `/api` 전체를 한 곳으로 보내므로, `live` 가 받는 `/api/v1/live/` 의 기능(값·로그·YAML 보기, 변경, 터미널)은 이렇게는 쓸 수 없다.

## 검사와 테스트

```sh
pnpm lint     # eslint + tsc --noEmit
pnpm test     # vitest (jsdom). 워커는 2개로 제한돼 있다
```

## 빌드

```sh
pnpm build    # dist/ 에 정적 파일
pnpm preview  # 빌드 결과를 로컬에서 확인 (API 프록시는 없다)
```

## 컨테이너

```sh
docker build -t kubescope-web .
docker run --rm -p 8080:8080 --read-only --tmpfs /tmp kubescope-web
```

- `nginxinc/nginx-unprivileged` (alpine), 8080 포트, 비루트(uid 101). 루트 파일시스템을 읽기 전용으로 써도 되며 `/tmp` 만 쓰기 가능하면 된다.
- 정적 파일만 서빙한다. **`/api/` 는 인그레스(또는 앞단 프록시)가 백엔드로, `/api/v1/live/` 는 `live` 로 보내야 한다** — UI 는 같은 출처의 `/api/v1` 을 부른다. 이 컨테이너로 온 `/api/` 요청에는 404 를 준다.
- `/assets/*` (이름에 해시) 는 1년 캐시, `index.html` 은 캐시하지 않는다. 그 밖의 경로는 `index.html` 로 돌려준다(SPA). 상태 확인은 `/healthz`.

## 구조

```
src/api/         types.ts(계약 타입) · client.ts(fetch + ApiError) · queries.ts(TanStack Query 옵션)
src/lib/         순수 함수와 훅: 상태 순서, 시간 창 계산, 그래프 거르기, 문제 묶기(problems.ts), URL 상태
src/components/  공용 UI: 왼쪽 메뉴와 틀(AppShell), 시점 이동 막대(TimeBar), 상태 아이콘, 빈/오류/로딩 상태
src/features/    overview(개요) · explorer(탐색기: 목록, 그래프, 변화, 이벤트, 상세) · inspect(자세히 보기: describe, 로그, YAML, 변경, 터미널, 만들기)
                 incidents(장애와 근거) · rollouts(배포 기록) · replay(재연, 보안 장면) · security(보안, 격리된 파드, RBAC)
                 resources(종류별 표) · cluster(클러스터 개요, 설치된 것) · browse(전체 종류, Secret)
                 channels(채널, 챗봇에게 묻기) · access(권한) · audit(감사 기록) · auth(로그인) · settings(설정)
mock/            개발용 목 API (world.ts 가 클러스터를 만들고 handlers.ts 가 엔드포인트를 구현)
```

화면 상태(네임스페이스, 시점 `at`, 고른 리소스 `uid`, 탭, 필터)는 전부 URL 검색 파라미터에 있어서 링크로 그대로 공유된다.
LIVE 에서의 폴링 주기는 상단 바의 "자동 갱신" 설정 하나에서 나온다 (`src/lib/refresh.ts`, 끔 / 5초 / 10초(기본) / 30초 / 1분 / 5분, localStorage `kubescope.refresh`). 목록·그래프·변화·이벤트는 고른 주기 그대로, 네임스페이스·메타·타임라인은 30초보다 짧아지지 않는다. 과거 시점을 볼 때와 탭이 가려져 있을 때는 갱신하지 않고, "새로고침" 버튼은 언제나 동작한다.

### 배포 기록과 재연

- `/rollouts` (`src/features/rollouts/`): `GET /rollouts` 의 목록. 행을 누르면 그 배포 앞뒤(시작 2분 전 ~ 끝 2분 뒤)의 재연으로 간다.
- `/replay/:uid?from=&to=&t=` (`src/features/replay/`): `GET /resources/{uid}/story` 하나로 한 줄 요약, 파드 수 흐름, Pod 별 생애, 단계 기록, 재생을 그린다. `to` 가 없으면 "지금까지" 이고 그때만 자동 갱신 설정을 따른다. `t` 는 커서 시각.
- 계산은 전부 `src/lib/replay.ts` 에 있다 (칸 나누기 `phaseSegments`, 요약 문장 `buildHeadline`, reason 풀이 `describeStep`, 커서 시각의 상태 `stateAt`). 새 reason 을 한국어로 풀려면 `describeEvent` 에 더한다.
- 서버는 24시간을 넘는 구간을 거절한다. 끝이 "지금" 인 구간은 시계 차이를 감안해 2분 짧게 잡는다.
- 재연 화면은 넓은 화면(가로 1024px · 세로 620px 이상)에서 **패널 작업 공간**이 된다 (`Workspace.tsx`, [dockview-react](https://dockview.dev) 8.11.0 고정). 요약과 재생 막대는 위에 고정되고, 그 아래의 패널(Pod 별 생애 · 파드 수 흐름 · 단계 기록 · 이 시각의 상태 · 경고만)을 제목으로 끌어 다른 패널의 위·아래·옆이나 탭으로 옮기고 경계선으로 크기를 바꾼다. 재생 막대 오른쪽의 톱니바퀴("화면 구성")에서 패널을 켜고 끄고 기본 배치로 되돌린다.
  - 패널 목록과 기본 자리는 `layout.ts` (`PANEL_IDS`, `PLACEMENT`), 본문은 `panels.tsx`, 패널들이 같이 보는 커서·구간은 `view.ts` 의 `ReplayViewContext` 에 있다. 패널을 더하려면 이 세 곳과 `Workspace.tsx` 의 `COMPONENTS` 에 더한다.
  - 배치는 localStorage `kubescope.replay.layout.v1` 에 기억한다. 읽을 때 전부 다시 확인해서(`parseSavedLayout`) 깨졌거나 모르는 패널이 있으면 기본 배치로 연다. 저장 모양을 바꾸면 열쇠의 버전을 올린다.
  - 색은 `dock.css` 가 앱의 토큰에 맞춘다 (밝은/어두운 테마 공통). 도킹 라이브러리는 작업 공간을 그릴 때에만 따로 받는다 — 좁은 화면에서는 예전처럼 한 줄로 쌓고 라이브러리를 받지 않는다.

### 리소스 표

`/resources/:group?kind=…` (`src/features/resources/`). 묶음과 종류별 열은 `src/lib/resourceTable.ts` 의 `RESOURCE_GROUPS`, `columnsFor` 에 있고, 값은 API 의 `Resource.summary` 에서 온다. `summary` 가 없는 응답(옛 백엔드)에서는 빈 칸을 "—" 로, 나이를 `firstSeenAt` 으로 대신한다. 행을 누르면 탐색기와 같은 `DetailPanel` 이 열린다.

### 화면 틀과 메뉴

- 왼쪽 메뉴(`AppShell.tsx` 의 `Rail`)에 화면을 추가한다: `RailLink` 를 더하고 `router.tsx` 에 경로를 더한다. 채널(`RailChannels`)과 관리(`RailAdmin`: 권한, 최고 관리자의 감사 기록)는 로그인했을 때만 보인다. 테마, 설정, 계정은 상단 바 오른쪽에 있다.
- 재연으로 들어갈 때는 주소에 `via`(overview, graph, changes, events, incidents, rollouts, security)를 붙여, 들어온 곳의 메뉴가 켜진 채로 있게 한다.
- 개요의 "지금 문제 N건" 은 문제 상태 리소스를 소유 사슬의 맨 위 워크로드로 묶은 수다 (`lib/problems.ts`). 목록에 없는 소유자의 조상은 `/resources/{uid}` 로 묻는다 (한 번에 최대 24개).
- 글꼴은 Wanted Sans Variable (OFL) 을 직접 싣는다. 유니코드 범위별로 92조각이라 화면에 나온 글자의 조각만 내려받는다.
