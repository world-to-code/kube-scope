# syntax=docker/dockerfile:1

# ---- build ----
FROM node:22-alpine AS build
WORKDIR /app
# package.json 의 packageManager 에 적힌 pnpm 버전을 쓴다.
RUN corepack enable

# 의존성 층을 소스와 분리해 캐시한다.
COPY package.json pnpm-lock.yaml ./
RUN --mount=type=cache,id=pnpm-store,target=/root/.local/share/pnpm/store \
    pnpm install --frozen-lockfile

COPY . .
RUN pnpm build

# ---- serve ----
FROM nginxinc/nginx-unprivileged:1.29-alpine AS serve
COPY nginx.conf /etc/nginx/nginx.conf
COPY --from=build /app/dist /usr/share/nginx/html

# 이미지 기본 사용자(uid 101, nginx)로 실행한다. 루트 파일시스템을 읽기 전용으로 써도 되고,
# 그때는 /tmp 만 쓰기 가능하게 마운트하면 된다 (pid 와 임시 경로가 모두 /tmp 아래).
USER 101
EXPOSE 8080
CMD ["nginx", "-g", "daemon off;"]
