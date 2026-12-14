---
title: "저장소 연결 (GitHub App)"
description: "배포한 커밋과 PR 을 화면에 잇기"
sidebar:
  order: 7
---

GitHub App 을 연결하면 재연과 리소스 상세에 배포한 커밋, 그 커밋을 넣은 PR, PR 이 닫은 이슈가 붙습니다. 토큰을 붙여 넣지 않고, 화면에서 앱을 만들어 연결합니다.

## 준비할 것

- **열쇠**: 앱의 개인 키를 DB 에 잠가 둘 열쇠입니다. External Secrets 구성 요소를 쓰면 저절로 만들어지고, 아니면 직접 만듭니다.
  ```sh
  kubectl -n kubescope create secret generic kubescope-secret-key --from-literal=key="$(openssl rand -base64 32)"
  ```
  열쇠가 없으면 이 기능만 꺼지고, 화면이 이유를 알려 줍니다.
- **나가는 길**: backend 가 `api.github.com:443` 에 닿아야 합니다. Helm 은 `github.egress` 를 `portable`(어느 CNI 에서나) 또는 `cilium`(도메인 이름으로 좁힘)으로 주고, kustomize 는 `deploy/components/github` 나 `github-cilium` 을 켭니다.
- **`PUBLIC_URL`**: GitHub 가 브라우저를 돌려보낼 주소입니다. GitHub 가 이 주소에 직접 접속하지는 않으므로 사설망 안의 주소여도 됩니다.

GitHub Enterprise 라면 `GITHUB_URL`, `GITHUB_API_URL` 로 주소를 바꿉니다.

## 연결하기

```mermaid
sequenceDiagram
  actor A as 최고 관리자
  participant K as KubeScope
  participant G as GitHub
  A->>K: GitHub App 만들어 연결
  K->>K: 조직이 있는지 확인
  K->>G: 앱 매니페스트 (읽기 권한 4개, 웹훅 없음)
  G-->>K: 앱 ID와 개인 키
  K->>K: 소유자 확인, 개인 키를 AES-256-GCM 으로 잠가 저장
  A->>G: 저장소에 설치
  K->>G: 설치마다 1시간짜리 토큰으로 커밋·PR·이슈 읽기
```

최고 관리자가 왼쪽 메뉴 **관리 › 연결 › 저장소 (GitHub)** 에서 합니다.

1. **GitHub App 만들어 연결** 을 누르면 GitHub 로 넘어갑니다. 앱 이름만 확인하면 권한이 정해진 비공개 앱이 만들어집니다. 권한은 Contents, Pull requests, Issues, Metadata **읽기**뿐이고 웹훅은 없습니다.
2. KubeScope 로 돌아오면 **저장소에 설치** 로 볼 저장소를 고릅니다. 화면에 설치된 계정과 읽을 수 있는 저장소가 나옵니다.

GitHub App 은 만든 계정이나 조직의 저장소에만 설치할 수 있습니다. 저장소가 여러 조직에 흩어져 있다면 **다른 계정·조직의 앱 더 연결** 로 조직마다 앱을 하나씩 만듭니다. 커밋을 읽을 때는 그 저장소에 설치된 앱을 골라 씁니다.

조직의 앱은 그 조직의 소유자나 GitHub App 관리자만 만들 수 있습니다. 조직 이름이 틀렸거나 권한이 없으면 GitHub 는 오류 없이 개인 계정에 앱을 만들어 버립니다. 그래서 KubeScope 는 GitHub 로 넘어가기 전에 조직이 있는지 확인하고, 돌아온 앱의 소유자가 고른 조직과 다르면 저장하지 않고 알려 줍니다.

## 연결하면 보이는 것

- **재연**: Argo CD 배포 줄에 커밋 제목, 작성자, 그 커밋을 넣은 PR 이 붙습니다. Argo CD Application 의 저장소가 앱을 설치한 저장소일 때만 붙고, 아니면 전처럼 커밋 번호만 보입니다.
- **리소스 상세의 배포 출처**: 그 리소스가 만들어질 때 적용돼 있던 배포가 나옵니다. 파드라면 그 ReplicaSet 이 생길 때의 커밋과 PR, 그것을 관리하는 Argo CD 앱입니다. 워크로드라면 지금 버전(가장 최근 ReplicaSet)이 나올 때의 배포입니다.
- **이 앱을 바꾼 커밋**: Argo CD 는 저장소의 최신 커밋에 동기화하므로, 배포 커밋이 그 앱과 상관없는 커밋일 수 있습니다. 그럴 때는 앱 경로(`source.path`)를 그 시점에 마지막으로 바꾼 커밋을 따로 보여 줍니다. 차트와 값 파일 저장소를 함께 쓰는 여러 소스 앱은 Git 저장소 쪽의 커밋을 읽습니다.
- **원본 커밋**: 배포 저장소와 앱 저장소가 따로라면, 배포 커밋의 제목에 적힌 커밋 번호(예: `이미지 갱신 a2b1ea0`)를 앱 저장소에서 찾아 원본 커밋과 그 PR 까지 보여 줍니다. 앱 저장소에도 GitHub App 을 설치해야 합니다.
- **이슈**: 커밋 메시지에 적힌 이슈(`#12`)와 PR 이 닫는 이슈가 붙고, PR 없이 직접 들어간 커밋은 그렇다고 적습니다. 이슈는 앱에 Issues 읽기 권한이 있어야 보입니다. 이 권한이 없는 예전 앱이면 저장소 연결 화면이 빠진 권한과 더하는 곳을 알려 줍니다.

Argo CD 가 관리하지 않거나 배포 이력(기본 10건)보다 오래된 리소스에는 나오지 않습니다. GitHub 에서 읽은 내용은 backend 가 잠깐 기억합니다 (PR 까지 찾은 커밋은 24시간, 그 밖은 5분).

## 개인 키 보관

앱의 개인 키는 backend 가 받아 AES-256-GCM 으로 잠가 DB 에 둡니다. 화면, API 응답, 로그에는 나오지 않습니다. 잠그는 열쇠(`SECRET_KEY`)는 DB 가 아니라 Secret `kubescope-secret-key` 에 있으므로, DB 만 가져가서는 키를 풀 수 없습니다. 비밀번호처럼 해시로 두지 않는 것은 GitHub 에 서명하려면 원문이 필요하기 때문입니다. KubeScope 는 이 키로 설치마다 1시간짜리 토큰을 받아 씁니다.

## 열쇠를 바꾸거나 연결을 끊을 때

- 열쇠를 바꾸면 저장한 키를 풀 수 없습니다. 화면이 그렇게 알려 주면 연결을 끊고 다시 연결합니다.
- 연결을 끊어도 GitHub 쪽의 앱은 남습니다. 필요 없다면 GitHub 의 앱 설정에서 지웁니다.
