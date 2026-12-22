#!/usr/bin/env bash
# 지금 배포된 사이트가 쓰는 해시 붙은 자산(_astro/, demo/assets/)을 새 빌드에 남긴다.
# GitHub Pages 는 배포마다 파일을 통째로 바꾸고 HTML 을 10분 캐시한다. 캐시된 예전 HTML 이
# 지워진 CSS·JS 를 가리키면 스타일 없이 열리므로, 바로 앞 배포의 자산을 한 번 더 남겨 둔다.
# 쓰기: hack/keep-site-assets.sh <사이트 주소, 끝에 /> <dist 폴더>
set -uo pipefail
base=${1:?사이트 주소}
dist=${2:?dist 폴더}
prefix=$(printf '%s' "$base" | sed -E 's|^https?://[^/]+||') # /kube-scope/
host=${base%"$prefix"}
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT

curl -fsS --max-time 20 "${base}sitemap-0.xml" -o "$work/sitemap.xml" || { echo "사이트맵을 못 받아 건너뜀"; exit 0; }
pages=$(grep -oE '<loc>[^<]+</loc>' "$work/sitemap.xml" | sed -E 's|</?loc>||g')
pages="$pages ${base}demo/"

refs() { grep -oE "${prefix}(_astro|demo/assets)/[A-Za-z0-9._@-]+\.(css|js|woff2?|svg|png|webp|avif|jpg)" "$1" | sort -u; }
# 페이지는 여섯 개씩 나란히 받는다.
printf '%s\n' $pages | xargs -P 6 -I{} curl -fsS --max-time 20 {} >"$work/pages.html" 2>/dev/null
refs "$work/pages.html" >"$work/assets"

kept=0
# 자산이 다른 자산을 부르는 경우(JS 조각)까지 두 번 따라간다.
for _ in 1 2; do
  for a in $(sort -u "$work/assets"); do
    out="$dist/${a#"$prefix"}"
    [ -e "$out" ] && continue
    mkdir -p "$(dirname "$out")"
    if curl -fsS --max-time 20 "${host}${a}" -o "$out"; then
      kept=$((kept + 1))
      case "$out" in
      *.js | *.css)
        refs "$out" >>"$work/assets"
        dir=$(dirname "$a")
        grep -oE '"\./[A-Za-z0-9._@-]+\.(js|css)"' "$out" | tr -d '"' | sed "s|^\./|$dir/|" >>"$work/assets"
        ;;
      esac
    fi
  done
done
echo "앞 배포의 자산 ${kept}개를 남김"
