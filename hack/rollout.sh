#!/usr/bin/env bash
# deploy/base 의 이미지 태그를 새로 빌드된 커밋으로 올리고 차트를 다시 만든다. rollout 워크플로가 부른다.
#
#   hack/rollout.sh <go 이미지를 빌드한 커밋> <web 이미지를 빌드한 커밋>
#
# 지금 태그의 커밋 뒤로 그 구성 요소의 코드가 바뀌었을 때만 올린다 (안 바뀐 것까지 다시 띄우지 않으려고).
# 올린 것을 "backend·web e79c000" 처럼 표준 출력에 한 줄로 낸다. 올릴 것이 없으면 아무것도 내지 않는다.
set -euo pipefail
cd "$(dirname "$0")/.."
go_sha=$(git rev-parse "$1^{commit}")
web_sha=$(git rev-parse "$2^{commit}")
image=ghcr.io/world-to-code/kube-scope
module=$(go list -m)
bumped=()

# bump <구성 요소> <커밋> <코드 경로>...
bump() {
  local name=$1 sha=$2 file=deploy/base/$1.yaml now
  shift 2
  now=$(sed -nE "s|.*image: $image/$name:([0-9a-f]{40})\$|\1|p" "$file")
  [ -n "$now" ] || { echo "$file 에서 $name 의 이미지 태그를 찾지 못했다" >&2; exit 1; }
  # 앞으로만 간다: 이미 더 새 커밋을 가리키면 두고, 늦게 끝난 옛 빌드가 되돌리지 못하게 한다
  git merge-base --is-ancestor "$now" "$sha" || { echo "$name: $now 가 $sha 보다 앞서 있지 않아 둔다" >&2; return 0; }
  if git diff --quiet "$now" "$sha" -- "$@" ':(exclude)*_test.go'; then return 0; fi
  sed -i -E "s|(image: $image/$name:)[0-9a-f]{40}\$|\1$sha|" "$file"
  bumped+=("$name ${sha:0:7}")
}

for cmd in agent backend binder live; do
  deps=$(go list -deps "./cmd/$cmd")
  mapfile -t dirs < <(grep "^$module/" <<< "$deps" | sed "s|^$module/||")
  bump "$cmd" "$go_sha" go.mod go.sum Dockerfile "${dirs[@]}"
done
bump web "$web_sha" web

[ ${#bumped[@]} -gt 0 ] || exit 0
go run ./hack/genchart >&2
# 같은 커밋끼리 이름을 묶는다
printf '%s\n' "${bumped[@]}" | awk '{ if (!($2 in n)) o[++k] = $2; n[$2] = n[$2] (n[$2] ? "·" : "") $1 } END { for (i = 1; i <= k; i++) printf "%s%s %s", (i > 1 ? ", " : ""), n[o[i]], o[i]; print "" }'
