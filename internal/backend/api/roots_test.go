package api

import (
	"context"
	"testing"

	"github.com/world-to-code/kube-scope/internal/backend/store"
)

func TestRootsOf(t *testing.T) {
	own := func(uid, kind string, refs ...store.OwnerRef) store.OwnerRow {
		return store.OwnerRow{UID: uid, Kind: kind, Namespace: "demo", Name: uid, OwnerRefs: refs}
	}
	ref := func(uid string) store.OwnerRef { return store.OwnerRef{UID: uid} }
	f := &fakeReader{owners: map[string]store.OwnerRow{
		"pod": own("pod", "Pod", ref("other"), store.OwnerRef{UID: "rs", Controller: true}), "other": own("other", "ConfigMap"),
		"rs": own("rs", "ReplicaSet", ref("dep")), "dep": own("dep", "Deployment", ref("notCollected")),
		"static": own("static", "Pod", ref("node")), "node": own("node", "Node"),
		"x": own("x", "Job", ref("y")), "y": own("y", "Job", ref("x")),
	}}
	s, _ := newTestServer(f)
	got, err := s.rootsOf(context.Background(), []string{"pod", "rs", "dep", "static", "x", "missing", "", "pod"})
	if err != nil {
		t.Fatal(err)
	}
	if got["pod"].UID != "dep" || got["pod"].Kind != "Deployment" || got["rs"].UID != "dep" {
		t.Errorf("사슬의 맨 위: %+v", got)
	}
	for _, uid := range []string{"dep", "static", "missing", ""} {
		if r, ok := got[uid]; ok {
			t.Errorf("%q 는 없어야 한다: %+v", uid, r)
		}
	}
}
