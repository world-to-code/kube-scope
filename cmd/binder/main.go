// binder 는 KubeScope 에서 준 쿠버네티스 권한을 RoleBinding 으로 맞추는 부품이다 (internal/backend/binder).
// 밖에서 받는 요청은 없고 상태 확인만 있다.
package main

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"os"
	"os/signal"
	"sync/atomic"
	"syscall"
	"time"

	"k8s.io/client-go/kubernetes"
	"k8s.io/client-go/rest"

	"github.com/world-to-code/kube-scope/internal/backend/binder"
	"github.com/world-to-code/kube-scope/internal/backend/kubeid"
	"github.com/world-to-code/kube-scope/internal/backend/store"
)

const (
	interval = 10 * time.Second
	// 이만큼 한 번도 돌지 않으면 멈춘 것이다. 한 번은 1분 안에 끝난다.
	stuck = 3 * time.Minute
)

type config struct{ databaseURL, httpAddr, identities string }

func loadConfig(getenv func(string) string) (config, error) {
	c := config{databaseURL: getenv("DATABASE_URL"), httpAddr: getenv("HTTP_ADDR")}
	if v := getenv("BINDER_ENABLED"); v != "true" {
		return c, errors.New("관리기가 꺼져 있다. 정책이 막는지 확인한 뒤 BINDER_ENABLED=true 로 켠다")
	}
	if c.databaseURL == "" {
		return c, errors.New("DATABASE_URL 이 비어 있다")
	}
	if c.httpAddr == "" {
		c.httpAddr = ":8080"
	}
	var err error
	c.identities, err = kubeid.Namespace(getenv(kubeid.Env))
	return c, err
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
	restCfg, err := rest.InClusterConfig()
	if err != nil {
		return fmt.Errorf("API 서버 설정: %w", err)
	}
	restCfg.Timeout = 15 * time.Second
	restCfg.QPS, restCfg.Burst = 30, 60 // 모든 네임스페이스에 주면 한 번에 많이 만든다
	kube, err := kubernetes.NewForConfig(restCfg)
	if err != nil {
		return fmt.Errorf("API 서버 클라이언트: %w", err)
	}
	st, err := store.Connect(ctx, cfg.databaseURL) // 스키마는 백엔드가 만든다
	if err != nil {
		return err
	}
	defer st.Close()

	var ran atomic.Int64 // 마지막으로 돈 시각
	var healthy atomic.Bool
	ran.Store(time.Now().UnixNano())
	mux := http.NewServeMux()
	mux.HandleFunc("/healthz", func(w http.ResponseWriter, _ *http.Request) {
		if time.Since(time.Unix(0, ran.Load())) > stuck {
			http.Error(w, "stuck", http.StatusServiceUnavailable)
		}
	})
	mux.HandleFunc("/readyz", func(w http.ResponseWriter, _ *http.Request) {
		if !healthy.Load() { // 마지막에 실패했다. 다시 시작해도 나아지지 않으므로 준비 상태로만 알린다
			http.Error(w, "last sync failed", http.StatusServiceUnavailable)
		}
	})
	hs := &http.Server{Addr: cfg.httpAddr, Handler: mux, ReadHeaderTimeout: 5 * time.Second}
	errc := make(chan error, 1)
	go func() { errc <- hs.ListenAndServe() }()
	defer func() { _ = hs.Close() }()

	b := binder.New(st, kube, cfg.identities, log)
	log.Info("시작", "http", cfg.httpAddr, "identities", cfg.identities)
	tick := time.NewTicker(interval)
	defer tick.Stop()
	for {
		err := b.Sync(ctx)
		if ctx.Err() != nil {
			return nil
		}
		if err != nil {
			log.Error("맞추지 못했다", "error", err)
		}
		healthy.Store(err == nil)
		ran.Store(time.Now().UnixNano())
		select {
		case err := <-errc:
			return err
		case <-ctx.Done():
			return nil
		case <-tick.C:
		}
	}
}
