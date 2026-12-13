package api

import (
	"encoding/json"
	"net/http"
	"regexp"
	"time"
	"unicode/utf8"

	"github.com/world-to-code/kube-scope/internal/backend/store"
)

// 격리 보기: 보안 도구가 탐지로 격리한 파드 (격리 라벨은 store.QuarantineLabel). 읽기만 한다 (격리하거나 푸는 동작은 챗봇의 승인 버튼으로).
// 격리하면 파드의 원래 라벨을 모두 떼고 격리 라벨 하나만 남긴다. 그래서 원래 앱은 어노테이션(original-labels)으로,
// 원래 워크로드는 격리 전 관측의 소유자로 찾는다.

const (
	quarantineWindow = 7 * 24 * time.Hour
	maxQuarantines   = 100
)

// 격리 상태.
const (
	quarantineHeld     = "held"     // 격리된 채 살아 있다
	quarantineGone     = "gone"     // 지워졌다 (조사를 마치고 지웠거나 노드가 사라졌다)
	quarantineReleased = "released" // 격리 라벨이 빠졌다
)

// Quarantine 은 격리된 파드 하나다.
type Quarantine struct {
	Pod           ResourceRef  `json:"pod"`
	Workload      *ResourceRef `json:"workload"` // 격리 전의 최상위 워크로드 (볼 수 있을 때만)
	App           string       `json:"app"`      // 원래 라벨의 앱 이름
	Reason        string       `json:"reason"`   // 챗봇이 적은 근거 (탐지 알림의 요약)
	QuarantinedAt *time.Time   `json:"quarantinedAt"`
	State         string       `json:"state"`
	StateAt       time.Time    `json:"stateAt"`             // 지워졌거나 풀린 시각, 격리 중이면 마지막 관측
	DeletedBy     string       `json:"deletedBy,omitempty"` // 지운 쪽이 지우기 직전에 남긴 이름 (어노테이션 …/deleted-by). 없으면 모른다
	Phase         string       `json:"phase"`
	Node          string       `json:"node"`
	// 사람이 격리했으면 그 사람 (어노테이션 …/quarantined-by, 격리 도구가 남김). 자동 격리면 비어 있다
	QuarantinedBy string `json:"quarantinedBy,omitempty"`
}

type quarantineList struct {
	Items []Quarantine `json:"items"`
	// 이 설치가 격리로 보는 라벨과 격리 도구의 어노테이션 이름 (화면이 그대로 보여 준다)
	Label       string            `json:"label"`
	Annotations map[string]string `json:"annotations"`
	From        time.Time         `json:"from"`
	To          time.Time         `json:"to"`
}

type quarantineFacts struct {
	Meta struct {
		Labels      map[string]string `json:"labels"`
		Annotations map[string]string `json:"annotations"`
	} `json:"meta"`
	Status struct {
		Phase string `json:"phase"`
	} `json:"status"`
	Spec struct {
		NodeName string `json:"nodeName"`
	} `json:"spec"`
}

// 어노테이션은 300자에서 잘리므로 JSON 으로 읽지 못하면 앱 이름만 찾아 본다.
var appInLabels = regexp.MustCompile(`"(?:app\.kubernetes\.io/name|app)"\s*:\s*"([^"]{1,253})"`)

func originalApp(raw string) string {
	var ls map[string]string
	if json.Unmarshal([]byte(raw), &ls) == nil {
		for _, k := range []string{"app.kubernetes.io/name", "app"} {
			if ls[k] != "" {
				return ls[k]
			}
		}
		return ""
	}
	if m := appInLabels.FindStringSubmatch(raw); m != nil {
		return m[1]
	}
	return ""
}

// shortText 는 글을 n 바이트 안으로 줄인다 (글자 중간에서 자르지 않는다).
func shortText(s string, n int) string {
	if len(s) <= n {
		return s
	}
	for n > 0 && !utf8.RuneStart(s[n]) {
		n--
	}
	return s[:n] + "…"
}

func toQuarantine(a store.Action, sc *store.Scope, r store.QuarantineRow) Quarantine {
	annReason, annQuarantinedAt, annOriginal := store.QuarantineAnnotations()
	var held, last quarantineFacts
	_ = json.Unmarshal(r.Pod.StatusJSON, &held)
	_ = json.Unmarshal(r.Last.StatusJSON, &last)
	q := Quarantine{Pod: refOf(r.Pod), App: originalApp(held.Meta.Annotations[annOriginal]), Reason: held.Meta.Annotations[annReason],
		Phase: held.Status.Phase, Node: held.Spec.NodeName, State: quarantineHeld, StateAt: r.Last.ObservedAt.UTC(),
		QuarantinedBy: shortText(held.Meta.Annotations[store.QuarantineQuarantinedBy()], 120)}
	if t, err := time.Parse(time.RFC3339, held.Meta.Annotations[annQuarantinedAt]); err == nil {
		t = t.UTC()
		q.QuarantinedAt = &t
	}
	switch _, still := last.Meta.Labels[store.QuarantineLabel]; {
	case r.Last.Deleted:
		q.State = quarantineGone
		// KubeScope 의 감사 기록(실제 사용자 이름)을 먼저, 없으면 지운 쪽이 남긴 어노테이션
		q.DeletedBy = shortText(r.DeletedVia, 120)
		if q.DeletedBy == "" {
			q.DeletedBy = shortText(last.Meta.Annotations[store.QuarantineDeletedBy()], 120)
		}
	case !still:
		q.State = quarantineReleased
	default:
		if last.Status.Phase != "" {
			q.Phase = last.Status.Phase
		}
	}
	// 워크로드는 그 워크로드를 볼 수 있을 때만 알려 준다.
	for _, o := range []*store.OwnerRef{r.Workload, r.Owner} {
		if o != nil && sc.Sees(a, o.Kind, r.Pod.Namespace, o.Name) {
			q.Workload = &ResourceRef{UID: o.UID, Kind: o.Kind, Namespace: r.Pod.Namespace, Name: o.Name}
			break
		}
	}
	return q
}

func (s *Server) quarantines(r *http.Request) (any, error) {
	to, err := s.parseAt(r)
	if err != nil {
		return nil, err
	}
	from := to.Add(-quarantineWindow)
	rows, err := s.store.Quarantines(r.Context(), s.cl(r.Context()), parseNamespace(r), from, to, maxQuarantines)
	if err != nil {
		return nil, err
	}
	sc := store.ScopeFrom(r.Context())
	annReason, annQuarantinedAt, annOriginal := store.QuarantineAnnotations()
	out := quarantineList{Items: make([]Quarantine, 0, len(rows)), From: from, To: to, Label: store.QuarantineLabel,
		Annotations: map[string]string{"reason": annReason, "quarantinedAt": annQuarantinedAt, "originalLabels": annOriginal}}
	for _, row := range rows {
		out.Items = append(out.Items, toQuarantine(store.History, sc, row))
	}
	return out, nil
}
