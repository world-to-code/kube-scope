package store

import (
	"context"
	"testing"

	"github.com/world-to-code/kube-scope/internal/agent/normalizer"
)

func TestOwnersIncludeDeletedResources(t *testing.T) {
	s, ctx := open(t)
	bare := obs("gone", "2", normalizer.EventTypeDeleted, t0.Add(1e9))
	bare.OwnerReferences = nil
	rs := obs("rs-1", "1", normalizer.EventTypeCreated, t0)
	rs.Kind, rs.Name, rs.OwnerReferences = "ReplicaSet", "web", nil
	if _, err := s.Write(ctx, nil, []normalizer.ResourceObservation{obs("gone", "1", normalizer.EventTypeCreated, t0), bare, rs}); err != nil {
		t.Fatal(err)
	}

	got, err := s.Owners(ctx, "default", []string{"gone", "rs-1", "none"})
	if err != nil {
		t.Fatal(err)
	}
	if len(got) != 2 || len(got["gone"].OwnerRefs) != 1 || got["gone"].OwnerRefs[0].UID != "rs-1" {
		t.Errorf("지워진 Pod 의 소유자: %+v", got)
	}
	if r := got["rs-1"]; r.Kind != "ReplicaSet" || r.Name != "web" || len(r.OwnerRefs) != 0 {
		t.Errorf("ReplicaSet: %+v", r)
	}
	if other, err := s.Owners(context.Background(), "other", []string{"gone"}); err != nil || len(other) != 0 {
		t.Errorf("다른 클러스터: %+v %v", other, err)
	}
}
