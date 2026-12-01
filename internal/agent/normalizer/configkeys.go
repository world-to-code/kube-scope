package normalizer

import (
	"encoding/json"
	"reflect"
	"sort"
	"time"

	"golang.org/x/time/rate"
	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	"k8s.io/apimachinery/pkg/runtime/schema"
)

const (
	maxChangedKeys = 50
	// 값만 바뀐 ConfigMap 은 한 개당 잇따라 10번까지, 그 뒤로는 1분에 한 번만 남긴다.
	// 상태를 적어 두려고 몇 초마다 고쳐 쓰는 ConfigMap 이 기록을 채우지 않게 한다.
	valueChangeBurst = 10
	valueChangeEvery = time.Minute
)

// changedConfigKeys 는 값이 바뀌었거나 생기거나 없어진 ConfigMap 키의 이름이다.
// 값은 메모리에서 비교만 하고 싣지 않는다. 해시도 만들지 않는다: 짧은 값은 해시로 알아낼 수 있다.
func changedConfigKeys(gvr schema.GroupVersionResource, oldObj, newObj *unstructured.Unstructured) []string {
	if gvr.Group != "" || gvr.Resource != "configmaps" || oldObj.GetResourceVersion() == newObj.GetResourceVersion() {
		return nil
	}
	changed := map[string]bool{}
	for _, field := range []string{"data", "binaryData"} {
		before, _ := oldObj.Object[field].(map[string]interface{})
		after, _ := newObj.Object[field].(map[string]interface{})
		for k, v := range before {
			if w, ok := after[k]; !ok || !reflect.DeepEqual(v, w) {
				changed[k] = true
			}
		}
		for k := range after {
			if _, ok := before[k]; !ok {
				changed[k] = true
			}
		}
	}
	keys := make([]string, 0, len(changed))
	for k := range changed {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	return keys
}

// allowValueChange 는 값만 바뀐 것을 지금 남겨도 되는지다.
func (n *Normalizer) allowValueChange(uid string) bool {
	l, _ := n.valueChanges.LoadOrStore(uid, rate.NewLimiter(rate.Every(valueChangeEvery), valueChangeBurst))
	return l.(*rate.Limiter).Allow()
}

// addChangedKeys 는 이 관측에서 바뀐 키의 이름을 싣는다. 다 싣지 못하면 changedKeysMore 로 알린다.
// 몇 개를 뺐는지는 싣지 않는다: 키별 권한으로 숨긴 키의 수가 드러난다.
func addChangedKeys(obs *ResourceObservation, keys []string) {
	if len(keys) == 0 {
		return
	}
	doc := map[string]json.RawMessage{}
	if len(obs.StatusJSON) > 0 && json.Unmarshal(obs.StatusJSON, &doc) != nil {
		return
	}
	more := len(keys) > maxChangedKeys
	if more {
		keys = keys[:maxChangedKeys]
	}
	for {
		doc["changedKeys"], _ = json.Marshal(keys) // 문자열 목록은 실패하지 않는다
		if more {
			doc["changedKeysMore"] = json.RawMessage("true")
		}
		data, err := json.Marshal(doc)
		if err != nil {
			return
		}
		if len(data) <= maxStatusJSONBytes {
			obs.StatusJSON = data
			return
		}
		if len(keys) == 0 {
			return
		}
		keys, more = []string{}, true
	}
}
