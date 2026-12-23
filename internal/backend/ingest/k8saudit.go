package ingest

import (
	"context"
	"crypto/subtle"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"slices"
	"sort"
	"strings"
	"time"

	"github.com/world-to-code/kube-scope/internal/backend/store"
)

// K8sAuditPath 는 쿠버네티스 API 서버의 감사 웹훅(audit.k8s.io/v1 EventList)을 받는 경로다.
// 사람의 로그인 대신 에이전트와 같은 클러스터 키(Bearer)로 확인한다.
const K8sAuditPath = "/api/v1/ingest/k8s-audit"

// AuditWriter 는 받은 감사 이벤트를 저장한다.
type AuditWriter interface {
	WriteK8sAudit(ctx context.Context, cluster string, items []store.K8sAudit) (int64, error)
}

type auditEvent struct {
	AuditID    string `json:"auditID"`
	Stage      string `json:"stage"`
	RequestURI string `json:"requestURI"`
	Verb       string `json:"verb"`
	User       struct {
		Username string   `json:"username"`
		Groups   []string `json:"groups"`
	} `json:"user"`
	ImpersonatedUser *struct {
		Username string `json:"username"`
	} `json:"impersonatedUser"`
	SourceIPs []string `json:"sourceIPs"`
	UserAgent string   `json:"userAgent"`
	ObjectRef *struct {
		Resource    string `json:"resource"`
		Namespace   string `json:"namespace"`
		Name        string `json:"name"`
		APIGroup    string `json:"apiGroup"`
		Subresource string `json:"subresource"`
	} `json:"objectRef"`
	ResponseStatus *struct {
		Code int `json:"code"`
	} `json:"responseStatus"`
	RequestObject  json.RawMessage `json:"requestObject"`
	StageTimestamp time.Time       `json:"stageTimestamp"`
}

// 한 번에 받는 본문의 상한. API 서버는 배치(기본 최대 400개)로 보낸다.
const auditBodyMax = 8 << 20

// K8sAuditHandler 는 감사 웹훅 처리기다.
func (s *Server) K8sAuditHandler(w AuditWriter) http.Handler {
	return http.HandlerFunc(func(rw http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost {
			http.Error(rw, "POST 만 받습니다", http.StatusMethodNotAllowed)
			return
		}
		cluster, ok := s.authorizeHTTP(r)
		if !ok {
			http.Error(rw, "키가 맞지 않습니다", http.StatusUnauthorized)
			return
		}
		var list struct {
			Items []auditEvent `json:"items"`
		}
		if err := json.NewDecoder(io.LimitReader(r.Body, auditBodyMax)).Decode(&list); err != nil {
			http.Error(rw, "EventList 가 아닙니다", http.StatusBadRequest)
			return
		}
		items := keepAudit(list.Items)
		ctx, cancel := context.WithTimeout(r.Context(), s.WriteTimeout)
		defer cancel()
		if _, err := w.WriteK8sAudit(ctx, cluster, items); err != nil {
			s.log.Error("API 서버 감사 기록 저장 실패", "cluster", cluster, "error", err)
			// API 서버는 실패하면 다시 보낸다. 같은 감사 ID 는 한 번만 남는다.
			http.Error(rw, "저장하지 못했습니다", http.StatusServiceUnavailable)
			return
		}
		rw.WriteHeader(http.StatusOK)
	})
}

func (s *Server) authorizeHTTP(r *http.Request) (string, bool) {
	got, bearer := strings.CutPrefix(r.Header.Get("Authorization"), "Bearer ")
	if !bearer || got == "" {
		return "", false
	}
	if subtle.ConstantTimeCompare([]byte(got), []byte(s.apiKey)) == 1 {
		return s.Local, true
	}
	if s.Keys != nil {
		id, err := s.Keys.ClusterByKey(r.Context(), got)
		if err == nil && id != "" && id != s.Local {
			return id, true
		}
		if err != nil && !errors.Is(err, store.ErrNotFound) {
			s.log.Warn("클러스터 키 확인 실패", "error", err)
		}
	}
	return "", false
}

var mutating = map[string]bool{"create": true, "update": true, "patch": true, "delete": true}

// machine 은 사람이 아닌 요청자다: 컨트롤러, 노드, API 서버 자신, kube-system 의 서비스 계정.
func machine(user string) bool {
	return strings.HasPrefix(user, "system:node:") || strings.HasPrefix(user, "system:kube-") || user == "system:apiserver" ||
		strings.HasPrefix(user, "system:serviceaccount:kube-system:")
}

// 이 도구들의 변경은 다른 기록(KubeScope 감사 기록, Argo CD 배포 이력)이 이미 누가 했는지 말한다.
func ownTool(manager, agent string) bool {
	return manager == "kubescope" || strings.HasPrefix(manager, "argocd") || strings.HasPrefix(strings.ToLower(agent), "argocd")
}

// 값을 남겨도 되는 칸. 그 밖은 경로만 남긴다 (env 값, 명령 인자에 비밀이 있을 수 있다).
var safeLeaf = map[string]bool{"image": true, "replicas": true, "cpu": true, "memory": true, "nvidia.com/gpu": true, "ephemeral-storage": true,
	"kubectl.kubernetes.io/restartedAt": true, "paused": true, "suspend": true, "schedule": true, "unschedulable": true}

const maxChanges = 12

func keepAudit(events []auditEvent) []store.K8sAudit {
	var out []store.K8sAudit
	for _, e := range events {
		if e.Stage != "ResponseComplete" || e.ObjectRef == nil || e.ObjectRef.Resource == "" || machine(e.User.Username) {
			continue
		}
		// 변경과, 보안 관제가 보는 Secret 읽기. exec·attach·port-forward 는 create 로 온다.
		secretRead := e.ObjectRef.Resource == "secrets" && (e.Verb == "get" || e.Verb == "list")
		if !mutating[e.Verb] && !secretRead {
			continue
		}
		code := 0
		if e.ResponseStatus != nil {
			code = e.ResponseStatus.Code
		}
		// 성공(2xx, exec 의 101)과 막힌 것(401, 403)을 남긴다.
		if !(code >= 200 && code < 300 || code == 101 || code == 401 || code == 403) {
			continue
		}
		o := e.ObjectRef
		// 이벤트·리스는 잡음이고, 인증 관련 요청(토큰 리뷰 등)은 대상이 아니다.
		if o.Resource == "events" || o.Resource == "leases" || strings.HasSuffix(o.Resource, "reviews") {
			continue
		}
		manager := ""
		if u, err := url.Parse(e.RequestURI); err == nil {
			manager = u.Query().Get("fieldManager")
		}
		if ownTool(manager, e.UserAgent) {
			continue
		}
		a := store.K8sAudit{AuditID: e.AuditID, At: e.StageTimestamp.UTC(), User: e.User.Username, Groups: e.User.Groups, Verb: e.Verb,
			Group: o.APIGroup, Resource: o.Resource, Subresource: o.Subresource, Namespace: o.Namespace, Name: o.Name,
			FieldManager: manager, UserAgent: trim(e.UserAgent, 200), Code: code, Changes: []string{}}
		if e.ImpersonatedUser != nil {
			a.Impersonated = e.ImpersonatedUser.Username
		}
		if len(e.SourceIPs) > 0 {
			a.SourceIP = e.SourceIPs[0]
		}
		// Secret 은 키 이름도 남기지 않고, ConfigMap 은 키 이름만 남긴다.
		if o.Resource != "secrets" && (e.Verb == "patch" || e.Verb == "update") && len(e.RequestObject) > 0 {
			var obj any
			if json.Unmarshal(e.RequestObject, &obj) == nil {
				if e.Verb == "update" {
					a.Changes = append(a.Changes, "전체 교체")
				} else {
					a.Changes = changesOf(obj, o.Resource == "configmaps")
				}
			}
		}
		out = append(out, a)
	}
	return out
}

// changesOf 는 patch 본문을 "경로=값" 줄로 편다. 값은 safeLeaf 칸만, 이름이 있는 목록 항목은 [이름] 으로 적는다.
func changesOf(patch any, keysOnly bool) []string {
	var out []string
	var walk func(path string, v any)
	walk = func(path string, v any) {
		if len(out) >= maxChanges {
			return
		}
		switch x := v.(type) {
		case map[string]any:
			keys := make([]string, 0, len(x))
			for k := range x {
				if !strings.HasPrefix(k, "$") { // strategic merge 지시어
					keys = append(keys, k)
				}
			}
			sort.Strings(keys)
			for _, k := range keys {
				p := k
				if path != "" {
					p = path + "." + k
				}
				walk(p, x[k])
			}
		case []any:
			for i, item := range x {
				name := fmt.Sprint(i)
				if m, ok := item.(map[string]any); ok {
					if n, ok := m["name"].(string); ok {
						name = n
					}
				}
				walk(fmt.Sprintf("%s[%s]", path, name), item)
			}
		default:
			leaf := path[strings.LastIndexAny(path, ".]")+1:]
			switch {
			case keysOnly && (strings.HasPrefix(path, "data.") || strings.HasPrefix(path, "binaryData.")):
				out = append(out, path)
			case safeLeaf[leaf] || strings.HasSuffix(path, "kubectl.kubernetes.io/restartedAt") || strings.HasSuffix(path, "nvidia.com/gpu"):
				out = append(out, fmt.Sprintf("%s=%s", path, trim(fmt.Sprint(x), 120)))
			case leaf == "name" && strings.HasSuffix(path, "].name"):
				// 목록 항목의 이름은 경로에 이미 있다
			default:
				out = append(out, path)
			}
		}
	}
	walk("", patch)
	return slices.Compact(out)
}

func trim(s string, n int) string {
	if len(s) <= n {
		return s
	}
	return s[:n]
}
