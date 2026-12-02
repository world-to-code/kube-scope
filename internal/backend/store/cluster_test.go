package store

import (
	"errors"
	"testing"
)

func TestClusterKeys(t *testing.T) {
	s, ctx := open(t)
	who := Actor{ID: "r", Name: "root"}
	key, err := s.CreateCluster(ctx, who, "east", "default")
	if err != nil {
		t.Fatal(err)
	}
	if id, err := s.ClusterByKey(ctx, key); err != nil || id != "east" {
		t.Fatalf("%q %v", id, err)
	}
	if _, err := s.ClusterByKey(ctx, key+"x"); !errors.Is(err, ErrNotFound) {
		t.Errorf("틀린 키: %v", err)
	}
	if rows, err := s.Clusters(ctx); err != nil || len(rows) != 1 || rows[0].LastSeen == nil {
		t.Errorf("마지막으로 본 때: %+v %v", rows, err)
	}
	if _, err := s.CreateCluster(ctx, who, "east", "default"); !errors.Is(err, ErrClusterExists) {
		t.Errorf("같은 이름: %v", err)
	}
	if err := s.DeleteCluster(ctx, who, "east"); err != nil {
		t.Fatal(err)
	}
	if _, err := s.ClusterByKey(ctx, key); !errors.Is(err, ErrNotFound) {
		t.Errorf("지운 키: %v", err)
	}
}
