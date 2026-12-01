# 에이전트, 백엔드, 실시간 조회가 같은 Dockerfile 을 쓴다: --build-arg CMD=agent | backend | live | binder
FROM --platform=$BUILDPLATFORM golang:1.25 AS build
ARG CMD=agent
ARG TARGETOS TARGETARCH
WORKDIR /src
COPY go.mod go.sum ./
RUN go mod download
COPY cmd ./cmd
COPY internal ./internal
RUN CGO_ENABLED=0 GOOS=$TARGETOS GOARCH=$TARGETARCH go build -trimpath -ldflags="-s -w" -o /out/app ./cmd/${CMD}

FROM gcr.io/distroless/static-debian12:nonroot
COPY --from=build /out/app /app
USER 65532:65532
ENTRYPOINT ["/app"]
