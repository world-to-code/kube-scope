# 릴리스 내기

관리자용 절차입니다. 설치하는 사람은 [README 의 설치하기](../README.md#설치하기)를 봅니다.

릴리스는 **main 의 커밋에 `v` 로 시작하는 태그를 찍는 것** 하나로 시작합니다. 나머지는 `.github/workflows/release.yml` 이 합니다. 이미지는 다시 빌드하지 않고, main 에서 이미 빌드·시험된 이미지에 버전 이름을 붙입니다.

## 버전 규칙

- `vMAJOR.MINOR.PATCH`. 1.0 전까지는 새 기능·값 이름 변경이 MINOR, 고침이 PATCH 입니다.
- 미리 보기는 `v0.3.0-rc.1` 처럼 `-` 를 붙입니다. GitHub Release 에 프리릴리스로 표시됩니다.
- 차트와 앱은 한 버전을 씁니다. 차트 `0.3.0` 은 이미지 `0.3.0` 을 깝니다.
- main 의 `charts/*/Chart.yaml` 의 `version` 은 다음 릴리스의 개발판(`0.3.0-dev`)으로 둡니다. 릴리스 때 워크플로가 태그 버전으로 바꿔 끼우므로, 이 값은 저장소에서 직접 설치하는 사람에게 "다음 릴리스 전" 임을 알리는 표시입니다.

## 순서

1. **main 이 초록인지 봅니다.** `go`, `web`, `deploy` 워크플로가 마지막 커밋에서 모두 통과하고, 이미지 빌드(`image`, `web-image`)가 끝났는지 확인합니다. 차트는 부품마다 마지막으로 바뀐 커밋의 이미지를 가리키므로(`charts/kubescope/zz-image-tags.yaml`), 그 이미지가 레지스트리에 있어야 합니다.
2. **노트용 라벨을 확인합니다.** 지난 릴리스 뒤에 머지된 PR 에 `feature`, `fix`, `docs`, `dependencies`, `breaking`, `skip-changelog` 가운데 맞는 것을 붙입니다. 값 이름이나 권한이 바뀌어 업그레이드 때 손이 가는 PR 에는 `breaking` 을 붙여 노트 맨 위로 올립니다 (분류: `.github/release.yml`).
3. **README 의 버전을 맞춥니다.** 설치 명령의 `--version` 을 새 버전으로 고치는 PR 을 머지합니다.
4. **태그를 찍습니다.**

   ```sh
   git switch main && git pull
   git tag -a v0.3.0 -m "v0.3.0"
   git push origin v0.3.0
   ```

5. **워크플로를 봅니다.** Actions 의 `release` 가 끝나면 Releases 에 새 릴리스가 생깁니다.
6. **다음 개발판으로 올립니다.** `charts/kubescope/Chart.yaml`, `charts/kubescope-agent/Chart.yaml` 의 `version` 을 `0.4.0-dev` 로 바꾸는 PR 을 올립니다.

## 만들어지는 것

| 것 | 곳 |
|---|---|
| 이미지 5개 (`agent`, `backend`, `live`, `binder`, `web`) 의 버전 태그 | `ghcr.io/world-to-code/kube-scope/<부품>:0.3.0` (sha 태그와 같은 digest) |
| 이미지 서명과 SBOM 증명 (cosign keyless) | 같은 레지스트리의 서명·증명 |
| Helm 차트 `kubescope`, `kubescope-agent` 와 그 서명 | `oci://ghcr.io/world-to-code/kube-scope/charts` |
| `install.yaml` (Helm 없이 설치하는 한 파일), 차트 `.tgz`, 부품별 SBOM (`sbom-<부품>.spdx.json`) | GitHub Release 첨부 |
| 변경 노트 | GitHub Release 본문 (PR 라벨로 분류) |

## install.yaml

Helm 을 쓰지 않는 사람을 위한 한 파일입니다. 차트를 기본값으로 렌더링했고 **비밀값은 들어 있지 않습니다.** 쓰기 전에 두 가지를 합니다.

```sh
V=0.3.0
curl -LO https://github.com/world-to-code/kube-scope/releases/download/v$V/install.yaml

# 1. 비밀값 다섯 개 (네임스페이스가 먼저 있어야 하므로 네임스페이스만 먼저 적용)
yq 'select(.kind == "Namespace")' install.yaml | kubectl apply -f -
for s in kubescope-postgres kubescope-app-db kubescope-live-db kubescope-binder-db; do
  kubectl -n kubescope create secret generic "$s" --from-literal=password="$(openssl rand -hex 20)"
done
kubectl -n kubescope create secret generic kubescope-ingest --from-literal=api-key="$(openssl rand -hex 32)"

# 2. 주소를 바꿔 적용 (기본값 kubescope.example.com, 인그레스의 TLS Secret 은 kubescope-tls)
sed 's/kubescope\.example\.com/kubescope.mycompany.com/g' install.yaml | kubectl apply --server-side -f -
```

값을 더 바꿔야 한다면 install.yaml 을 고치기보다 Helm 이나 kustomize 를 씁니다. kustomize 로 버전을 고정하려면 자기 덧씌우기에서 태그를 가리킵니다: `resources: [github.com/world-to-code/kube-scope/deploy/install?ref=v0.3.0]`.

## 서명 확인

이미지와 차트는 이 저장소의 `release` 워크플로가 태그에서 서명합니다.

```sh
V=0.3.0
ID='^https://github.com/world-to-code/kube-scope/\.github/workflows/release\.yml@refs/tags/v'
ISSUER=https://token.actions.githubusercontent.com

# 이미지 서명
cosign verify ghcr.io/world-to-code/kube-scope/backend:$V \
  --certificate-identity-regexp "$ID" --certificate-oidc-issuer "$ISSUER"

# 이미지의 SBOM 증명
cosign verify-attestation ghcr.io/world-to-code/kube-scope/backend:$V --type spdxjson \
  --certificate-identity-regexp "$ID" --certificate-oidc-issuer "$ISSUER" > /dev/null

# 차트 서명 (OCI 차트도 같은 방식)
cosign verify ghcr.io/world-to-code/kube-scope/charts/kubescope:$V \
  --certificate-identity-regexp "$ID" --certificate-oidc-issuer "$ISSUER"
```

`helm verify` 는 GPG `.prov` 파일을 보는 명령이라 이 저장소의 차트에는 쓰지 않습니다. 차트 서명은 위의 `cosign verify` 로 봅니다. Kyverno 의 `verifyImages` 를 쓴다면 같은 `subject`(정규식)와 `issuer` 를 넣습니다.

## 실패했을 때

- **태그 형식이 틀렸거나 main 에 없는 커밋에 찍었다.** 워크플로가 첫 단계에서 멈추고 아무것도 올리지 않습니다. 태그를 지우고 다시 찍습니다: `git push origin :refs/tags/v0.3.0 && git tag -d v0.3.0`.
- **이미지가 없다.** main 의 이미지 빌드가 아직 돌고 있거나 실패했습니다. 빌드가 끝난 뒤 Actions 에서 `release` 를 **다시 실행** 합니다 (태그는 그대로).
- **중간 단계에서 실패했다.** 원인을 고칠 수 있다면 같은 실행을 다시 실행합니다. 이미 붙인 이미지 태그는 같은 이미지를 다시 가리키고, 이미 올라간 차트는 건너뛰며(다시 실행일 때만), 릴리스가 이미 있으면 첨부만 바꿉니다.
- **릴리스를 거둬야 한다.** 차트와 이미지의 버전은 지우지 않습니다 (이미 받아 간 사람이 있을 수 있습니다). 릴리스 노트 맨 위에 문제와 대신 쓸 버전을 적고, 고친 PATCH 버전을 냅니다. 아무도 받기 전이라 꼭 지워야 하면 GitHub 의 패키지 화면에서 그 버전을 지우고 Release 와 태그를 지운 뒤 다시 냅니다.
