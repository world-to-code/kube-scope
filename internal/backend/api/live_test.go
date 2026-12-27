package api

import (
	"context"
	"io"
	"log/slog"
	"slices"
	"testing"
	"time"

	"github.com/world-to-code/kube-scope/internal/backend/store"
)

// liveFake 는 바뀐 것만 읽을 수 있는 저장소다.
type liveFake struct {
	*fakeReader
	head    store.StateHead
	uids    []string
	changed []store.ResourceRow
	since   []int64
}

func (f *liveFake) StateHead(context.Context, string) (store.StateHead, error) { return f.head, nil }
func (f *liveFake) StateSince(_ context.Context, _ string, _ time.Time, seq int64) ([]string, []store.ResourceRow, error) {
	f.since = append(f.since, seq)
	return f.uids, f.changed, nil
}

func TestLiveRows(t *testing.T) {
	row := func(uid, status string) store.ResourceRow {
		return store.ResourceRow{UID: uid, Kind: "Pod", Namespace: "demo", Name: uid, Status: status}
	}
	f := &liveFake{fakeReader: &fakeReader{rows: []store.ResourceRow{row("a", "healthy"), row("b", "healthy"), row("c", "healthy")}},
		head: store.StateHead{Seq: 10, Count: 3, Newest: t0.Add(-time.Minute)}}
	s := New(f, "default", 7, slog.New(slog.NewTextHandler(io.Discard, nil)))
	now := t0
	s.now = func() time.Time { return now }
	ctx := context.Background()
	read := func(ctx context.Context) []string {
		t.Helper()
		rows, err := s.liveRows(ctx, now)
		if err != nil {
			t.Fatal(err)
		}
		var out []string
		for _, r := range rows {
			out = append(out, r.UID+"="+r.Status)
		}
		slices.Sort(out)
		return out
	}
	read(ctx)
	if f.stateCalls != 1 {
		t.Fatalf("처음은 전부 읽는다: %d", f.stateCalls)
	}
	// a 는 나빠지고 b 는 지워지고 d 가 생겼다: 전부 읽지 않고 바꾼다
	now = now.Add(5 * time.Second)
	f.head = store.StateHead{Seq: 13, Count: 4, Newest: now.Add(-time.Second)}
	f.uids, f.changed = []string{"a", "b", "d"}, []store.ResourceRow{row("a", "error"), row("d", "pending")}
	if got := read(ctx); !slices.Equal(got, []string{"a=error", "c=healthy", "d=pending"}) || f.stateCalls != 1 {
		t.Errorf("바뀐 것만: %v (전부 읽기 %d)", got, f.stateCalls)
	}
	f.uids, f.changed = nil, nil
	read(ctx)
	if !slices.Equal(f.since, []int64{10, 13}) {
		t.Errorf("이어 읽은 자리: %v", f.since)
	}
	// 범위가 다르면 남의 상태를 쓰지 않는다
	sc, err := store.NamespaceScope("demo")
	if err != nil {
		t.Fatal(err)
	}
	read(store.WithScope(ctx, sc))
	if f.stateCalls != 2 {
		t.Errorf("다른 범위: 전부 읽기 %d", f.stateCalls)
	}
	// 보존 기간이 지난 것을 치웠거나 시계가 어긋났으면 전부 읽는다
	f.head.Count = 2
	read(ctx)
	f.head.Newest = now.Add(time.Minute)
	read(ctx)
	if f.stateCalls != 4 {
		t.Errorf("맞지 않으면 전부: %d", f.stateCalls)
	}
}
