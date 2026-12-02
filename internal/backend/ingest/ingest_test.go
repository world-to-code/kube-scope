package ingest

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"net"
	"sync"
	"testing"
	"time"

	"github.com/prometheus/client_golang/prometheus"
	"github.com/prometheus/client_golang/prometheus/testutil"
	"google.golang.org/grpc"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"

	"github.com/world-to-code/kube-scope/internal/agent/flusher"
	"github.com/world-to-code/kube-scope/internal/agent/normalizer"
	"github.com/world-to-code/kube-scope/internal/agent/transport"
	"github.com/world-to-code/kube-scope/internal/backend/store"
)

type fakeStore struct {
	mu     sync.Mutex
	events []normalizer.RuntimeEvent
	obs    []normalizer.ResourceObservation
	err    error

	inventories [][2][]string
}

func (f *fakeStore) Write(_ context.Context, e []normalizer.RuntimeEvent, o []normalizer.ResourceObservation) (store.Counts, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.err != nil {
		return store.Counts{}, f.err
	}
	f.events = append(f.events, e...)
	f.obs = append(f.obs, o...)
	return store.Counts{Events: int64(len(e)), Observations: int64(len(o))}, nil
}

func (f *fakeStore) WritePodUsage(context.Context, string, []flusher.PodUsage) error { return f.err }

func (f *fakeStore) WriteCatalog(context.Context, flusher.Catalog) error { return f.err }

func (f *fakeStore) Reconcile(_ context.Context, _ string, _ time.Time, kinds, uids []string) (int64, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.inventories = append(f.inventories, [2][]string{kinds, uids})
	return 0, f.err
}

func (f *fakeStore) counts() (int, int) {
	f.mu.Lock()
	defer f.mu.Unlock()
	return len(f.events), len(f.obs)
}

func quiet() *slog.Logger { return slog.New(slog.NewTextHandler(io.Discard, nil)) }

func newServer(t *testing.T, w Writer, key string) (*Server, *Metrics) {
	t.Helper()
	m := NewMetrics(prometheus.NewRegistry())
	s, err := New(w, key, m, quiet())
	if err != nil {
		t.Fatal(err)
	}
	return s, m
}

// serve 는 실제 gRPC 서버를 띄우고 주소를 돌려준다.
func serve(t *testing.T, s *Server) string {
	t.Helper()
	lis, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	gs := grpc.NewServer()
	transport.RegisterIngestServiceServer(gs, s)
	go gs.Serve(lis) //nolint:errcheck
	t.Cleanup(gs.Stop)
	return lis.Addr().String()
}

func sampleBatch() flusher.Batch {
	now := time.Date(2026, 11, 30, 9, 0, 0, 0, time.UTC)
	return flusher.Batch{Records: []flusher.Record{
		{Event: &normalizer.RuntimeEvent{RecordType: "event", IdempotencyKey: "ev-1", ClusterID: "default", Timestamp: now,
			InvolvedObjectRef: normalizer.ObjectRef{Kind: "Pod", Namespace: "demo", Name: "web-1", UID: "pod-1"},
			Reason:            "BackOff", Message: "Back-off restarting failed container", Type: "Warning", Severity: "WARN", Count: 3}},
		{Observation: &normalizer.ResourceObservation{ClusterID: "default", UID: "pod-1", Kind: "Pod", Namespace: "demo", Name: "web-1",
			ResourceVersion: "42", ObservedAt: now, EventType: normalizer.EventTypeUpdated, IdempotencyKey: "pod-1/42",
			DerivedStatus: normalizer.DerivedStatusError, StatusReason: "CrashLoopBackOff",
			OwnerReferences: []normalizer.OwnerRef{{Kind: "ReplicaSet", Name: "web", UID: "rs-1", Controller: true}},
			StatusJSON:      json.RawMessage(`{"phase":"Running"}`)}},
	}}
}

func waitFor(t *testing.T, what string, cond func() bool) {
	t.Helper()
	deadline := time.Now().Add(5 * time.Second)
	for time.Now().Before(deadline) {
		if cond() {
			return
		}
		time.Sleep(10 * time.Millisecond)
	}
	t.Fatalf("기다리다 시간 초과: %s", what)
}

// 에이전트의 실제 전송 클라이언트로 보낸 배치가 필드 그대로 저장소에 닿는다.
// 에이전트와 백엔드의 전송 형식이 어긋나면 이 시험이 깨진다.
func TestAgentClientToBackend(t *testing.T) {
	fs := &fakeStore{}
	s, m := newServer(t, fs, "key-1")
	addr := serve(t, s)

	c := transport.New(transport.Config{Address: addr, APIKey: "key-1"}, noSnapshot, nil, nil, nil)
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	go c.Run(ctx)
	if err := c.SendBatch(ctx, sampleBatch()); err != nil {
		t.Fatalf("SendBatch: %v", err)
	}
	waitFor(t, "저장", func() bool { e, o := fs.counts(); return e == 1 && o == 1 })

	ev, ob := fs.events[0], fs.obs[0]
	if ev.IdempotencyKey != "ev-1" || ev.InvolvedObjectRef.UID != "pod-1" || ev.Reason != "BackOff" || ev.Count != 3 || ev.Severity != "WARN" {
		t.Errorf("이벤트 필드가 바뀌었다: %+v", ev)
	}
	if ob.IdempotencyKey != "pod-1/42" || ob.EventType != normalizer.EventTypeUpdated || ob.DerivedStatus != normalizer.DerivedStatusError ||
		len(ob.OwnerReferences) != 1 || ob.OwnerReferences[0].UID != "rs-1" || string(ob.StatusJSON) != `{"phase":"Running"}` {
		t.Errorf("관측 필드가 바뀌었다: %+v", ob)
	}
	waitFor(t, "ok 지표", func() bool { return testutil.ToFloat64(m.Batches.WithLabelValues("ok")) == 1 })
	// 에이전트는 ack 를 받은 뒤에야 연결된 것으로 본다 (준비 상태 확인에 쓴다)
	waitFor(t, "ack 수신", c.Connected)
}

func TestWrongKeyIsRejected(t *testing.T) {
	fs := &fakeStore{}
	s, m := newServer(t, fs, "key-1")
	addr := serve(t, s)
	for _, key := range []string{"wrong", ""} {
		c := transport.New(transport.Config{Address: addr, APIKey: key, BackoffBase: time.Millisecond, BackoffMax: 5 * time.Millisecond}, noSnapshot, nil, nil, nil)
		ctx, cancel := context.WithCancel(context.Background())
		go c.Run(ctx)
		before := testutil.ToFloat64(m.Rejected)
		waitFor(t, "거절", func() bool { return testutil.ToFloat64(m.Rejected) > before })
		cancel()
	}
	if e, o := fs.counts(); e != 0 || o != 0 {
		t.Fatalf("인증에 실패했는데 저장됐다: %d, %d", e, o)
	}
}

func TestEmptyKeyIsNotAllowed(t *testing.T) {
	if _, err := New(&fakeStore{}, "  ", NewMetrics(prometheus.NewRegistry()), quiet()); err == nil {
		t.Fatal("빈 키로 서버가 만들어지면 안 된다")
	}
}

func TestStoreErrorEndsStreamWithoutAck(t *testing.T) {
	fs := &fakeStore{err: errors.New("db down")}
	s, m := newServer(t, fs, "k")
	payload, _ := json.Marshal(sampleBatch())
	err := s.handle(context.Background(), "default", payload)
	if status.Code(err) != codes.Unavailable {
		t.Fatalf("저장 실패는 Unavailable 이어야 한다 (에이전트가 다시 보낸다): %v", err)
	}
	if testutil.ToFloat64(m.Batches.WithLabelValues("store_error")) != 1 {
		t.Error("store_error 지표가 오르지 않았다")
	}
}

func TestBadPayloadIsDroppedNotRetried(t *testing.T) {
	fs := &fakeStore{}
	s, m := newServer(t, fs, "k")
	if err := s.handle(context.Background(), "default", []byte("{not json")); err != nil {
		t.Fatalf("형식이 틀린 배치는 버리고 넘어가야 한다: %v", err)
	}
	if testutil.ToFloat64(m.Batches.WithLabelValues("bad_payload")) != 1 {
		t.Error("bad_payload 지표가 오르지 않았다")
	}
}

func TestRecordsWithoutKeyAreDropped(t *testing.T) {
	fs := &fakeStore{}
	s, m := newServer(t, fs, "k")
	b := flusher.Batch{Records: []flusher.Record{
		{}, {Event: &normalizer.RuntimeEvent{}}, {Observation: &normalizer.ResourceObservation{IdempotencyKey: "x"}},
		sampleBatch().Records[0],
	}}
	payload, _ := json.Marshal(b)
	if err := s.handle(context.Background(), "default", payload); err != nil {
		t.Fatal(err)
	}
	if e, o := fs.counts(); e != 1 || o != 0 {
		t.Fatalf("키가 있는 이벤트 하나만 저장돼야 한다: %d, %d", e, o)
	}
	if testutil.ToFloat64(m.Records.WithLabelValues("unknown", "dropped")) != 3 {
		t.Error("버린 레코드 수가 다르다")
	}
}

func noSnapshot() []flusher.Record { return nil }

// 살아 있는 목록이 실린 배치는 저장소의 대조로 이어진다. 종류가 비었거나 시각이 없으면 대조하지 않는다.
func TestInventoryIsReconciled(t *testing.T) {
	fs := &fakeStore{}
	s, _ := newServer(t, fs, "k")
	send := func(inv *flusher.Inventory) {
		b, _ := json.Marshal(flusher.Batch{Inventory: inv})
		if err := s.handle(context.Background(), "default", b); err != nil {
			t.Fatal(err)
		}
	}
	send(&flusher.Inventory{TakenAt: time.Now(), Kinds: []string{"Pod"}, UIDs: []string{"a"}})
	send(&flusher.Inventory{TakenAt: time.Now()})
	send(&flusher.Inventory{Kinds: []string{"Pod"}})
	if len(fs.inventories) != 1 || fs.inventories[0][0][0] != "Pod" || fs.inventories[0][1][0] != "a" {
		t.Fatalf("%v", fs.inventories)
	}
}

type fakeKeys struct {
	mu   sync.Mutex
	keys map[string]string
}

func (f *fakeKeys) ClusterByKey(_ context.Context, key string) (string, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if id, ok := f.keys[key]; ok {
		return id, nil
	}
	return "", store.ErrNotFound
}

// 다른 클러스터의 키로 들어온 배치는 그 클러스터로 저장된다. 배치 안의 클러스터 이름은 믿지 않는다.
// 키를 거두면 열린 스트림도 다음 배치에서 끊는다.
func TestClusterComesFromKey(t *testing.T) {
	fs := &fakeStore{}
	s, m := newServer(t, fs, "local-key")
	keys := &fakeKeys{keys: map[string]string{"remote-key": "east", "liar": "default"}}
	s.Keys, s.Local, s.Recheck = keys, "default", time.Hour
	var nodes []string
	var mu sync.Mutex
	s.OnNodeUsage = func(cluster string, items []flusher.NodeUsage) {
		mu.Lock()
		defer mu.Unlock()
		nodes = append(nodes, cluster+"/"+items[0].Node)
	}
	addr := serve(t, s)

	send := func(key string, b flusher.Batch) (context.CancelFunc, *transport.Client) {
		c := transport.New(transport.Config{Address: addr, APIKey: key, BackoffBase: time.Millisecond, BackoffMax: 5 * time.Millisecond}, noSnapshot, nil, nil, nil)
		ctx, cancel := context.WithCancel(context.Background())
		go c.Run(ctx)
		go c.SendBatch(ctx, b) //nolint:errcheck
		return cancel, c
	}
	b := sampleBatch() // 배치는 "default" 라고 말한다
	b.NodeUsage = []flusher.NodeUsage{{Node: "n1", At: time.Now()}}
	cancel, _ := send("remote-key", b)
	waitFor(t, "저장", func() bool { e, o := fs.counts(); return e == 1 && o == 1 })
	cancel()
	fs.mu.Lock()
	if fs.events[0].ClusterID != "east" || fs.obs[0].ClusterID != "east" {
		t.Errorf("키의 클러스터로 바뀌지 않았다: %s %s", fs.events[0].ClusterID, fs.obs[0].ClusterID)
	}
	fs.mu.Unlock()
	mu.Lock()
	if len(nodes) != 1 || nodes[0] != "east/n1" {
		t.Errorf("노드 사용량의 클러스터: %v", nodes)
	}
	mu.Unlock()

	// 자기 클러스터의 이름을 가진 등록은 받지 않는다 (자기 클러스터는 원래 키만).
	before := testutil.ToFloat64(m.Rejected)
	cancel, _ = send("liar", sampleBatch())
	waitFor(t, "거절", func() bool { return testutil.ToFloat64(m.Rejected) > before })
	cancel()

	// 거둔 키: 연결된 뒤 거두면, 아무것도 보내지 않아도 끊긴다.
	s.Recheck = 20 * time.Millisecond
	keys.mu.Lock()
	keys.keys["later"] = "west"
	keys.mu.Unlock()
	c := transport.New(transport.Config{Address: addr, APIKey: "later", BackoffBase: time.Millisecond, BackoffMax: 5 * time.Millisecond}, noSnapshot, nil, nil, nil)
	ctx, stop := context.WithCancel(context.Background())
	defer stop()
	go c.Run(ctx)
	if err := c.SendBatch(ctx, sampleBatch()); err != nil {
		t.Fatal(err)
	}
	waitFor(t, "west 저장", func() bool { e, _ := fs.counts(); return e == 2 })
	waitFor(t, "연결됨", c.Connected)
	before = testutil.ToFloat64(m.Rejected)
	keys.mu.Lock()
	delete(keys.keys, "later")
	keys.mu.Unlock()
	waitFor(t, "거둔 키 끊기", func() bool { return testutil.ToFloat64(m.Rejected) > before })
	waitFor(t, "연결 끊김", func() bool { return !c.Connected() })
	if e, _ := fs.counts(); e != 2 {
		t.Errorf("거둔 키로 저장됐다: %d", e)
	}
}
