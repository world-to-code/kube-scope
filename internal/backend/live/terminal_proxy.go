package live

import (
	"bytes"
	"context"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/sha256"
	"crypto/tls"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/base64"
	"encoding/json"
	"encoding/pem"
	"fmt"
	"io"
	"log/slog"
	"math/big"
	"net/http"
	"net/http/httputil"
	"net/url"
	"reflect"
	"strings"
	"sync"
	"time"

	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/runtime/schema"
	"k8s.io/client-go/discovery"
	"k8s.io/client-go/discovery/cached/memory"
	"k8s.io/client-go/metadata"
	"k8s.io/client-go/rest"
	"k8s.io/client-go/restmapper"

	"github.com/world-to-code/kube-scope/internal/backend/access"
	"github.com/world-to-code/kube-scope/internal/backend/store"
)

// TerminalProxy 는 kubectl 터미널의 kubectl 이 부르는 API 서버 앞의 프록시다.
// 세션 키로 사람을 찾고, 요청마다 KubeScope 권한을 본 뒤 그 사람의 신원으로 대신 보낸다.
// 바꾸는 요청과 exec·logs, 막은 요청은 감사 기록에 남기고, 남기지 못하면 보내지 않는다.
type TerminalProxy struct {
	base    *rest.Config
	store   Store
	cluster string
	log     *slog.Logger
	cert    tls.Certificate
	ca      []byte
	// namespaced 는 그 종류가 네임스페이스에 속하는지다. 모르는 종류면 오류다.
	namespaced func(group, version, resource string) (bool, error)
	// forward 는 세션 하나가 API 서버로 보내는 길이다. 시험에서 바꾼다.
	forward func(base *rest.Config, username string) (http.RoundTripper, *url.URL, error)
	// owners 는 이름으로 덮이지 않을 때 그 객체를 만든 워크로드를 찾는다 (워크로드로 준 권한).
	owners func(ctx context.Context, s *termSession, req apiRequest) ([]string, error)

	mu       sync.Mutex
	sessions map[string]*termSession
}

type termSession struct {
	who      store.Actor
	username string
	term     string
	proxy    *httputil.ReverseProxy
	ctx      context.Context
	cancel   context.CancelFunc
	cfg      *rest.Config

	mu     sync.Mutex
	state  *access.State
	loaded time.Time
}

const (
	proxyStateTTL = 3 * time.Second
	proxyBodyMax  = 3 << 20
)

// NewTerminalProxy 는 host(작업 Pod 에서 본 이름)의 자체 서명 인증서를 만들고, 종류를 API 서버의 목록으로 판단한다.
func NewTerminalProxy(base *rest.Config, st Store, cluster, host string, log *slog.Logger) (*TerminalProxy, error) {
	cert, ca, err := selfSigned(host)
	if err != nil {
		return nil, err
	}
	dc, err := discovery.NewDiscoveryClientForConfig(base)
	if err != nil {
		return nil, err
	}
	mapper := restmapper.NewDeferredDiscoveryRESTMapper(memory.NewMemCacheClient(dc))
	p := &TerminalProxy{base: base, store: st, cluster: cluster, log: log, cert: cert, ca: ca, sessions: map[string]*termSession{}, forward: impersonated}
	p.namespaced = func(group, version, resource string) (bool, error) {
		gvk, err := mapper.KindFor(schema.GroupVersionResource{Group: group, Version: version, Resource: resource})
		if err != nil {
			return false, err
		}
		m, err := mapper.RESTMapping(gvk.GroupKind(), gvk.Version)
		if err != nil {
			return false, err
		}
		return m.Scope.Name() == "namespace", nil
	}
	p.owners = func(ctx context.Context, s *termSession, req apiRequest) ([]string, error) {
		mc, err := metadata.NewForConfig(s.cfg)
		if err != nil {
			return nil, err
		}
		gctx, cancel := context.WithTimeout(ctx, kubeTimeout)
		defer cancel()
		obj, err := mc.Resource(schema.GroupVersionResource{Group: req.group, Version: req.version, Resource: req.res}).Namespace(req.ns).Get(gctx, req.name, metav1.GetOptions{})
		if err != nil {
			return nil, nil // 읽지 못하면 워크로드로 준 권한은 쓰지 않는다
		}
		return st.OwnerScopes(ctx, cluster, string(obj.GetUID()))
	}
	return p, nil
}

// impersonated 는 username 을 대신해 API 서버로 보내는 길이다. 업그레이드(exec 의 SPDY)를 위해 HTTP/1.1 만 쓴다.
func impersonated(base *rest.Config, username string) (http.RoundTripper, *url.URL, error) {
	cfg, err := configFor(base, username)
	if err != nil {
		return nil, nil, err
	}
	cfg.Timeout = 0
	cfg.NextProtos = []string{"http/1.1"}
	rt, err := rest.TransportFor(cfg)
	if err != nil {
		return nil, nil, err
	}
	u, err := url.Parse(cfg.Host)
	if err != nil {
		return nil, nil, err
	}
	if u.Scheme == "" {
		u, err = url.Parse("https://" + cfg.Host)
	}
	return rt, u, err
}

// CA 는 kubeconfig 에 넣을 인증서다.
func (p *TerminalProxy) CA() []byte { return p.ca }

// TLSConfig 는 프록시를 여는 TLS 설정이다.
func (p *TerminalProxy) TLSConfig() *tls.Config {
	return &tls.Config{Certificates: []tls.Certificate{p.cert}, MinVersion: tls.VersionTLS12, NextProtos: []string{"http/1.1"}}
}

func selfSigned(host string) (tls.Certificate, []byte, error) {
	key, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		return tls.Certificate{}, nil, err
	}
	serial, err := rand.Int(rand.Reader, new(big.Int).Lsh(big.NewInt(1), 120))
	if err != nil {
		return tls.Certificate{}, nil, err
	}
	now := time.Now()
	tpl := &x509.Certificate{
		SerialNumber: serial, Subject: pkix.Name{CommonName: host}, DNSNames: []string{host},
		NotBefore: now.Add(-time.Hour), NotAfter: now.AddDate(1, 0, 0),
		KeyUsage: x509.KeyUsageDigitalSignature | x509.KeyUsageCertSign, ExtKeyUsage: []x509.ExtKeyUsage{x509.ExtKeyUsageServerAuth},
		BasicConstraintsValid: true, IsCA: true,
	}
	der, err := x509.CreateCertificate(rand.Reader, tpl, tpl, &key.PublicKey, key)
	if err != nil {
		return tls.Certificate{}, nil, err
	}
	kder, err := x509.MarshalECPrivateKey(key)
	if err != nil {
		return tls.Certificate{}, nil, err
	}
	certPEM := pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: der})
	cert, err := tls.X509KeyPair(certPEM, pem.EncodeToMemory(&pem.Block{Type: "EC PRIVATE KEY", Bytes: kder}))
	return cert, certPEM, err
}

func keyID(key string) string {
	h := sha256.Sum256([]byte(key))
	return string(h[:])
}

// add 는 세션 하나의 키를 만든다. 키는 이 프록시에서만 통하고, 버리면 그 키로 열린 요청도 끊는다.
func (p *TerminalProxy) add(who store.Actor, username, term string) (string, error) {
	rt, host, err := p.forward(p.base, username)
	if err != nil {
		return "", err
	}
	cfg, err := configFor(p.base, username)
	if err != nil {
		return "", err
	}
	b := make([]byte, 32)
	if _, err := rand.Read(b); err != nil {
		return "", err
	}
	key := "kst_" + base64.RawURLEncoding.EncodeToString(b)
	ctx, cancel := context.WithCancel(context.Background())
	s := &termSession{who: who, username: username, term: term, ctx: ctx, cancel: cancel, cfg: cfg}
	s.proxy = &httputil.ReverseProxy{
		Rewrite: func(pr *httputil.ProxyRequest) {
			pr.SetURL(host)
			pr.Out.Header.Del("Authorization")
			for h := range pr.Out.Header {
				if strings.HasPrefix(strings.ToLower(h), "impersonate-") {
					pr.Out.Header.Del(h)
				}
			}
		},
		Transport:     rt,
		FlushInterval: -1,
		ErrorHandler: func(w http.ResponseWriter, r *http.Request, err error) {
			if r.Context().Err() == nil {
				p.log.Warn("터미널 프록시 전달 실패", "error", err)
			}
			kubeStatus(w, http.StatusBadGateway, "ServiceUnavailable", "API 서버에 보내지 못했습니다")
		},
	}
	p.mu.Lock()
	p.sessions[keyID(key)] = s
	p.mu.Unlock()
	return key, nil
}

// revoke 는 키를 버리고 그 키로 열린 요청(watch, exec)을 끊는다.
func (p *TerminalProxy) revoke(key string) {
	if key == "" {
		return
	}
	p.mu.Lock()
	s := p.sessions[keyID(key)]
	delete(p.sessions, keyID(key))
	p.mu.Unlock()
	if s != nil {
		s.cancel()
	}
}

func (p *TerminalProxy) lookup(r *http.Request) *termSession {
	key, ok := strings.CutPrefix(r.Header.Get("Authorization"), "Bearer ")
	if !ok || key == "" {
		return nil
	}
	p.mu.Lock()
	defer p.mu.Unlock()
	return p.sessions[keyID(key)]
}

func (s *termSession) access(ctx context.Context, st Store) (*access.State, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.state != nil && time.Since(s.loaded) < proxyStateTTL {
		return s.state, nil
	}
	v, err := st.LoadAccess(ctx)
	if err != nil {
		return nil, err
	}
	s.state, s.loaded = v, time.Now()
	return v, nil
}

// kubeStatus 는 kubectl 이 읽는 오류다.
func kubeStatus(w http.ResponseWriter, code int, reason, msg string) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(code)
	_ = json.NewEncoder(w).Encode(map[string]any{"kind": "Status", "apiVersion": "v1", "metadata": map[string]any{},
		"status": "Failure", "message": "KubeScope: " + msg, "reason": reason, "code": code})
}

func (p *TerminalProxy) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	s := p.lookup(r)
	if s == nil {
		kubeStatus(w, http.StatusUnauthorized, "Unauthorized", "터미널 세션이 끝났습니다. KubeScope 에서 터미널을 다시 여세요")
		return
	}
	req := parseAPI(r.Method, r.URL.Path, r.URL.Query())
	if req.resource {
		ns, err := p.namespaced(req.group, req.version, req.res)
		switch {
		case err == nil:
			req.namespaced = ns
		case req.ns != "":
			req.namespaced = true
		default:
			kubeStatus(w, http.StatusNotFound, "NotFound", fmt.Sprintf("모르는 리소스입니다: %s", req.res))
			return
		}
	}
	var body []byte
	if r.Body != nil && (r.Method == http.MethodPost || r.Method == http.MethodPut || r.Method == http.MethodPatch) && req.sub == "" {
		var err error
		body, err = io.ReadAll(io.LimitReader(r.Body, proxyBodyMax+1))
		if err != nil {
			kubeStatus(w, http.StatusBadRequest, "BadRequest", "요청 본문을 읽지 못했습니다")
			return
		}
		if len(body) > proxyBodyMax {
			kubeStatus(w, http.StatusRequestEntityTooLarge, "RequestEntityTooLarge", "요청 본문이 3MiB 를 넘습니다")
			return
		}
		r.Body = io.NopCloser(bytes.NewReader(body))
		r.ContentLength = int64(len(body))
	}
	ctx, cancel := context.WithTimeout(r.Context(), recheckLimit)
	st, err := s.access(ctx, p.store)
	if err != nil {
		cancel()
		p.log.Error("터미널 프록시 권한 조회 실패", "error", err)
		kubeStatus(w, http.StatusServiceUnavailable, "ServiceUnavailable", "권한을 확인하지 못했습니다")
		return
	}
	rule := classifyAPI(req, body)
	reason := rule.deny
	if reason == "" {
		reason = p.check(ctx, s, st, req, rule)
	}
	entry := store.TerminalAPI{Session: s.term, Method: r.Method, Path: r.URL.Path, Verb: req.verb, Namespace: req.ns, Group: req.group,
		Resource: req.res, Name: req.name, Subresource: req.sub, Permission: string(rule.perm), Reason: reason, Denied: reason != ""}
	if reason != "" {
		if err := p.store.AuditTerminalAPI(ctx, s.who, entry); err != nil {
			p.log.Error("터미널 요청 기록 실패", "error", err)
		}
		cancel()
		kubeStatus(w, http.StatusForbidden, "Forbidden", reason)
		return
	}
	if rule.record {
		if err := p.store.AuditTerminalAPI(ctx, s.who, entry); err != nil {
			cancel()
			p.log.Error("터미널 요청 기록 실패", "error", err)
			kubeStatus(w, http.StatusServiceUnavailable, "ServiceUnavailable", "감사 기록에 남기지 못해 보내지 않았습니다")
			return
		}
	}
	cancel()
	// 세션을 닫으면 그 세션으로 열린 요청도 끝낸다.
	rctx, stop := context.WithCancel(r.Context())
	defer stop()
	defer context.AfterFunc(s.ctx, stop)()
	s.proxy.ServeHTTP(w, r.WithContext(rctx))
}

// check 는 터미널 권한(네임스페이스)과 요청에 맞는 권한을 본다. 막으면 까닭을 준다.
func (p *TerminalProxy) check(ctx context.Context, s *termSession, st *access.State, req apiRequest, rule proxyRule) string {
	if !req.resource {
		return ""
	}
	id := s.who.ID
	ns := ""
	if req.namespaced {
		ns = req.ns
		if ns == "" {
			ns = access.Any
		}
	}
	if ns != "" && ns != access.Any {
		if !st.Can(id, access.TerminalKubectl, access.Scope{Resource: "namespaces", Name: ns}) {
			return fmt.Sprintf("네임스페이스 %s 에서 kubectl 터미널 권한이 없습니다", ns)
		}
	} else if !st.CanAll(id, access.TerminalKubectl, "", "", "namespaces") {
		return "모든 네임스페이스(-A)나 노드처럼 네임스페이스가 없는 리소스는 kubectl 터미널 권한을 모든 네임스페이스로 받아야 합니다. -n 으로 네임스페이스를 고르세요"
	}
	if rule.perm == "" {
		return ""
	}
	name := req.name
	if name == "" && rule.name != "" {
		name = rule.name
	}
	label := access.Catalog[rule.perm].Label
	if name == "" || rule.all {
		if !st.CanAll(id, rule.perm, ns, req.group, req.res) {
			return fmt.Sprintf("%s 전부에 '%s' 권한이 없습니다. 이름을 붙여 하나씩 부르세요", req.res, label)
		}
		return ""
	}
	sc := access.Scope{Namespace: ns, Group: req.group, Resource: req.res, Name: name}
	if access.Catalog[rule.perm].Keyed {
		sc.Key = access.Any
	}
	if st.Can(id, rule.perm, sc) {
		return ""
	}
	if req.name != "" && p.owners != nil {
		owners, err := p.owners(ctx, s, req)
		if err != nil {
			p.log.Warn("터미널 프록시 소유자 조회 실패", "error", err)
		}
		for _, o := range owners {
			byOwner := sc
			byOwner.Name, byOwner.Owner = "", o
			if st.Can(id, rule.perm, byOwner) {
				return ""
			}
		}
	}
	return fmt.Sprintf("%s %s 에 '%s' 권한이 없습니다", req.res, name, label)
}

// apiRequest 는 API 서버 주소를 나눈 것이다 (k8s.io/apiserver 의 RequestInfo 와 같은 규칙).
type apiRequest struct {
	path                               string
	resource, namespaced               bool
	verb                               string
	ns, group, version, res, name, sub string
}

var namespaceSubresources = map[string]bool{"status": true, "finalize": true}

func parseAPI(method, path string, q url.Values) apiRequest {
	r := apiRequest{path: path}
	parts := strings.Split(strings.Trim(path, "/"), "/")
	var rest []string
	switch {
	case len(parts) >= 2 && parts[0] == "api":
		r.version, rest = parts[1], parts[2:]
	case len(parts) >= 3 && parts[0] == "apis":
		r.group, r.version, rest = parts[1], parts[2], parts[3:]
	default:
		return r
	}
	watch := false
	if len(rest) > 0 && rest[0] == "watch" {
		watch, rest = true, rest[1:]
	}
	if len(rest) == 0 {
		return r // 탐색
	}
	r.resource = true
	if rest[0] == "namespaces" && len(rest) >= 2 {
		if len(rest) == 2 || len(rest) == 3 && namespaceSubresources[rest[2]] {
			r.res, r.name = "namespaces", rest[1]
			if len(rest) == 3 {
				r.sub = rest[2]
			}
			rest = nil
		} else {
			r.ns, rest = rest[1], rest[2:]
		}
	}
	if rest != nil {
		r.res = rest[0]
		if len(rest) > 1 {
			r.name = rest[1]
		}
		if len(rest) > 2 {
			r.sub = rest[2]
		}
	}
	if q.Get("watch") == "true" || q.Get("watch") == "1" {
		watch = true
	}
	switch method {
	case http.MethodGet, http.MethodHead:
		switch {
		case watch:
			r.verb = "watch"
		case r.name == "":
			r.verb = "list"
		default:
			r.verb = "get"
		}
	case http.MethodPost:
		r.verb = "create"
	case http.MethodPut:
		r.verb = "update"
	case http.MethodPatch:
		r.verb = "patch"
	case http.MethodDelete:
		r.verb = "delete"
		if r.name == "" {
			r.verb = "deletecollection"
		}
	default:
		r.verb = strings.ToLower(method)
	}
	return r
}

// discoveryPath 는 kubectl 이 종류를 알려고 부르는 주소다.
func discoveryPath(path string) bool {
	path = strings.TrimSuffix(path, "/")
	if path == "/version" || path == "/api" || path == "/apis" || strings.HasPrefix(path, "/openapi/") {
		return true
	}
	parts := strings.Split(strings.Trim(path, "/"), "/")
	return len(parts) == 2 && parts[0] == "api" || (len(parts) == 2 || len(parts) == 3) && parts[0] == "apis"
}

// proxyRule 은 요청 하나에 필요한 KubeScope 권한이다.
type proxyRule struct {
	deny   string            // 권한과 무관하게 막는다
	perm   access.Permission // 비면 터미널 권한만 본다
	all    bool              // 그 종류 전부가 필요하다
	name   string            // 만들 때 본문의 이름
	record bool              // 감사 기록에 남긴다
}

func classifyAPI(req apiRequest, body []byte) proxyRule {
	read := req.verb == "get" || req.verb == "list" || req.verb == "watch"
	pods := req.group == "" && req.res == "pods"
	switch {
	case !req.resource:
		if discoveryPath(req.path) {
			return proxyRule{}
		}
		return proxyRule{deny: "이 주소는 터미널에서 부를 수 없습니다 (" + req.path + ")", record: true}
	case req.group == "" && req.res == "secrets":
		return proxyRule{deny: "Secret 은 터미널에서 볼 수 없습니다. 키 하나씩 보고 기록하는 Secret 화면을 쓰세요", record: true}
	case req.sub == "proxy":
		return proxyRule{deny: "proxy 하위 리소스는 kubelet·서비스로 바로 가는 길이라 막습니다. 노드 로그는 노드 화면에서 보세요", record: true}
	case req.group == "" && req.res == "serviceaccounts" && req.sub == "token":
		return proxyRule{deny: "서비스 계정 토큰은 터미널에서 만들 수 없습니다", record: true}
	case pods && (req.sub == "exec" || req.sub == "attach" || req.sub == "portforward"):
		return proxyRule{perm: access.PodExec, record: true}
	case pods && req.sub == "ephemeralcontainers" && !read:
		return proxyRule{perm: access.PodExec, record: true}
	case pods && req.sub == "log":
		return proxyRule{perm: access.PodLogs, record: true}
	case pods && req.sub == "eviction":
		return proxyRule{perm: access.ResourceDelete, record: true}
	case read:
		if req.group == "" && req.res == "configmaps" {
			return proxyRule{perm: access.ConfigValues}
		}
		return proxyRule{perm: access.ResourceYAML}
	case req.sub == "scale":
		return proxyRule{perm: access.WorkloadScale, record: true}
	case req.verb == "create" && req.sub == "":
		return proxyRule{perm: access.ResourceCreate, name: bodyName(body), record: true}
	case (req.verb == "patch" || req.verb == "update") && req.sub == "":
		switch {
		case req.verb == "patch" && req.group == "apps" && (req.res == "deployments" || req.res == "statefulsets" || req.res == "daemonsets") && restartOnly(body):
			return proxyRule{perm: access.WorkloadRestart, record: true}
		case req.verb == "patch" && req.group == "" && req.res == "nodes" && cordonOnly(body):
			return proxyRule{perm: access.NodeCordon, record: true}
		case req.group == "" && req.res == "configmaps":
			return proxyRule{perm: access.ConfigEdit, record: true}
		}
		return proxyRule{perm: access.ResourcePatch, record: true}
	case req.verb == "delete" || req.verb == "deletecollection":
		return proxyRule{perm: access.ResourceDelete, all: req.verb == "deletecollection", record: true}
	}
	return proxyRule{perm: access.ResourcePatch, record: true}
}

func bodyName(body []byte) string {
	var v struct {
		Metadata struct {
			Name string `json:"name"`
		} `json:"metadata"`
	}
	if json.Unmarshal(body, &v) != nil {
		return ""
	}
	return v.Metadata.Name
}

// restartOnly 는 kubectl rollout restart 의 패치인지다 (재시작 시각 주석 하나만 바꾼다).
func restartOnly(body []byte) bool {
	var v map[string]any
	if json.Unmarshal(body, &v) != nil {
		return false
	}
	at, ok := dig(v, "spec", "template", "metadata", "annotations", "kubectl.kubernetes.io/restartedAt").(string)
	if !ok || at == "" {
		return false
	}
	want := map[string]any{"spec": map[string]any{"template": map[string]any{"metadata": map[string]any{"annotations": map[string]any{"kubectl.kubernetes.io/restartedAt": at}}}}}
	return reflect.DeepEqual(v, want)
}

// cordonOnly 는 kubectl cordon, uncordon 의 패치인지다 (spec.unschedulable 하나만 바꾼다. uncordon 은 null 을 보낸다).
func cordonOnly(body []byte) bool {
	var v map[string]map[string]any
	if json.Unmarshal(body, &v) != nil || len(v) != 1 || len(v["spec"]) != 1 {
		return false
	}
	u, ok := v["spec"]["unschedulable"]
	if !ok {
		return false
	}
	_, isBool := u.(bool)
	return u == nil || isBool
}

func dig(v any, path ...string) any {
	for _, k := range path {
		m, ok := v.(map[string]any)
		if !ok {
			return nil
		}
		v = m[k]
	}
	return v
}
