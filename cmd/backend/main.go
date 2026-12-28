// kubescope 백엔드: 에이전트의 스트림을 받아 PostgreSQL 에 저장한다.
//
// 설정은 환경 변수로 받는다.
//
//	DATABASE_URL     PostgreSQL 연결 문자열 (필수)
//	INGEST_API_KEY   에이전트가 보내는 키 (필수)
//	INGEST_ADDR      gRPC 수신 주소 (기본 :9090)
//	HTTP_ADDR        상태·지표 주소 (기본 :8080)
//	RETENTION_DAYS   보존 일수 (기본 7, 0 이면 정리하지 않음)
//	USAGE_RETENTION_HOURS  Pod 사용량을 두는 시간 (기본 48, 1 이상)
//	CLUSTER_ID       조회 API 가 보여 줄 클러스터 (기본 default)
//	SIEM_RETENTION_DAYS  보안 이벤트를 두는 일수 (기본 90, 0 이면 정리하지 않음). 로그인을 켰을 때만 보안 관제가 돈다
//	SIEM_NOTIFY_SEVERITY 채널로 알릴 가장 낮은 경보 심각도 (기본 medium: low, medium, high, critical)
//	CHANNEL_ALERT_SILENT_HOURS  채널의 발생 중인 알림이 이만큼 다시 오지 않으면 끝난 것으로 본다 (기본 25, 0 이면 보지 않음).
//	                 Alertmanager 의 repeat_interval 보다 길어야 한다
//	QUARANTINE_LABEL 보안 도구가 격리한 파드에 붙이는 라벨 (기본 kubescope.io/quarantine). 근거·시각·원래 라벨
//	                 어노테이션은 같은 앞부분의 reason, quarantined-at, original-labels. 에이전트의 KUBESCOPE_QUARANTINE_LABELS 와 맞춘다
//
// HTTP_ADDR 에는 API(/api/v1, docs/api.md)도 같이 뜬다. 로그인을 켜지 않으면 누구나 볼 수 있으므로, 밖에 내놓을 때는
// 앞단(게이트웨이)에서 접근을 막아야 한다. /metrics 와 /healthz 는 밖으로 내보내지 않는다.
//
// 로그인 설정은 docs/api.md 에 있다. 최고 관리자의 로그인 링크는 명령으로 만든다 (처음 설치, 비밀번호 분실):
//
//	app root-link [최고 관리자 ID]
package main

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"net"
	"net/http"
	"os"
	"os/signal"
	"strconv"
	"sync"
	"syscall"
	"time"

	"github.com/prometheus/client_golang/prometheus"
	"github.com/prometheus/client_golang/prometheus/collectors"
	"github.com/prometheus/client_golang/prometheus/promhttp"
	"google.golang.org/grpc"
	"google.golang.org/grpc/keepalive"

	"github.com/world-to-code/kube-scope/internal/agent/transport"
	"github.com/world-to-code/kube-scope/internal/backend/api"
	"github.com/world-to-code/kube-scope/internal/backend/auth"
	"github.com/world-to-code/kube-scope/internal/backend/authz"
	"github.com/world-to-code/kube-scope/internal/backend/github"
	"github.com/world-to-code/kube-scope/internal/backend/hubble"
	"github.com/world-to-code/kube-scope/internal/backend/ingest"
	"github.com/world-to-code/kube-scope/internal/backend/kubeid"
	"github.com/world-to-code/kube-scope/internal/backend/manage"
	"github.com/world-to-code/kube-scope/internal/backend/prom"
	"github.com/world-to-code/kube-scope/internal/backend/secretbox"
	"github.com/world-to-code/kube-scope/internal/backend/store"
	"github.com/world-to-code/kube-scope/internal/backend/tetragon"
)

type config struct {
	databaseURL   string
	apiKey        string
	ingestAddr    string
	httpAddr      string
	retentionDays int
	siemKeep      time.Duration
	siemNotify    string
	alertSilent   time.Duration
	usageKeep     time.Duration
	prom          *prom.Client
	tetragon      *tetragon.Client
	hubble        *hubble.Client
	hubbleLoki    string
	istio         bool
	clusterID     string
	auth          auth.Config
	authzKube     bool           // 쿠버네티스 RBAC 도 허용한 것만 보인다
	ipHeader      string         // 감사 기록에 남길 사용자 IP 가 든 헤더. 앞단 프록시가 항상 덮어써야 한다.
	identities    string         // 사용자의 쿠버네티스 신원을 두는 네임스페이스 (authzKube 일 때만)
	live          bool           // 실시간 조회(cmd/live)를 함께 배포했다
	rootSubject   string         // 첫 최고 관리자가 될 로그인 계정. root 가 이미 있으면 쓰지 않는다.
	box           *secretbox.Box // 다시 꺼내 쓸 비밀(GitHub App 키)을 잠그는 열쇠. SECRET_KEY 가 없으면 nil 이고 그런 기능은 꺼진다.
	github        *github.Client
}

func loadConfig(getenv func(string) string) (config, error) {
	c := config{
		databaseURL: getenv("DATABASE_URL"),
		apiKey:      getenv("INGEST_API_KEY"),
		ingestAddr:  orDefault(getenv("INGEST_ADDR"), ":9090"),
		httpAddr:    orDefault(getenv("HTTP_ADDR"), ":8080"),
		clusterID:   orDefault(getenv("CLUSTER_ID"), "default"),
		rootSubject: getenv("ACCESS_ROOT_SUBJECT"),
		ipHeader:    getenv("CLIENT_IP_HEADER"),
	}
	if c.databaseURL == "" {
		return c, errors.New("DATABASE_URL 이 비어 있다")
	}
	if c.apiKey == "" {
		return c, errors.New("INGEST_API_KEY 가 비어 있다")
	}
	days, err := strconv.Atoi(orDefault(getenv("RETENTION_DAYS"), "7"))
	if err != nil || days < 0 {
		return c, fmt.Errorf("RETENTION_DAYS 가 올바르지 않다: %q", getenv("RETENTION_DAYS"))
	}
	c.retentionDays = days
	siemDays, err := strconv.Atoi(orDefault(getenv("SIEM_RETENTION_DAYS"), "90"))
	if err != nil || siemDays < 0 {
		return c, fmt.Errorf("SIEM_RETENTION_DAYS 가 올바르지 않다: %q", getenv("SIEM_RETENTION_DAYS"))
	}
	c.siemKeep = time.Duration(siemDays) * 24 * time.Hour
	if c.siemNotify = orDefault(getenv("SIEM_NOTIFY_SEVERITY"), "medium"); store.SeverityRank(c.siemNotify) == 0 {
		return c, fmt.Errorf("SIEM_NOTIFY_SEVERITY 가 올바르지 않다: %q", c.siemNotify)
	}
	silent, err := strconv.Atoi(orDefault(getenv("CHANNEL_ALERT_SILENT_HOURS"), "25"))
	if err != nil || silent < 0 {
		return c, fmt.Errorf("CHANNEL_ALERT_SILENT_HOURS 가 올바르지 않다: %q", getenv("CHANNEL_ALERT_SILENT_HOURS"))
	}
	c.alertSilent = time.Duration(silent) * time.Hour
	hours, err := strconv.Atoi(orDefault(getenv("USAGE_RETENTION_HOURS"), "48"))
	if err != nil || hours < 1 {
		return c, fmt.Errorf("USAGE_RETENTION_HOURS 가 올바르지 않다: %q", getenv("USAGE_RETENTION_HOURS"))
	}
	c.usageKeep = time.Duration(hours) * time.Hour
	if v := getenv("SECRET_KEY"); v != "" {
		if c.box, err = secretbox.New(v); err != nil {
			return c, err
		}
	}
	c.github = github.New(getenv("GITHUB_URL"), getenv("GITHUB_API_URL"))
	if err := store.SetQuarantineLabel(getenv("QUARANTINE_LABEL")); err != nil {
		return c, err
	}
	if c.auth, err = auth.LoadConfig(getenv); err != nil {
		return c, err
	}
	switch v := getenv("AUTHZ_KUBERNETES"); v {
	case "", "false":
	case "true":
		c.authzKube = true
	default: // 오타로 제한이 빠지지 않게 한다
		return c, fmt.Errorf("AUTHZ_KUBERNETES 는 true 나 false 여야 한다: %q", v)
	}
	if c.live = getenv("LIVE_ENABLED") == "true"; c.live && !c.auth.Enabled() {
		return c, errors.New("LIVE_ENABLED 는 로그인을 켰을 때만 쓴다")
	}
	if c.authzKube && !c.auth.Enabled() {
		return c, errors.New("AUTHZ_KUBERNETES 는 로그인을 켰을 때만 쓴다")
	}
	if c.authzKube {
		if c.identities, err = kubeid.Namespace(getenv(kubeid.Env)); err != nil {
			return c, err
		}
	}
	// 격리된 파드의 경과에 실행 시도(명령줄)를 보인다: Tetragon 이벤트가 쌓이는 Loki 와 그 스트림
	if v := getenv("LOKI_URL"); v != "" {
		if c.tetragon, err = tetragon.New(v, getenv("TETRAGON_LOKI_SELECTOR")); err != nil {
			return c, err
		}
		// 런타임 이상 판단기(kube-chatops runtime-judge)의 로그: 보안 화면의 "런타임 판단"
		if err = c.tetragon.WithJudge(getenv("RUNTIME_JUDGE_LOKI_SELECTOR")); err != nil {
			return c, err
		}
		// Falco 의 JSON 경보 (Tetragon 대신이나 함께)
		if err = c.tetragon.WithFalco(getenv("FALCO_LOKI_SELECTOR")); err != nil {
			return c, err
		}
		// 쿠버네티스 감사 로그: KubeScope 밖(kubectl exec 등)에서 파드에 들어간 exec
		if err = c.tetragon.WithAudit(getenv("AUDIT_LOKI_SELECTOR")); err != nil {
			return c, err
		}
	}
	// 선택 연동: Hubble Relay (파드의 네트워크 흐름), Istio 사이드카 접근 로그 (웹 요청)
	if v := getenv("HUBBLE_RELAY_ADDR"); v != "" {
		if c.hubble, err = hubble.New(v); err != nil {
			return c, err
		}
	}
	// 지난 흐름: Loki 에 모인 Hubble 흐름 내보내기 (LOKI_URL 이 있어야 한다)
	if c.hubbleLoki = getenv("HUBBLE_LOKI_SELECTOR"); c.hubbleLoki != "" && c.tetragon == nil {
		return c, errors.New("HUBBLE_LOKI_SELECTOR 는 LOKI_URL 과 함께 쓴다")
	}
	switch v := getenv("ISTIO_ACCESS_LOGS"); v {
	case "", "false":
	case "true":
		c.istio = true
	default:
		return c, fmt.Errorf("ISTIO_ACCESS_LOGS 는 true 나 false 여야 한다: %q", v)
	}
	if v := getenv("PROMETHEUS_URL"); v != "" {
		if c.prom, err = prom.New(v); err != nil {
			return c, err
		}
	}
	if c.rootSubject != "" && (!c.auth.Enabled() || c.auth.Local()) {
		return c, errors.New("ACCESS_ROOT_SUBJECT 는 OIDC 로그인을 켰을 때만 쓴다")
	}
	return c, nil
}

func orDefault(v, d string) string {
	if v == "" {
		return d
	}
	return v
}

func main() {
	log := slog.New(slog.NewJSONHandler(os.Stdout, nil))
	if len(os.Args) > 1 {
		if err := rootLink(os.Args[1:], log); err != nil {
			fmt.Fprintln(os.Stderr, err)
			os.Exit(1)
		}
		return
	}
	if err := run(log); err != nil {
		log.Error("종료", "error", err)
		os.Exit(1)
	}
}

// rootLink 는 최고 관리자의 일회용 링크를 만들어 표준 출력에만 쓴다.
func rootLink(args []string, log *slog.Logger) error {
	if args[0] != "root-link" || len(args) > 2 {
		return errors.New("쓰는 법: app root-link [최고 관리자 ID]")
	}
	id := ""
	if len(args) == 2 {
		id = args[1]
	}
	cfg, err := loadConfig(os.Getenv)
	if err != nil {
		return err
	}
	if !cfg.auth.Enabled() {
		return errors.New("로그인이 꺼져 있다. 먼저 AUTH_LOCAL 과 PUBLIC_URL, 또는 OIDC 를 설정한다")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	st, err := openStore(ctx, cfg.databaseURL, 20*time.Second, log)
	if err != nil {
		return err
	}
	defer st.Close()
	token, expires, err := st.RootLink(ctx, id)
	if err != nil {
		return err
	}
	fmt.Printf("%s/invite#%s\n\n%s 까지 한 번만 쓸 수 있다. 이 링크를 가진 사람이 최고 관리자가 된다.\n이 최고 관리자의 기존 로그인 수단과 세션은 없앴다.\n",
		cfg.auth.PublicURL, token, expires.Local().Format("2006-01-02 15:04 MST"))
	return nil
}

func run(log *slog.Logger) error {
	cfg, err := loadConfig(os.Getenv)
	if err != nil {
		return err
	}
	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	defer stop()

	st, err := openStore(ctx, cfg.databaseURL, 90*time.Second, log)
	if err != nil {
		return err
	}
	defer st.Close()

	reg := prometheus.NewRegistry()
	reg.MustRegister(collectors.NewGoCollector(), collectors.NewProcessCollector(collectors.ProcessCollectorOpts{}))
	purged := prometheus.NewCounterVec(prometheus.CounterOpts{Name: "kubescope_purged_rows_total", Help: "보존 기간이 지나 지운 행 수"}, []string{"table"})
	purgeErrors := prometheus.NewCounter(prometheus.CounterOpts{Name: "kubescope_purge_errors_total", Help: "정리 실패 횟수"})
	reg.MustRegister(purged, purgeErrors)

	srv, err := ingest.New(st, cfg.apiKey, ingest.NewMetrics(reg), log)
	if srv != nil {
		// INGEST_API_KEY 는 이 클러스터, 등록한 다른 클러스터는 각자의 키 (cluster 표)
		srv.Local, srv.Keys = cfg.clusterID, st
	}
	if err != nil {
		return err
	}
	gs := grpc.NewServer(
		grpc.MaxRecvMsgSize(16<<20),
		grpc.KeepaliveEnforcementPolicy(keepalive.EnforcementPolicy{MinTime: 10 * time.Second, PermitWithoutStream: true}),
		grpc.KeepaliveParams(keepalive.ServerParameters{Time: 30 * time.Second, Timeout: 10 * time.Second}),
	)
	transport.RegisterIngestServiceServer(gs, srv)
	lis, err := net.Listen("tcp", cfg.ingestAddr)
	if err != nil {
		return fmt.Errorf("수신 주소 열기: %w", err)
	}

	mux := http.NewServeMux()
	mux.HandleFunc("/healthz", func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(http.StatusOK) })
	mux.HandleFunc("/readyz", func(w http.ResponseWriter, r *http.Request) {
		pctx, cancel := context.WithTimeout(r.Context(), 2*time.Second)
		defer cancel()
		if err := st.Ping(pctx); err != nil {
			http.Error(w, "database unavailable", http.StatusServiceUnavailable)
			return
		}
		w.WriteHeader(http.StatusOK)
	})
	mux.Handle("/metrics", promhttp.HandlerFor(reg, promhttp.HandlerOpts{}))
	mux.Handle("POST "+ingest.K8sAuditPath, srv.K8sAuditHandler(st))
	apiSrv := api.New(st, cfg.clusterID, cfg.retentionDays, log)
	apiSrv.WithClusters(func(ctx context.Context) ([]string, error) {
		rows, err := st.Clusters(ctx)
		names := make([]string, len(rows))
		for i, c := range rows {
			names[i] = c.ID
		}
		return names, err
	})
	if cfg.tetragon != nil {
		apiSrv.WithTetragon(cfg.tetragon)
	}
	if cfg.hubble != nil {
		apiSrv.WithHubble(cfg.hubble)
		defer cfg.hubble.Close()
		log.Info("파드의 네트워크 흐름을 Hubble Relay 에서 읽는다", "relay", cfg.hubble.Addr())
	}
	if cfg.hubbleLoki != "" {
		apiSrv.WithHubbleExport(cfg.hubbleLoki)
	}
	apiSrv.WithIstio(cfg.istio)
	if cfg.prom != nil {
		apiSrv.WithPrometheus(cfg.prom, cfg.usageKeep)
		go func() {
			cctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
			defer cancel()
			if err := cfg.prom.Check(cctx); err != nil {
				log.Warn("Prometheus 에 닿지 못했다. 48시간보다 앞의 사용량과 노드 추이는 오류가 난다", "error", err)
				return
			}
			log.Info("사용량 추이를 Prometheus 에서도 읽는다")
		}()
	}
	if cfg.auth.Enabled() {
		// 로그인을 켜면 권한 확인도 함께 켠다. 준비하지 못하면 시작하지 않는다.
		az := &manage.Authorizer{Accounts: st}
		if cfg.authzKube {
			review, err := authz.InCluster()
			if err != nil {
				return err
			}
			az.Kubernetes = authz.New(review, st, cfg.clusterID, cfg.identities)
		}
		apiSrv.Authz = az
		if cfg.rootSubject != "" {
			made, err := st.EnsureRoot(ctx, cfg.auth.Issuer, cfg.rootSubject)
			if err != nil {
				return err
			}
			if made {
				log.Info("첫 최고 관리자를 만들었다")
			}
		}
		// MCP: AI 에이전트가 API 토큰으로 읽는다 (/mcp, 읽기 전용, 호출마다 감사 기록).
		apiSrv.Tools, apiSrv.PublicURL = st, cfg.auth.PublicURL
		ms := manage.New(st, cfg.auth.Local(), log)
		ms.Live = cfg.live
		ms.Cluster = cfg.clusterID
		ms.PublicURL = cfg.auth.PublicURL
		ms.Scopes = az
		ms.SIEM, ms.Cost, ms.SIEMNotify = st, st, cfg.siemNotify
		ms.GitHub = &manage.GitHubLink{Store: st, Users: st, Box: cfg.box, Client: cfg.github, PublicURL: cfg.auth.PublicURL}
		if cfg.box != nil {
			// 배포 기록의 커밋을 연결한 GitHub App 으로 읽어 설명한다. 키는 쓸 때만 풀고 30초만 들고 있는다.
			// 수정안의 PR 상태(리뷰, 검사)도 같은 연결기로 읽는다 (토큰·설치를 나눠 쓴다).
			linker := github.NewLinker(cfg.github, appCredentials(st, cfg.box, log))
			apiSrv.Commits, ms.Pulls, ms.Reviews, ms.ReviewWrite = linker, linker, linker, linker
		}
		ms.Routes(mux)
		ms.ChannelRoutes(mux, st)
		ms.ChatRoutes(mux, st)
		ms.FixRoutes(mux, st)
	}
	srv.OnNodeUsage = apiSrv.SetNodeUsage
	apiSrv.Routes(mux)
	au := auth.New(cfg.auth, st, log).TrackActivity(st.TouchSession)
	au.UseLocal(st)
	au.UseTokens(st)
	au.Routes(mux)
	hs := &http.Server{Addr: cfg.httpAddr, Handler: api.Timed(api.Gzip(manage.RecordClient(cfg.ipHeader, au.Protect(mux))), log), ReadHeaderTimeout: 5 * time.Second, WriteTimeout: 30 * time.Second}

	errc := make(chan error, 2)
	go func() { errc <- gs.Serve(lis) }()
	go func() {
		if err := hs.ListenAndServe(); !errors.Is(err, http.ErrServerClosed) {
			errc <- err
		}
	}()
	if cfg.retentionDays > 0 {
		go purgeLoop(ctx, st, time.Duration(cfg.retentionDays)*24*time.Hour, purged, purgeErrors, log)
	}
	go apiSrv.WarmCost(ctx)
	go purgeUsageLoop(ctx, st, cfg.usageKeep, purged, purgeErrors, log)
	if cfg.auth.Enabled() {
		go purgeChannelsLoop(ctx, st, purged, purgeErrors, log)
		go endAlertsLoop(ctx, st, cfg.clusterID, cfg.alertSilent, log)
	}
	if cfg.auth.Enabled() {
		// 기다리는 권한 요청 수. 알림은 Prometheus 규칙(components/prometheus)이 이 값으로 보낸다.
		pending := prometheus.NewGauge(prometheus.GaugeOpts{Name: "kubescope_access_requests_pending", Help: "결정을 기다리는 권한 요청 수 (만료 전)"})
		reg.MustRegister(pending)
		go pendingLoop(ctx, st, pending, log)
	}
	if cfg.auth.Enabled() {
		// 최근 15분의 터미널 이상 판단 (live 가 감사 기록에 남긴 pod.exec.flagged). 알림은 Prometheus 규칙(components/prometheus)이 보낸다.
		flagged := prometheus.NewGaugeVec(prometheus.GaugeOpts{Name: "kubescope_terminal_flagged_recent",
			Help: "최근 15분 동안 평소와 다르거나 위험하다고 판단한 터미널 세션 기록 수 (pod_namespace·terminal_pod: 수집 대상 레이블과 겹치지 않게)"}, []string{"pod_namespace", "terminal_pod", "user", "level"})
		reg.MustRegister(flagged)
		go flaggedLoop(ctx, st, flagged, log)
	}
	if cfg.auth.Enabled() {
		// 보안 관제: 감사 기록·API 서버 감사·Warning 이벤트를 옮기고 규칙으로 경보를 만든다 (docs/api.md 의 보안 관제).
		go siemLoop(ctx, st, cfg.siemNotify, cfg.siemKeep, cfg.auth.PublicURL, purged, purgeErrors, log)
	}
	log.Info("시작", "ingest", cfg.ingestAddr, "http", cfg.httpAddr, "retention_days", cfg.retentionDays, "login", cfg.auth.Method())

	select {
	case <-ctx.Done():
	case err := <-errc:
		if err != nil {
			return err
		}
	}
	log.Info("종료 중")
	sctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	_ = hs.Shutdown(sctx)
	done := make(chan struct{})
	go func() { gs.GracefulStop(); close(done) }()
	select {
	case <-done:
	case <-sctx.Done():
		gs.Stop() // 에이전트 스트림은 끝나지 않으므로 기다리다 끊는다. 에이전트가 다시 연결한다.
	}
	return nil
}

// openStore 는 DB 가 뜰 때까지 다시 시도한다. 같이 배포하면 DB 가 준비되기 전에 백엔드가 먼저 뜬다
// (처음 올렸을 때 DNS 조회 실패로 네 번 재시작했다).
func openStore(ctx context.Context, dsn string, wait time.Duration, log *slog.Logger) (*store.Store, error) {
	deadline := time.Now().Add(wait)
	for {
		octx, cancel := context.WithTimeout(ctx, 10*time.Second)
		st, err := store.Open(octx, dsn)
		cancel()
		if err == nil {
			return st, nil
		}
		if time.Now().After(deadline) || ctx.Err() != nil {
			return nil, err
		}
		log.Warn("DB 연결 실패, 다시 시도", "error", err.Error())
		select {
		case <-ctx.Done():
			return nil, ctx.Err()
		case <-time.After(3 * time.Second):
		}
	}
}

// pendingLoop 은 기다리는 권한 요청 수를 30초마다 센다. 세지 못하면 이전 값을 그대로 둔다 (알림이 잘못 풀리거나 생기지 않게).
func pendingLoop(ctx context.Context, st *store.Store, g prometheus.Gauge, log *slog.Logger) {
	t := time.NewTicker(30 * time.Second)
	defer t.Stop()
	for {
		qctx, cancel := context.WithTimeout(ctx, 10*time.Second)
		n, err := st.PendingRequests(qctx)
		cancel()
		if err != nil {
			if ctx.Err() == nil {
				log.Warn("기다리는 권한 요청을 세지 못했다", "error", err)
			}
		} else {
			g.Set(float64(n))
		}
		select {
		case <-ctx.Done():
			return
		case <-t.C:
		}
	}
}

// flaggedLoop 은 30초마다 최근 15분의 터미널 판단을 센다. 지난 값은 지우고 새로 채워 15분이 지나면 알림이 풀리게 한다.
func flaggedLoop(ctx context.Context, st *store.Store, g *prometheus.GaugeVec, log *slog.Logger) {
	t := time.NewTicker(30 * time.Second)
	defer t.Stop()
	for {
		qctx, cancel := context.WithTimeout(ctx, 10*time.Second)
		counts, err := st.TerminalFlagged(qctx, time.Now().Add(-15*time.Minute))
		cancel()
		if err != nil {
			if ctx.Err() == nil {
				log.Warn("터미널 판단을 세지 못했다", "error", err)
			}
		} else {
			g.Reset()
			for _, c := range counts {
				g.WithLabelValues(c.Namespace, c.Pod, c.User, c.Level).Set(float64(c.Count))
			}
		}
		select {
		case <-ctx.Done():
			return
		case <-t.C:
		}
	}
}

// purgeUsageLoop 은 오래된 Pod 사용량을 지운다. 양이 많아 관측의 보존 기간과 따로, 늘 정리한다.
func purgeUsageLoop(ctx context.Context, st *store.Store, keep time.Duration, purged *prometheus.CounterVec, errs prometheus.Counter, log *slog.Logger) {
	t := time.NewTicker(time.Hour)
	defer t.Stop()
	for {
		pctx, cancel := context.WithTimeout(ctx, 5*time.Minute)
		n, err := st.PurgePodUsage(pctx, time.Now().Add(-keep))
		cancel()
		if err != nil && ctx.Err() == nil {
			errs.Inc()
			log.Error("사용량 정리 실패", "error", err)
		}
		purged.WithLabelValues("pod_usage").Add(float64(n))
		select {
		case <-ctx.Done():
			return
		case <-t.C:
		}
	}
}

// purgeChannelsLoop 은 채널 기록을 30일, 채널마다 최대 수까지만 남긴다.
func purgeChannelsLoop(ctx context.Context, st *store.Store, purged *prometheus.CounterVec, errs prometheus.Counter, log *slog.Logger) {
	t := time.NewTicker(time.Hour)
	defer t.Stop()
	for {
		pctx, cancel := context.WithTimeout(ctx, 5*time.Minute)
		n, err := st.PurgeChannels(pctx, time.Now())
		cancel()
		if err != nil {
			errs.Inc()
			log.Error("채널 기록 정리 실패", "error", err)
		} else {
			purged.WithLabelValues("channel_message").Add(float64(n))
		}
		select {
		case <-ctx.Done():
			return
		case <-t.C:
		}
	}
}

// endAlertsLoop 은 해소를 받지 못하고 남은 알림을 5분마다 끝낸다 (store.EndAlerts).
func endAlertsLoop(ctx context.Context, st *store.Store, cluster string, silent time.Duration, log *slog.Logger) {
	t := time.NewTicker(5 * time.Minute)
	defer t.Stop()
	for {
		qctx, cancel := context.WithTimeout(ctx, 30*time.Second)
		n, err := st.EndAlerts(qctx, cluster, time.Now(), silent)
		cancel()
		switch {
		case err != nil && ctx.Err() == nil:
			log.Warn("멈춘 알림을 끝내지 못했다", "error", err)
		case n > 0:
			log.Info("해소를 받지 못한 알림을 끝냈다", "count", n)
		}
		select {
		case <-ctx.Done():
			return
		case <-t.C:
		}
	}
}

func purgeLoop(ctx context.Context, st *store.Store, keep time.Duration, purged *prometheus.CounterVec, errs prometheus.Counter, log *slog.Logger) {
	t := time.NewTicker(time.Hour)
	defer t.Stop()
	for {
		pctx, cancel := context.WithTimeout(ctx, 5*time.Minute)
		n, err := st.Purge(pctx, time.Now().Add(-keep))
		cancel()
		if err != nil {
			errs.Inc()
			log.Error("정리 실패", "error", err)
		} else {
			purged.WithLabelValues("runtime_event").Add(float64(n.Events))
			purged.WithLabelValues("resource_observation").Add(float64(n.Observations))
			actx, acancel := context.WithTimeout(ctx, time.Minute)
			k, err := st.PurgeK8sAudit(actx, time.Now().Add(-keep))
			acancel()
			if err != nil {
				errs.Inc()
				log.Error("API 서버 감사 기록 정리 실패", "error", err)
			} else {
				purged.WithLabelValues("k8s_audit").Add(float64(k))
			}
			if n.Events+n.Observations > 0 {
				log.Info("보존 기간 정리", "events", n.Events, "observations", n.Observations)
			}
		}
		select {
		case <-ctx.Done():
			return
		case <-t.C:
		}
	}
}

// appCredentials 는 연결한 GitHub App 의 ID 와 개인 키를 준다. 연결하지 않았거나 키를 풀 수 없으면 false.
func appCredentials(st *store.Store, box *secretbox.Box, log *slog.Logger) github.Credentials {
	var (
		mu   sync.Mutex
		at   time.Time
		keys []github.AppKey
	)
	return func(ctx context.Context) []github.AppKey {
		mu.Lock()
		defer mu.Unlock()
		if time.Since(at) < 30*time.Second {
			return keys
		}
		at, keys = time.Now(), nil
		apps, err := st.GitHubApps(ctx)
		if err != nil {
			log.Warn("GitHub App 읽기", "error", err)
			return nil
		}
		for _, app := range apps {
			plain, err := box.Open(app.PrivateKey, manage.GitHubKeyPurpose)
			if err != nil {
				log.Warn("GitHub App 의 개인 키를 풀 수 없다 (SECRET_KEY 가 바뀌었나)", "app", app.Slug)
				continue
			}
			keys = append(keys, github.AppKey{ID: app.AppID, PEM: string(plain)})
		}
		return keys
	}
}

func siemLoop(ctx context.Context, st *store.Store, notify string, keep time.Duration, publicURL string, purged *prometheus.CounterVec, errs prometheus.Counter, log *slog.Logger) {
	t := time.NewTicker(30 * time.Second)
	defer t.Stop()
	lastPurge := time.Time{}
	for {
		rctx, cancel := context.WithTimeout(ctx, 25*time.Second)
		_, notices, err := st.SIEMRun(rctx, notify)
		cancel()
		if err != nil {
			errs.Inc()
			log.Error("보안 관제 실패", "error", err)
		}
		for _, n := range notices {
			dctx, dcancel := context.WithTimeout(ctx, 10*time.Second)
			_, err := st.Deliver(dctx, []store.Incoming{store.SIEMIncoming(n, publicURL)})
			if err == nil {
				err = st.SIEMNotified(dctx, n.ID, n.Severity)
			}
			dcancel()
			if err != nil {
				log.Warn("보안 경보 알림 실패", "id", n.ID, "error", err)
			}
		}
		if keep > 0 && time.Since(lastPurge) > time.Hour {
			pctx, pcancel := context.WithTimeout(ctx, time.Minute)
			n, err := st.PurgeSIEM(pctx, time.Now().Add(-keep))
			pcancel()
			if err != nil {
				errs.Inc()
				log.Error("보안 이벤트 정리 실패", "error", err)
			} else {
				lastPurge = time.Now()
				purged.WithLabelValues("security_event").Add(float64(n))
			}
		}
		select {
		case <-ctx.Done():
			return
		case <-t.C:
		}
	}
}
