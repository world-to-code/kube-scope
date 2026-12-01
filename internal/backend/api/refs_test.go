package api

import (
	"context"
	"strings"
	"testing"

	"github.com/world-to-code/kube-scope/internal/backend/store"
)

func TestHideRefs(t *testing.T) {
	st := NewState(t0, []store.ResourceRow{
		{UID: "seen", Kind: "Pod", Namespace: "a", Name: "seen-pod"},
		{UID: "cm", Kind: "ConfigMap", Namespace: "a", Name: "seen-conf"},
		{UID: "other", Kind: "ConfigMap", Namespace: "b", Name: "secret-conf"}, // 이름만 같은 다른 네임스페이스의 것
	})
	slice := store.ResourceRow{Kind: "EndpointSlice", Namespace: "a", StatusJSON: []byte(`{"targets":["seen","secret-uid"],"endpoints":[
		{"addresses":["10.0.0.1"],"target":{"kind":"Pod","name":"seen-pod","uid":"seen"}},
		{"addresses":["10.0.0.2"],"hostname":"secret-host","target":{"kind":"Pod","name":"secret-pod","uid":"secret-uid"}}]}`)}
	const vols = `"volumes":[{"type":"configMap","source":"seen-conf"},{"type":"configMap","source":"secret-conf"},{"type":"persistentVolumeClaim","source":"secret-pvc"}]`
	deploy := store.ResourceRow{Kind: "Deployment", Namespace: "a", StatusJSON: []byte(`{"spec":{"template":{` + vols + `}}}`)}
	pod := store.ResourceRow{Kind: "Pod", Namespace: "a", StatusJSON: []byte(`{"spec":{` + vols + `,"uses":{"configMaps":["seen-conf","secret-conf"],"persistentVolumeClaims":["secret-pvc"]}}}`)}

	scope, err := store.NewScope(nil)
	if err != nil {
		t.Fatal(err)
	}
	ctx := store.WithScope(context.Background(), scope)
	for _, tc := range []struct {
		row  store.ResourceRow
		want []string
	}{
		{slice, []string{"seen-pod", `"targets":["seen"]`, "10.0.0.2", `"targetHidden":true`}},
		{deploy, []string{"seen-conf", `"sourceHidden":true`}},
		{pod, []string{`"configMaps":["seen-conf"]`, `"persistentVolumeClaims":[]`}},
	} {
		got := string(hideRefs(ctx, st, tc.row))
		for _, w := range tc.want {
			if !strings.Contains(got, w) {
				t.Errorf("%s: %s 가 없다: %s", tc.row.Kind, w, got)
			}
		}
		if strings.Contains(got, "secret") {
			t.Errorf("%s: 볼 수 없는 리소스가 나온다: %s", tc.row.Kind, got)
		}
		if all := hideRefs(context.Background(), st, tc.row); string(all) != string(tc.row.StatusJSON) {
			t.Errorf("%s: 제한이 없으면 그대로여야 한다", tc.row.Kind)
		}
	}
	if got := hideRefs(ctx, st, store.ResourceRow{Kind: "Pod", StatusJSON: []byte(`{"spec":`)}); got != nil {
		t.Errorf("깨진 내용은 내보내지 않는다: %s", got)
	}
}
