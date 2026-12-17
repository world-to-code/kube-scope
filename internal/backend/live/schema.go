package live

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"regexp"
	"strings"
	"sync"
	"time"
	"unicode/utf8"

	"k8s.io/apimachinery/pkg/util/validation"
	"k8s.io/client-go/discovery"
	"k8s.io/client-go/rest"

	"github.com/world-to-code/kube-scope/internal/backend/auth"
	"github.com/world-to-code/kube-scope/internal/backend/kubeid"
	"github.com/world-to-code/kube-scope/internal/backend/store"
)

// FetchOpenAPI 는 username 의 신원으로 API 서버의 OpenAPI v3 문서 하나(그룹·판 하나)를 읽는다.
type FetchOpenAPI func(ctx context.Context, username, path string) ([]byte, error)

// ImpersonateOpenAPI 는 요청마다 그 사용자를 대신해 /openapi/v3 을 읽는다. 로그인한 누구나 읽는 system:discovery 범위다.
func ImpersonateOpenAPI(base *rest.Config) FetchOpenAPI {
	return func(ctx context.Context, username, path string) ([]byte, error) {
		cfg, err := configFor(base, username)
		if err != nil {
			return nil, err
		}
		d, err := discovery.NewDiscoveryClientForConfig(cfg)
		if err != nil {
			return nil, fmt.Errorf("API 서버 클라이언트: %w", err)
		}
		return d.RESTClient().Get().AbsPath(path).Do(ctx).Raw()
	}
}

// WithSchema 는 YAML 추천에 쓸 스키마 읽기를 단다. 없으면 스키마 API 를 두지 않는다.
func (s *Server) WithSchema(fetch FetchOpenAPI) *Server {
	s.schemas = &schemaCache{fetch: fetch, ttl: schemaTTL, docs: map[string]schemaDoc{}}
	return s
}

const (
	// schemaTTL 이 지나면 다시 읽는다. CRD 를 고치거나 새로 깔아도 이만큼 뒤에는 추천에 보인다.
	schemaTTL = 10 * time.Minute
	// schemaDepth 보다 깊은 칸은 내용 없이 객체로만 보인다 (JSONSchemaProps 처럼 자기를 품는 스키마도 끝난다).
	schemaDepth = 14
	// schemaDocMax 보다 큰 문서는 읽지 않는다 (core/v1 이 2MB 안팎).
	schemaDocMax = 16 << 20
	// 설명은 첫 문장만, 이 글자 수까지.
	schemaDescMax = 160
)

var (
	versionRe = regexp.MustCompile(`^v[1-9][0-9]*((alpha|beta)[1-9][0-9]*)?$`)
	kindRe    = regexp.MustCompile(`^[A-Z][A-Za-z0-9]{0,62}$`)
)

// SchemaField 는 웹의 YAML 추천이 쓰는 필드 표다 (manifestComplete.ts 의 Field 와 같은 모양).
// t: o 객체(f 가 없으면 아무 키나 쓰는 map), a 객체 목록, l 값 목록, s 문자열, n 숫자, b 참/거짓.
// u 는 f 에 적힌 것 말고 다른 키도 받는 객체다 (CRD 의 x-kubernetes-preserve-unknown-fields 등). 웹의 검사가 모르는 키에 밑줄을 긋지 않는다.
type SchemaField struct {
	T string                  `json:"t"`
	D string                  `json:"d,omitempty"`
	F map[string]*SchemaField `json:"f,omitempty"`
	V []string                `json:"v,omitempty"`
	R []string                `json:"r,omitempty"` // 꼭 써야 하는 하위 키
	U bool                    `json:"u,omitempty"`
}

type schemaOutput struct {
	APIVersion string       `json:"apiVersion"`
	Kind       string       `json:"kind"`
	Fields     *SchemaField `json:"fields"`
}

func (s *Server) schema(w http.ResponseWriter, r *http.Request) {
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
	group, version, kind, ok := schemaTarget(r.URL.Query().Get("apiVersion"), r.URL.Query().Get("kind"))
	if !ok {
		fail(w, http.StatusBadRequest, "bad_request", "apiVersion 과 kind 가 올바르지 않습니다")
		return
	}
	username, err := kubeid.Username(s.identities, who.ID)
	if err != nil {
		s.internal(w, "신원", err)
		return
	}
	fields, err := s.schemas.field(ctx, username, group, version, kind)
	switch {
	case errors.Is(err, errNoSchema):
		fail(w, http.StatusNotFound, "not_found", "이 종류의 스키마가 없습니다")
		return
	case err != nil:
		s.log.Warn("스키마 읽기", "group", group, "version", version, "err", err)
		fail(w, http.StatusBadGateway, "kubernetes_error", "API 서버에서 스키마를 읽지 못했습니다")
		return
	}
	// 사람마다 다르지 않지만 로그인한 사람에게만 준다.
	w.Header().Set("Cache-Control", "private, max-age=600")
	reply(w, http.StatusOK, schemaOutput{APIVersion: r.URL.Query().Get("apiVersion"), Kind: kind, Fields: fields})
}

// schemaTarget 은 apiVersion("v1", "apps/v1")과 kind 를 나눠 확인한다.
func schemaTarget(apiVersion, kind string) (group, version, k string, ok bool) {
	group, version, found := strings.Cut(apiVersion, "/")
	if !found {
		group, version = "", apiVersion
	} else if group == "" || len(validation.IsDNS1123Subdomain(group)) > 0 {
		return "", "", "", false
	}
	if !versionRe.MatchString(version) || !kindRe.MatchString(kind) {
		return "", "", "", false
	}
	return group, version, kind, true
}

var errNoSchema = errors.New("스키마 없음")

type schemaDoc struct {
	at      time.Time
	schemas map[string]*schemaNode
	kinds   map[string]*SchemaField // 만든 결과
}

type schemaCache struct {
	fetch FetchOpenAPI
	ttl   time.Duration
	now   func() time.Time
	mu    sync.Mutex
	docs  map[string]schemaDoc // 그룹/판
}

func (c *schemaCache) clock() time.Time {
	if c.now != nil {
		return c.now()
	}
	return time.Now()
}

// field 는 그룹·판·종류의 필드 표를 준다. 문서는 그룹·판마다 ttl 동안 한 번 읽는다.
// 스키마는 누구에게나 같으므로 사람마다 따로 두지 않는다. 처음 읽는 것은 묻는 사람의 신원으로 한다.
func (c *schemaCache) field(ctx context.Context, username, group, version, kind string) (*SchemaField, error) {
	key := group + "/" + version
	c.mu.Lock()
	doc, ok := c.docs[key]
	c.mu.Unlock()
	if !ok || c.clock().Sub(doc.at) > c.ttl {
		path := "/openapi/v3/apis/" + key
		if group == "" {
			path = "/openapi/v3/api/" + version
		}
		raw, err := c.fetch(ctx, username, path)
		if err != nil {
			return nil, err
		}
		if len(raw) > schemaDocMax {
			return nil, fmt.Errorf("스키마 문서가 너무 크다 (%d 바이트)", len(raw))
		}
		var parsed struct {
			Components struct {
				Schemas map[string]*schemaNode `json:"schemas"`
			} `json:"components"`
		}
		if err := json.Unmarshal(raw, &parsed); err != nil {
			return nil, fmt.Errorf("스키마 문서: %w", err)
		}
		doc = schemaDoc{at: c.clock(), schemas: parsed.Components.Schemas, kinds: map[string]*SchemaField{}}
		c.mu.Lock()
		c.docs[key] = doc
		c.mu.Unlock()
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	if f, ok := doc.kinds[kind]; ok {
		return f, nil
	}
	for name, n := range doc.schemas {
		for _, g := range n.GVK {
			if g.Group == group && g.Version == version && g.Kind == kind {
				f := buildSchema(doc.schemas, name)
				doc.kinds[kind] = f
				return f, nil
			}
		}
	}
	return nil, errNoSchema
}

// schemaNode 는 OpenAPI v3 스키마에서 추천에 쓰는 것만 읽는다.
type schemaNode struct {
	Ref                  string                 `json:"$ref"`
	AllOf                []*schemaNode          `json:"allOf"`
	Type                 string                 `json:"type"`
	Description          string                 `json:"description"`
	Properties           map[string]*schemaNode `json:"properties"`
	AdditionalProperties json.RawMessage        `json:"additionalProperties"`
	Items                *schemaNode            `json:"items"`
	Enum                 []any                  `json:"enum"`
	Required             []string               `json:"required"`
	IntOrString          bool                   `json:"x-kubernetes-int-or-string"`
	PreserveUnknown      bool                   `json:"x-kubernetes-preserve-unknown-fields"`
	GVK                  []struct {
		Group   string `json:"group"`
		Version string `json:"version"`
		Kind    string `json:"kind"`
	} `json:"x-kubernetes-group-version-kind"`
}

const refPrefix = "#/components/schemas/"

// buildSchema 는 name 스키마를 $ref 를 풀어 필드 표로 만든다. status 는 고치는 칸이 아니라 뺀다.
func buildSchema(all map[string]*schemaNode, name string) *SchemaField {
	b := schemaBuilder{all: all, open: map[string]bool{}}
	f := b.build(&schemaNode{Ref: refPrefix + name}, 0)
	delete(f.F, "status")
	return f
}

type schemaBuilder struct {
	all  map[string]*schemaNode
	open map[string]bool // 지금 펼치는 중인 $ref (자기를 품는 스키마)
}

// resolve 는 $ref 와 하나뿐인 allOf 를 따라간다. 설명은 바깥 것을 먼저 쓴다.
func (b *schemaBuilder) resolve(n *schemaNode) (*schemaNode, string, string) {
	desc := n.Description
	ref := ""
	for i := 0; i < 8 && n != nil; i++ {
		switch {
		case n.Ref != "":
			ref = strings.TrimPrefix(n.Ref, refPrefix)
			next := b.all[ref]
			if next == nil {
				return &schemaNode{}, desc, ref
			}
			n = next
		case len(n.AllOf) == 1 && n.Type == "" && len(n.Properties) == 0:
			n = n.AllOf[0]
		default:
			if desc == "" {
				desc = n.Description
			}
			return n, desc, ref
		}
		if desc == "" {
			desc = n.Description
		}
	}
	return &schemaNode{}, desc, ref
}

func (b *schemaBuilder) build(in *schemaNode, depth int) *SchemaField {
	n, desc, ref := b.resolve(in)
	out := &SchemaField{D: firstSentence(desc)}
	if ref != "" {
		if b.open[ref] {
			out.T = "o"
			return out
		}
		b.open[ref] = true
		defer delete(b.open, ref)
	}
	switch {
	case n.IntOrString:
		out.T = "s"
	case n.Type == "array":
		item := &schemaNode{}
		if n.Items != nil {
			item = n.Items
		}
		inner, _, _ := b.resolve(item)
		if (inner.Type == "object" || inner.Type == "") && len(inner.Properties) > 0 && depth < schemaDepth {
			sub := b.build(item, depth+1)
			out.T, out.F, out.R, out.U = "a", sub.F, sub.R, sub.U
		} else {
			out.T, out.V = "l", enumOf(inner.Enum)
		}
	case n.Type == "integer" || n.Type == "number":
		out.T = "n"
	case n.Type == "boolean":
		out.T, out.V = "b", []string{"true", "false"}
	case n.Type == "string":
		out.T, out.V = "s", enumOf(n.Enum)
	default:
		// 객체. 속성이 없으면(additionalProperties, x-kubernetes-preserve-unknown-fields) 아무 키나 쓰는 map 이다.
		out.T = "o"
		out.U = n.PreserveUnknown || openProps(n.AdditionalProperties)
		if len(n.Properties) > 0 && depth < schemaDepth {
			out.F = make(map[string]*SchemaField, len(n.Properties))
			for k, p := range n.Properties {
				out.F[k] = b.build(p, depth+1)
			}
			for _, r := range n.Required {
				if _, ok := out.F[r]; ok {
					out.R = append(out.R, r)
				}
			}
		}
	}
	return out
}

// openProps 는 additionalProperties 가 다른 키를 받는지 본다 (없거나 false 면 받지 않음).
func openProps(raw json.RawMessage) bool {
	s := strings.TrimSpace(string(raw))
	return s != "" && s != "false" && s != "null"
}

func enumOf(values []any) []string {
	var out []string
	for _, v := range values {
		if s, ok := v.(string); ok && s != "" {
			out = append(out, s)
		}
	}
	return out
}

// firstSentence 는 설명의 첫 문장을 schemaDescMax 글자까지 준다.
func firstSentence(s string) string {
	s = strings.Join(strings.Fields(s), " ")
	if i := strings.Index(s, ". "); i >= 0 {
		s = s[:i+1]
	}
	if utf8.RuneCountInString(s) > schemaDescMax {
		r := []rune(s)
		s = string(r[:schemaDescMax-1]) + "…"
	}
	return s
}
