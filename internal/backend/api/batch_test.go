package api

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"net/url"
	"sync/atomic"
	"testing"
	"time"

	"github.com/world-to-code/kube-scope/internal/backend/cost"
	"github.com/world-to-code/kube-scope/internal/backend/store"
)

// slowCost 는 비용만 release 까지 붙잡는다.
type slowCost struct {
	*fakeReader
	release chan struct{}
}

func (c *slowCost) CostInput(ctx context.Context, _ string) (cost.Input, error) {
	select {
	case <-c.release:
	case <-ctx.Done():
	}
	return cost.Input{Price: cost.DefaultPrice()}, nil
}

func (*slowCost) CostPodUIDs(context.Context, string) ([]string, error) { return nil, nil }

func (c *slowCost) CostUsage(context.Context, string, []string, time.Time) (map[string]cost.Usage, error) {
	return nil, nil
}

type countAuthz struct{ n atomic.Int32 }

func (a *countAuthz) Scope(context.Context) (*store.Scope, error) {
	a.n.Add(1)
	return store.NamespaceScope("demo")
}

type batchLine struct {
	I      int             `json:"i"`
	Status int             `json:"status"`
	Body   json.RawMessage `json:"body"`
}

func TestBatch(t *testing.T) {
	f := &slowCost{fakeReader: &fakeReader{rows: sample().Rows}, release: make(chan struct{})}
	s := New(f, "default", 7, slog.New(slog.NewTextHandler(io.Discard, nil)))
	s.now = func() time.Time { return t0 }
	az := &countAuthz{}
	s.Authz = az
	mux := http.NewServeMux()
	s.Routes(mux)
	srv := httptest.NewServer(Timed(Gzip(mux), s.log))
	defer srv.Close()

	q := url.Values{"q": {"/cost", "/resources/counts?kind=Pod", "/resources/none", "/batch?q=/meta", "/resources?limit=abc"}}
	res, err := http.Get(srv.URL + "/api/v1/batch?" + q.Encode()) // Go 클라이언트는 gzip 을 청한다
	if err != nil {
		t.Fatal(err)
	}
	defer res.Body.Close()
	if res.StatusCode != 200 || !res.Uncompressed {
		t.Fatalf("%d, gzip %v", res.StatusCode, res.Uncompressed)
	}
	sc := bufio.NewScanner(res.Body)
	got := map[int]batchLine{}
	read := func() {
		t.Helper()
		for {
			if !sc.Scan() {
				t.Fatalf("줄이 모자란다: %v", sc.Err())
			}
			if len(sc.Bytes()) > 0 {
				break
			}
		}
		var l batchLine
		if err := json.Unmarshal(bytes.TrimPrefix(sc.Bytes(), []byte("data: ")), &l); err != nil {
			t.Fatalf("%q: %v", sc.Text(), err)
		}
		got[l.I] = l
	}
	// 비용이 붙잡힌 채로 나머지 넷이 먼저 온다
	for range 4 {
		read()
	}
	if _, ok := got[0]; ok {
		t.Fatal("느린 것이 먼저 왔다")
	}
	close(f.release)
	read()
	want := map[int]int{0: 200, 1: 200, 2: 404, 3: 404, 4: 400} // 묶음 안의 묶음은 없다
	for i, code := range want {
		if got[i].Status != code {
			t.Errorf("%d: %d %s, 기대 %d", i, got[i].Status, got[i].Body, code)
		}
	}
	if n := az.n.Load(); n != 1 {
		t.Errorf("권한을 %d번 읽었다", n)
	}

	// 묶음의 범위가 안에서도 지켜진다: 혼자 물은 것과 같은 답
	var alone, inside json.RawMessage
	get(t, mux, "/api/v1/resources/counts?kind=Pod", &alone)
	inside = got[1].Body
	var a, b struct{ Items map[string]kindCount }
	_ = json.Unmarshal(alone, &a)
	_ = json.Unmarshal(inside, &b)
	if a.Items["Pod"].Total == 0 || a.Items["Pod"] != b.Items["Pod"] {
		t.Errorf("혼자 %+v, 묶음 %+v", a.Items, b.Items)
	}
	for _, bad := range []string{"", "?q=http://x/meta", "?q=//x/meta", "?q=meta"} {
		if code := get(t, mux, "/api/v1/batch"+bad, nil); code != 400 {
			t.Errorf("%q: %d", bad, code)
		}
	}
}

type denyAuthz struct{}

func (denyAuthz) Scope(context.Context) (*store.Scope, error) { return nil, store.ErrNotFound }

func TestBatchDenied(t *testing.T) {
	s := New(&fakeReader{}, "default", 7, slog.New(slog.NewTextHandler(io.Discard, nil)))
	s.Authz = denyAuthz{}
	mux := http.NewServeMux()
	s.Routes(mux)
	if code := get(t, mux, "/api/v1/batch?q=/meta", nil); code != http.StatusForbidden {
		t.Errorf("등록되지 않은 사람: %d", code)
	}
}
