package store

import (
	"testing"
	"time"

	"github.com/world-to-code/kube-scope/internal/agent/normalizer"
	"github.com/world-to-code/kube-scope/internal/backend/access"
)

func TestProblemSince(t *testing.T) {
	s, ctx := open(t)
	at := func(m int) time.Time { return t0.Add(time.Duration(m) * time.Minute) }
	var all []normalizer.ResourceObservation
	add := func(uid, rv string, m int, st normalizer.DerivedStatus) {
		all = append(all, obsWith(uid, rv, normalizer.EventTypeUpdated, at(m), st, false))
	}
	add("a", "1", 0, normalizer.DerivedStatusError) // 예전 문제는 회복됐다
	add("a", "2", 1, normalizer.DerivedStatusHealthy)
	add("a", "3", 2, normalizer.DerivedStatusPending)
	add("a", "4", 3, normalizer.DerivedStatusError)
	add("a", "5", 30, normalizer.DerivedStatusError) // 내용만 바뀜
	add("b", "1", 5, normalizer.DerivedStatusError)  // 처음부터 문제
	add("c", "1", 5, normalizer.DerivedStatusError)
	add("c", "2", 6, normalizer.DerivedStatusHealthy) // 지금은 정상
	if _, err := s.Write(ctx, nil, all); err != nil {
		t.Fatal(err)
	}
	uids := []string{"a", "b", "c", "none"}
	got, err := s.ProblemSince(ctx, "default", uids, at(60))
	if err != nil || len(got) != 2 || !got["a"].Equal(at(2)) || !got["b"].Equal(at(5)) {
		t.Fatalf("시작 시각: %v %v", got, err)
	}
	// 과거 시점: 그 뒤에 일어난 일은 보지 않는다
	if got, err := s.ProblemSince(ctx, "default", []string{"a"}, t0); err != nil || !got["a"].Equal(t0) {
		t.Fatalf("과거 시점: %v %v", got, err)
	}
	// 이력 권한이 없으면 시작 시각도 알 수 없다
	for perm, want := range map[access.Permission]int{access.ResourceView: 0, access.ResourceHistory: 2} {
		sc := scopeFor(t, stateOf(access.Grant{Permission: perm, Scope: access.Scope{Namespace: access.Any, Resource: "pods", Name: access.Any}}), "u")
		if got, err := s.ProblemSince(WithScope(ctx, sc), "default", uids, at(60)); err != nil || len(got) != want {
			t.Errorf("%v: %v %v", perm, got, err)
		}
	}
}
