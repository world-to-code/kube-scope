// live 는 API 서버의 지금 값을 로그인한 사용자의 신원으로 읽는 부품이다 (internal/backend/live).
// 사용자를 대신하는 권한(impersonate)은 이 부품만 갖고, 조회용 백엔드에는 주지 않는다.
package main

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"net/url"
	"os"
	"os/signal"
	"syscall"
	"time"

	"k8s.io/client-go/rest"

	"github.com/world-to-code/kube-scope/internal/backend/auth"
	"github.com/world-to-code/kube-scope/internal/backend/kubeid"
	"github.com/world-to-code/kube-scope/internal/backend/live"
	"github.com/world-to-code/kube-scope/internal/backend/manage"
	"github.com/world-to-code/kube-scope/internal/backend/store"
)

type config struct {
	databaseURL string
	httpAddr    string
	identities  string
	cluster     string
	ipHeader    string
	auth        auth.Config
	nodeShell   live.NodeShellConfig // 이미지가 없으면 긴급 노드 셸을 켜지 않는다
	terminal    live.TerminalConfig  // 이미지가 없으면 kubectl 터미널을 켜지 않는다
	proxyAddr   string               // kubectl 터미널의 프록시가 듣는 주소
}

func loadConfig(getenv func(string) string) (config, error) {
	c := config{databaseURL: getenv("DATABASE_URL"), httpAddr: getenv("HTTP_ADDR"), identities: getenv(kubeid.Env), ipHeader: getenv("CLIENT_IP_HEADER")}
	if v := getenv("LIVE_ENABLED"); v != "true" {
		return c, errors.New("실시간 조회가 꺼져 있다. 쿠버네티스 권한과 정책을 준비한 뒤 LIVE_ENABLED=true 로 켠다")
	}
	if c.databaseURL == "" {
		return c, errors.New("DATABASE_URL 이 비어 있다")
	}
	if c.httpAddr == "" {
		c.httpAddr = ":8080"
	}
	if img := getenv("NODE_SHELL_IMAGE"); img != "" {
		c.nodeShell = live.NodeShellConfig{Image: img, Namespace: "kubescope-breakglass"}
		if !c.nodeShell.Valid() {
			return c, errors.New("NODE_SHELL_IMAGE 는 digest 로 고정한 이미지여야 한다 (예: busybox@sha256:…)")
		}
	}
	if img := getenv("TERMINAL_IMAGE"); img != "" {
		c.terminal = live.TerminalConfig{Image: img, Namespace: "kubescope-terminal", ProxyURL: getenv("TERMINAL_PROXY_URL")}
		if c.terminal.ProxyURL == "" {
			c.terminal.ProxyURL = "https://live.kubescope.svc:8443"
		}
		if c.proxyAddr = getenv("TERMINAL_PROXY_ADDR"); c.proxyAddr == "" {
			c.proxyAddr = ":8443"
		}
		if !c.terminal.Valid() {
			return c, errors.New("TERMINAL_IMAGE 는 digest 로 고정한 이미지, TERMINAL_PROXY_URL 은 경로 없는 https 주소여야 한다")
		}
	}
	if c.cluster = getenv("CLUSTER_ID"); c.cluster == "" {
		c.cluster = "default" // 백엔드와 같다
	}
	var err error
	if c.identities, err = kubeid.Namespace(c.identities); err != nil {
		return c, err
	}
	if c.auth, err = auth.LoadConfig(getenv); err != nil {
		return c, err
	}
	if !c.auth.Enabled() {
		return c, errors.New("실시간 조회는 로그인을 켰을 때만 쓴다")
	}
	return c, nil
}

func main() {
	log := slog.New(slog.NewJSONHandler(os.Stdout, nil))
	if err := run(log); err != nil {
		log.Error("종료", "error", err)
		os.Exit(1)
	}
}

func run(log *slog.Logger) error {
	cfg, err := loadConfig(os.Getenv)
	if err != nil {
		return err
	}
	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	defer stop()
	kube, err := rest.InClusterConfig()
	if err != nil {
		return fmt.Errorf("API 서버 설정: %w", err)
	}
	st, err := store.Connect(ctx, cfg.databaseURL) // 스키마는 백엔드가 만든다
	if err != nil {
		return err
	}
	defer st.Close()

	mux := http.NewServeMux()
	mux.HandleFunc("/healthz", func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(http.StatusOK) })
	mux.HandleFunc("/readyz", func(w http.ResponseWriter, r *http.Request) {
		pctx, cancel := context.WithTimeout(r.Context(), 2*time.Second)
		defer cancel()
		if err := st.Ping(pctx); err != nil {
			http.Error(w, "database unavailable", http.StatusServiceUnavailable)
		}
	})
	srv := live.New(st, live.Impersonate(kube), live.ImpersonatePods(kube), live.ImpersonateObjects(kube), live.ImpersonatePatch(kube), live.ImpersonateDelete(kube), live.ImpersonateCreate(kube), cfg.cluster, cfg.identities, log).
		WithTerminals(live.ImpersonateTerminals(kube), cfg.auth.PublicURL).
		WithSecrets(live.ImpersonateSecrets(kube)).
		WithLister(live.ImpersonateList(kube)).
		WithEvict(live.ImpersonateEvict(kube)).
		WithNodeLogs(live.ImpersonateNodeLogs(kube)).
		WithSchema(live.ImpersonateOpenAPI(kube))
	if cfg.nodeShell.Image != "" {
		opener, err := live.OpenerNodeShell(kube, cfg.nodeShell.Namespace)
		if err != nil {
			return err
		}
		srv.WithNodeShell(cfg.nodeShell, opener)
		go srv.CleanNodeShells(ctx, 30*time.Second)
		log.Info("긴급 노드 셸 켬", "namespace", cfg.nodeShell.Namespace)
	}
	var proxy *http.Server
	if cfg.terminal.Image != "" {
		u, _ := url.Parse(cfg.terminal.ProxyURL)
		tp, err := live.NewTerminalProxy(kube, st, cfg.cluster, u.Hostname(), log)
		if err != nil {
			return err
		}
		opener, err := live.OpenerTerminal(kube, cfg.terminal.Namespace)
		if err != nil {
			return err
		}
		srv.WithTerminal(cfg.terminal, opener, tp)
		go srv.CleanTerminals(ctx, time.Minute)
		// watch 와 exec 는 오래 열려 있으므로 쓰기 제한을 두지 않는다. 세션을 닫으면 프록시가 끊는다.
		proxy = &http.Server{Addr: cfg.proxyAddr, Handler: tp, TLSConfig: tp.TLSConfig(), ReadHeaderTimeout: 10 * time.Second}
		log.Info("kubectl 터미널 켬", "namespace", cfg.terminal.Namespace, "proxy", cfg.proxyAddr)
	}
	srv.Routes(mux)
	h := manage.RecordClient(cfg.ipHeader, auth.New(cfg.auth, st, log).Protect(mux))
	hs := &http.Server{Addr: cfg.httpAddr, Handler: h, ReadHeaderTimeout: 5 * time.Second, ReadTimeout: 10 * time.Second, WriteTimeout: 30 * time.Second}
	hs.RegisterOnShutdown(srv.Stop)
	errc := make(chan error, 1)
	go func() { errc <- hs.ListenAndServe() }()
	if proxy != nil {
		go func() { errc <- proxy.ListenAndServeTLS("", "") }()
	}
	log.Info("시작", "http", cfg.httpAddr, "login", cfg.auth.Method())
	select {
	case err := <-errc:
		return err
	case <-ctx.Done():
	}
	sctx, scancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer scancel()
	if proxy != nil {
		_ = proxy.Shutdown(sctx)
	}
	return hs.Shutdown(sctx)
}
