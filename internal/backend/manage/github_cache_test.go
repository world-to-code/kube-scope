package manage

import (
	"context"
	"errors"
	"testing"
	"time"

	"github.com/world-to-code/kube-scope/internal/backend/github"
)

func TestInstallCache(t *testing.T) {
	var c installCache
	ctx := context.Background()
	release := make(chan struct{})
	calls := 0
	read := func(context.Context) ([]github.Installation, error) {
		calls++
		<-release
		return []github.Installation{{ID: int64(calls)}}, nil
	}
	// 처음에는 기다리지 않는다: 받은 것은 없고 묻는 중이다
	if got, checking := c.get(ctx, 1, false, read); got != nil || !checking {
		t.Fatalf("첫 답: %v %v", got, checking)
	}
	close(release)
	// 기다리면 그 답을 준다. 그 뒤로는 다시 묻지 않는다
	if got, checking := c.get(ctx, 1, true, read); got == nil || checking || len(got.list) != 1 {
		t.Fatalf("기다린 답: %v %v", got, checking)
	}
	n := calls
	if got, checking := c.get(ctx, 1, false, read); got == nil || checking || calls != n {
		t.Errorf("이어 쓰기: %v %v %d", got, checking, calls)
	}
	// 낡으면 앞의 것을 주면서 새로 묻는다. 실패도 답이다
	c.mu.Lock()
	c.byApp[1].at = time.Now().Add(-time.Hour)
	c.mu.Unlock()
	fail := func(context.Context) ([]github.Installation, error) { return nil, errors.New("x") }
	if got, checking := c.get(ctx, 1, false, fail); got == nil || got.err != nil || !checking {
		t.Errorf("낡은 것: %v %v", got, checking)
	}
	if got, _ := c.get(ctx, 1, true, fail); got.err == nil {
		t.Error("실패를 전하지 않는다")
	}
}
