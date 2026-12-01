package normalizer

import (
	"fmt"
	"reflect"
	"strings"
	"testing"

	"k8s.io/apimachinery/pkg/runtime/schema"
)

var cmGVR = schema.GroupVersionResource{Version: "v1", Resource: "configmaps"}

// 값만 바뀌어도 남기고, 바뀐 키의 이름만 싣는다. 값은 어디에도 없다.
func TestConfigMapValueChange(t *testing.T) {
	n, sink := newNorm()
	before := makeConfigMap("default", "cm")
	before.Object["binaryData"] = map[string]interface{}{"logo": "T0xE"}
	after := bumpRV(before, "2")
	after.Object["data"] = map[string]interface{}{"key1": "NEW_VALUE", "key2": "SENSITIVE_VALUE_2", "added": "ADDED_VALUE"}
	after.Object["binaryData"] = map[string]interface{}{}

	n.OnUpdate(cmGVR, before, after)
	got := sink.drain()
	if len(got) != 1 || got[0].EventType != EventTypeUpdated {
		t.Fatalf("관측: %+v", got)
	}
	m := mustUnmarshalStatusJSON(t, got[0])
	if want := []interface{}{"added", "key1", "logo"}; !reflect.DeepEqual(m["changedKeys"], want) {
		t.Errorf("바뀐 키 %v, 기대 %v", m["changedKeys"], want)
	}
	for _, v := range []string{"SENSITIVE", "NEW_VALUE", "ADDED_VALUE", "T0xE"} {
		if strings.Contains(string(got[0].StatusJSON), v) {
			t.Errorf("값이 실렸다: %s", got[0].StatusJSON)
		}
	}

	// 키가 그대로이고 값만 바뀐 것도 남긴다. 어노테이션만 바뀐 것은 남기지 않는다.
	only := bumpRV(after, "3")
	only.Object["data"].(map[string]interface{})["key2"] = "OTHER"
	n.OnUpdate(cmGVR, after, only)
	if got := sink.drain(); len(got) != 1 {
		t.Errorf("값만 바뀐 관측 %d개", len(got))
	}
	n.OnUpdate(cmGVR, only, withAnnotation(only))
	if got := sink.drain(); len(got) != 0 {
		t.Errorf("어노테이션만 바뀐 관측 %d개", len(got))
	}

	// 라벨만 바뀌면 바뀐 키가 없다.
	labeled := bumpRV(only, "9")
	labeled.SetLabels(map[string]string{"a": "b"})
	n.OnUpdate(cmGVR, only, labeled)
	if got := sink.drain(); len(got) != 1 || strings.Contains(string(got[0].StatusJSON), "changedKeys") {
		t.Errorf("라벨만 바뀐 관측: %+v", got)
	}
}

// 계속 고쳐 쓰는 ConfigMap 은 줄인다. 다른 ConfigMap 과 키 목록이 바뀐 것은 그대로 남긴다.
func TestConfigMapValueChangeLimit(t *testing.T) {
	n, sink := newNorm()
	cur := makeConfigMap("default", "busy")
	for i := range 30 {
		next := bumpRV(cur, fmt.Sprint(100+i))
		next.Object["data"].(map[string]interface{})["key1"] = fmt.Sprint(i)
		n.OnUpdate(cmGVR, cur, next)
		cur = next
	}
	if got := len(sink.drain()); got != valueChangeBurst {
		t.Errorf("남긴 관측 %d개, 기대 %d", got, valueChangeBurst)
	}
	more := bumpRV(cur, "200")
	more.Object["data"].(map[string]interface{})["new"] = "x"
	n.OnUpdate(cmGVR, cur, more)
	other := makeConfigMap("default", "other")
	other.SetUID("other-uid")
	changed := bumpRV(other, "300")
	changed.Object["data"].(map[string]interface{})["key1"] = "x"
	n.OnUpdate(cmGVR, other, changed)
	if got := len(sink.drain()); got != 2 {
		t.Errorf("제한과 상관없는 관측 %d개, 기대 2", got)
	}
}

func TestChangedKeysLimit(t *testing.T) {
	keys := make([]string, 60)
	for i := range keys {
		keys[i] = fmt.Sprintf("k%02d", i)
	}
	obs := ResourceObservation{StatusJSON: []byte(`{}`)}
	addChangedKeys(&obs, keys)
	m := mustUnmarshalStatusJSON(t, obs)
	if got := m["changedKeys"].([]interface{}); len(got) != maxChangedKeys || m["changedKeysMore"] != true {
		t.Errorf("키 %d개, more %v", len(got), m["changedKeysMore"])
	}
	// 자리가 없으면 이름을 빼고 바뀐 것만 알린다.
	obs.StatusJSON = []byte(`{"a":"` + strings.Repeat("x", maxStatusJSONBytes-100) + `"}`)
	addChangedKeys(&obs, keys)
	m = mustUnmarshalStatusJSON(t, obs)
	if got := m["changedKeys"].([]interface{}); len(got) != 0 || m["changedKeysMore"] != true || len(obs.StatusJSON) > maxStatusJSONBytes {
		t.Errorf("키 %v, %d바이트", got, len(obs.StatusJSON))
	}
}
