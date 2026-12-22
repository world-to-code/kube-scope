// Package live 는 API 서버의 지금 값을 로그인한 사용자의 신원으로 읽고, 워크로드의 재시작과 크기 조정, ConfigMap 값 수정, 리소스 삭제, YAML 수정, 리소스 만들기를 한다.
// 조회용 백엔드와 따로 실행하고, 로그인과 KubeScope 권한을 스스로 확인한다. 쿠버네티스 RBAC 도 허용해야 값을 준다.
// 값은 응답에만 싣는다. DB, 로그, 캐시에 두지 않는다.
package live

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"time"

	corev1 "k8s.io/api/core/v1"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/util/validation"
	"k8s.io/client-go/rest"

	"github.com/world-to-code/kube-scope/internal/backend/access"
	"github.com/world-to-code/kube-scope/internal/backend/auth"
	"github.com/world-to-code/kube-scope/internal/backend/kubeid"
	"github.com/world-to-code/kube-scope/internal/backend/store"
)

const (
	// Path 는 이 부품이 받는 경로의 앞부분이다. 게이트웨이가 이 경로만 여기로 보낸다.
	Path = "/api/v1/live/"

	requestTimeout = 15 * time.Second
	kubeTimeout    = 10 * time.Second
)

// Store 는 계정과 권한을 읽고 감사 기록을 남긴다.
type Store interface {
	ActorFor(ctx context.Context, issuer, subject string) (store.Actor, error)
	LoadAccess(ctx context.Context) (*access.State, error)
	AuditConfigRead(ctx context.Context, who store.Actor, namespace, name, key, reason string) error
	AuditSecret(ctx context.Context, who store.Actor, action, namespace, name, key, reason string) error
	AuditLogRead(ctx context.Context, who store.Actor, namespace, name, uid, container string, previous, follow bool, reason string) error
	AuditYAMLRead(ctx context.Context, who store.Actor, kind, namespace, name, uid, reason string) error
	AuditConfigEdit(ctx context.Context, who store.Actor, namespace, name, key string, preview bool, phase, reason string) error
	AuditChange(ctx context.Context, who store.Actor, c store.WorkloadChange) error
	AuditCommand(ctx context.Context, who store.Actor, namespace, name, uid, container, session, line string, approx, cancelled bool) error
	// AuditTerminalFlag 는 터미널 세션 판단이 이상 단계로 오른 것을 남긴다.
	AuditTerminalFlag(ctx context.Context, who store.Actor, f store.TerminalFlag) error
	OwnerScopes(ctx context.Context, cluster, uid string) ([]string, error)
	AuditNodeLogs(ctx context.Context, who store.Actor, node, service, reason string) error
	OpenNodeShell(ctx context.Context, user, node, grant string, expires time.Time) (string, error)
	SetNodeShellPod(ctx context.Context, id, pod, uid string) error
	CloseNodeShell(ctx context.Context, id string) error
	OpenNodeShellByPod(ctx context.Context, pod string) (store.NodeShell, error)
	AuditNodeShell(ctx context.Context, who store.Actor, node, session, pod, phase, reason string) error
	AuditNodeCommand(ctx context.Context, who store.Actor, node, session, line string, approx, cancelled bool) error
	AuditTerminalSession(ctx context.Context, who store.Actor, session, pod, phase, reason string) error
	AuditTerminalCommand(ctx context.Context, who store.Actor, session, line string, approx, cancelled bool) error
	AuditTerminalAPI(ctx context.Context, who store.Actor, a store.TerminalAPI) error
	// PodsOnNode 는 수집한 기록에서 그 노드에 배정된 Pod 다.
	PodsOnNode(ctx context.Context, cluster, node string) ([]store.ResourceRow, error)
}

// GetConfigMap 은 username 의 신원으로 ConfigMap 을 읽는다.
type GetConfigMap func(ctx context.Context, username, namespace, name string) (*corev1.ConfigMap, error)

// Impersonate 는 요청마다 그 사용자를 대신하는 GetConfigMap 을 만든다. 대신하지 않는 요청은 보내지 않는다.
func Impersonate(base *rest.Config) GetConfigMap {
	return func(ctx context.Context, username, namespace, name string) (*corev1.ConfigMap, error) {
		cs, err := clientFor(base, username)
		if err != nil {
			return nil, err
		}
		return cs.CoreV1().ConfigMaps(namespace).Get(ctx, name, metav1.GetOptions{})
	}
}

// Server 는 실시간 조회 API 다.
type Server struct {
	store      Store
	get        GetConfigMap
	pods       Pods
	object     GetObject
	patch      PatchObject
	remove     DeleteObject
	create     CreateObject
	secrets    SecretReader // List 가 없으면 Secret 보기를 쓰지 않는다
	list       ListObjects  // 없으면 바꾸기 전의 영향을 계산하지 않는다
	cluster    string       // 수집한 소유자를 찾을 클러스터
	identities string       // 사용자 신원을 두는 네임스페이스
	log        *slog.Logger
	now        func() time.Time
	follow     followLimits
	slots      slots
	terminals  Terminals        // 없으면 터미널을 쓰지 않는다
	evict      EvictPod         // 없으면 노드 비우기를 쓰지 않는다
	nodeLogs   NodeLogs         // 없으면 노드 로그를 쓰지 않는다
	nodeShell  *nodeShell       // 없으면 긴급 노드 셸을 쓰지 않는다
	kubectl    *kubectlTerminal // 없으면 kubectl 터미널을 쓰지 않는다
	schemas    *schemaCache     // 없으면 스키마 API 를 두지 않는다
	origin     string
	exec       execLimits
	// 터미널과 이어보기는 따로 센다.
	terminalSlots slots
	stopping      context.Context
	stop          context.CancelFunc
}

// Stop 은 열려 있는 이어보기를 끝낸다. 그러지 않으면 종료할 때 연결이 끝나기를 기다린다.
func (s *Server) Stop() { s.stop() }

func New(st Store, get GetConfigMap, pods Pods, object GetObject, patch PatchObject, remove DeleteObject, create CreateObject, cluster, identities string, log *slog.Logger) *Server {
	stopping, stop := context.WithCancel(context.Background())
	return &Server{store: st, get: get, pods: pods, object: object, patch: patch, remove: remove, create: create, cluster: cluster, identities: identities, log: log, now: time.Now,
		follow: defaultFollow, exec: defaultExec, stopping: stopping, stop: stop}
}

// Routes 는 엔드포인트를 단다. 반드시 auth.Protect 안에 둔다.
// 키 이름이 주소에 실려 프록시 로그에 남지 않게 본문으로 받는다. POST 라서 다른 사이트에서 온 요청도 걸러진다.
func (s *Server) Routes(outer *http.ServeMux) {
	mux := http.NewServeMux()
	// 다른 클러스터를 고른 화면에서 온 요청은 받지 않는다. live 는 이 클러스터의 API 서버에만 닿으므로,
	// 같은 이름의 다른 대상을 보여 주거나 바꾸게 된다.
	outer.Handle(Path, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if c := r.URL.Query().Get("cluster"); c != "" && c != s.cluster {
			fail(w, http.StatusNotFound, "cluster_not_found", "다른 클러스터의 지금 값은 볼 수 없습니다")
			return
		}
		mux.ServeHTTP(w, r)
	}))
	mux.HandleFunc("POST "+Path+"configmaps/value", s.configValue)
	mux.HandleFunc("POST "+Path+"configmaps/edit", s.editConfig)
	if s.secrets.List != nil && s.secrets.Get != nil {
		mux.HandleFunc("POST "+Path+"secrets/list", s.secretList)
		mux.HandleFunc("POST "+Path+"secrets/keys", s.secretKeys)
		mux.HandleFunc("POST "+Path+"secrets/value", s.secretValue)
	}
	mux.HandleFunc("POST "+Path+"pods/logs", s.podLogs)
	mux.HandleFunc("POST "+Path+"pods/logs/follow", s.followLogs)
	mux.HandleFunc("POST "+Path+"resources/yaml", s.objectYAML)
	mux.HandleFunc("POST "+Path+"workloads/change", s.changeWorkload)
	mux.HandleFunc("POST "+Path+"nodes/change", s.changeNode)
	if s.evict != nil {
		mux.HandleFunc("POST "+Path+"nodes/drain", s.drainNode)
	}
	if s.nodeLogs != nil {
		mux.HandleFunc("POST "+Path+"nodes/logs", s.readNodeLogs)
	}
	if s.nodeShell != nil && s.terminals != nil {
		mux.HandleFunc("POST "+Path+"nodes/shell", s.openNodeShell)
	}
	mux.HandleFunc("POST "+Path+"resources/delete", s.deleteResource)
	mux.HandleFunc("POST "+Path+"resources/edit", s.editResource)
	mux.HandleFunc("POST "+Path+"resources/create", s.createResource)
	if s.schemas != nil {
		mux.HandleFunc("GET "+Path+"schema", s.schema)
	}
	if s.kubectl != nil && s.terminals != nil {
		mux.HandleFunc("POST "+Path+"terminal", s.openTerminal)
	}
	if s.terminals != nil {
		mux.HandleFunc("GET "+Path+"pods/exec", s.execPod) // WebSocket. 대상은 주소가 아니라 첫 메시지로 받는다
	}
}

type configInput struct {
	Namespace string `json:"namespace"`
	Name      string `json:"name"`
	Key       string `json:"key"`
}

type configValue struct {
	Value           string    `json:"value"`
	Binary          bool      `json:"binary"` // true 면 value 는 base64
	ResourceVersion string    `json:"resourceVersion"`
	ReadAt          time.Time `json:"readAt"`
}

func (s *Server) configValue(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	ctx, cancel := context.WithTimeout(r.Context(), requestTimeout)
	defer cancel()

	session, ok := auth.UserFrom(ctx)
	if !ok {
		fail(w, http.StatusUnauthorized, "unauthenticated", "로그인이 필요합니다")
		return
	}
	who, err := s.store.ActorFor(ctx, session.Issuer, session.Subject)
	if errors.Is(err, store.ErrNotFound) {
		fail(w, http.StatusForbidden, "not_registered", "KubeScope 사용자로 등록되지 않은 계정입니다")
		return
	}
	if err != nil {
		s.internal(w, "사용자 확인", err)
		return
	}
	var in configInput
	dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, 4<<10))
	dec.DisallowUnknownFields()
	// 이름의 형식을 확인한다: 권한의 범위에서 뜻이 있는 * 같은 값은 대상이 될 수 없다.
	if dec.Decode(&in) != nil || len(validation.IsDNS1123Label(in.Namespace)) > 0 ||
		len(validation.IsDNS1123Subdomain(in.Name)) > 0 || len(validation.IsConfigMapKey(in.Key)) > 0 {
		fail(w, http.StatusBadRequest, "bad_request", "입력값이 올바르지 않습니다")
		return
	}

	// 1. KubeScope 권한. 워크로드로 정한 권한(owner)은 여기서 따지지 않으므로 값을 열지 않는다.
	st, err := s.store.LoadAccess(ctx)
	if err != nil {
		s.internal(w, "권한 조회", err)
		return
	}
	target := access.Scope{Namespace: in.Namespace, Resource: "configmaps", Name: in.Name, Key: in.Key}
	if !st.Can(who.ID, access.ConfigValues, target) {
		if st.Can(who.ID, access.ConfigKeys, target) {
			s.deny(ctx, w, who, in, "forbidden", http.StatusForbidden, "forbidden", "이 키의 값을 볼 권한이 없습니다")
		} else { // 볼 수 없는 키는 있는지도 알려 주지 않는다
			s.deny(ctx, w, who, in, "not_found", http.StatusNotFound, "not_found", "대상을 찾을 수 없습니다")
		}
		return
	}

	// 2. 쿠버네티스 RBAC. 이 부품의 권한이 아니라 사용자의 신원으로 읽는다.
	username, err := kubeid.Username(s.identities, who.ID)
	if err != nil {
		s.internal(w, "신원", err)
		return
	}
	cm, err := s.get(ctx, username, in.Namespace, in.Name)
	switch {
	case apierrors.IsForbidden(err):
		s.deny(ctx, w, who, in, "kubernetes_forbidden", http.StatusForbidden, "kubernetes_forbidden", "쿠버네티스 권한(RBAC)으로는 이 ConfigMap을 읽을 수 없습니다")
		return
	case apierrors.IsNotFound(err):
		fail(w, http.StatusNotFound, "not_found", "대상을 찾을 수 없습니다")
		return
	case err != nil:
		// 오류 문장에 응답 내용이 섞일 수 있어 종류만 남긴다.
		s.log.Error("ConfigMap 읽기 실패", "reason", string(apierrors.ReasonForError(err)), "type", fmt.Sprintf("%T", err))
		fail(w, http.StatusBadGateway, "kubernetes_unavailable", "API 서버에서 값을 읽지 못했습니다")
		return
	}
	out := configValue{ResourceVersion: cm.ResourceVersion, ReadAt: s.now().UTC()}
	if v, ok := cm.Data[in.Key]; ok {
		out.Value = v
	} else if raw, ok := cm.BinaryData[in.Key]; ok {
		out.Value, out.Binary = base64.StdEncoding.EncodeToString(raw), true
	} else {
		fail(w, http.StatusNotFound, "not_found", "대상을 찾을 수 없습니다")
		return
	}

	// 3. 기록하지 못하면 값도 주지 않는다.
	if err := s.store.AuditConfigRead(ctx, who, in.Namespace, in.Name, in.Key, ""); err != nil {
		s.internal(w, "감사 기록", err)
		return
	}
	reply(w, http.StatusOK, out)
}

func (s *Server) deny(ctx context.Context, w http.ResponseWriter, who store.Actor, in configInput, reason string, status int, code, msg string) {
	if err := s.store.AuditConfigRead(ctx, who, in.Namespace, in.Name, in.Key, reason); err != nil {
		s.internal(w, "감사 기록", err)
		return
	}
	fail(w, status, code, msg)
}

func (s *Server) internal(w http.ResponseWriter, what string, err error) {
	s.log.Error("실시간 조회 오류", "step", what, "error", err)
	fail(w, http.StatusInternalServerError, "internal", "서버 오류")
}

func fail(w http.ResponseWriter, status int, code, msg string) {
	reply(w, status, map[string]any{"error": map[string]string{"code": code, "message": msg}})
}

func reply(w http.ResponseWriter, status int, body any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(body) // 받는 쪽이 끊긴 것이라 할 일이 없다
}
