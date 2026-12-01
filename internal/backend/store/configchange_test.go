package store

import (
	"encoding/json"
	"testing"
	"time"

	"github.com/world-to-code/kube-scope/internal/agent/normalizer"
	"github.com/world-to-code/kube-scope/internal/backend/access"
)

func TestConfigChanges(t *testing.T) {
	s, ctx := open(t)
	at := func(m int) time.Time { return t0.Add(time.Duration(m) * time.Minute) }
	var all []normalizer.ResourceObservation
	add := func(uid, rv string, m int, snapshot bool, doc string) {
		o := obsWith(uid, rv, normalizer.EventTypeUpdated, at(m), normalizer.DerivedStatusUnknown, snapshot)
		o.Kind, o.Namespace, o.Name, o.StatusJSON = "ConfigMap", "a", uid, json.RawMessage(doc)
		all = append(all, o)
	}
	add("cm", "1", 0, false, `{"changedKeys":["old"]}`) // 구간 밖
	add("cm", "2", 10, false, `{"changedKeys":["open","closed"],"changedKeysMore":true}`)
	add("cm", "3", 11, false, `{"dataKeys":["open"]}`) // 라벨만 바뀜
	add("cm", "4", 12, true, `{"changedKeys":["open"]}`)
	add("other", "1", 10, false, `{"changedKeys":["x"]}`) // 묻지 않은 ConfigMap
	if _, err := s.Write(ctx, nil, all); err != nil {
		t.Fatal(err)
	}
	got, err := s.ConfigChanges(ctx, "default", []string{"cm"}, at(5), at(20))
	if err != nil || len(got) != 1 || !got[0].At.Equal(at(10)) || len(got[0].Keys) != 2 || !got[0].More || got[0].Hidden {
		t.Fatalf("변경: %+v %v", got, err)
	}

	// 볼 수 있는 키만 나온다. 이력 권한이 없으면 변경 자체가 나오지 않는다.
	cm := access.Scope{Namespace: "a", Resource: "configmaps", Name: access.Any}
	key := cm
	key.Key = "open"
	keyGrant := access.Grant{Permission: access.ConfigKeys, Scope: key}
	sc := scopeFor(t, stateOf(keyGrant, access.Grant{Permission: access.ResourceHistory, Scope: cm}), "u")
	got, err = s.ConfigChanges(WithScope(ctx, sc), "default", []string{"cm"}, at(5), at(20))
	if err != nil || len(got) != 1 || len(got[0].Keys) != 1 || got[0].Keys[0] != "open" || !got[0].Hidden {
		t.Errorf("키를 거른 변경: %+v %v", got, err)
	}
	sc = scopeFor(t, stateOf(keyGrant, access.Grant{Permission: access.ResourceView, Scope: cm}), "u")
	if got, err := s.ConfigChanges(WithScope(ctx, sc), "default", []string{"cm"}, at(5), at(20)); err != nil || len(got) != 0 {
		t.Errorf("이력 권한이 없는데 나왔다: %+v %v", got, err)
	}
}
