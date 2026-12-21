// Package catalog 은 API 서버가 제공하는 모든 종류와 그 리소스의 목록을 모은다.
//
// 본문(spec, status)은 읽지 않는다. kubectl get 과 같은 표 형식(Table)을 커서(limit/continue)로 나눠 받아
// 이름, 네임스페이스, 만든 시각과 정해 둔 열만 남긴다. CRD 처럼 원문이 큰 종류도 적은 메모리로 읽을 수 있다.
package catalog

import (
	"context"
	"encoding/json"
	"fmt"
	"log/slog"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"time"

	authv1 "k8s.io/api/authorization/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/runtime/schema"
	"k8s.io/client-go/discovery"
	authclient "k8s.io/client-go/kubernetes/typed/authorization/v1"
	"k8s.io/client-go/rest"

	"github.com/world-to-code/kube-scope/internal/agent/flusher"
)

const (
	// Interval 은 전체를 다시 읽는 간격이다.
	Interval = 10 * time.Minute
	pageSize = 250
	// maxObjects 는 한 종류에서 읽는 최대 개수다. 넘으면 잘렸다고 표시한다.
	maxObjects  = 20000
	tableAccept = "application/json;as=Table;v=v1;g=meta.k8s.io"
)

// 종류를 읽을 수 있는지.
const (
	AccessAllowed  = "allowed"
	AccessDenied   = "denied"   // 에이전트에 list 권한이 없다
	AccessExcluded = "excluded" // 권한이 있어도 읽지 않는다
)

// alwaysExcluded 는 설정과 관계없이 읽지 않는 종류다.
//   - Secret: 목록을 읽을 권한이 있으면 값도 읽을 수 있다. 에이전트는 Secret 권한을 갖지 않고, 화면이 로그인한 사용자의 신원으로 그때 읽는다.
//   - RBAC: 최고 관리자만 보도록 따로 수집한다 (normalizer/rbac.go).
//   - Event, 사용량, lease: 따로 수집하거나 계속 바뀌어 목록으로 볼 의미가 없다.
var alwaysExcluded = map[schema.GroupResource]bool{
	{Resource: "secrets"}: true, {Resource: "events"}: true, {Resource: "componentstatuses"}: true,
	{Group: "events.k8s.io", Resource: "events"}: true, {Group: "coordination.k8s.io", Resource: "leases"}: true,
}
var alwaysExcludedGroups = map[string]bool{"rbac.authorization.k8s.io": true, "metrics.k8s.io": true}

// Excluder 는 설정으로 더 빼는 종류다 (KUBESCOPE_CATALOG_EXCLUDE). "그룹" 이면 그룹 전체, "그룹/리소스" 면 그 종류 하나다.
// 기본 그룹은 "/configmaps" 처럼 앞을 비운다.
type Excluder struct {
	groups    map[string]bool
	resources map[schema.GroupResource]bool
}

// NewExcluder 는 설정 값을 읽는다. 잘못된 값은 돌려준다 (조용히 무시하면 빼려던 것이 수집된다).
func NewExcluder(items []string) (Excluder, []string) {
	e := Excluder{groups: map[string]bool{}, resources: map[schema.GroupResource]bool{}}
	var bad []string
	for _, v := range items {
		v = strings.ToLower(strings.TrimSpace(v))
		g, r, isResource := strings.Cut(v, "/")
		switch {
		case v == "":
		case !isResource && g != "":
			e.groups[g] = true
		case isResource && r != "" && !strings.Contains(r, "/"):
			e.resources[schema.GroupResource{Group: g, Resource: r}] = true
		default:
			bad = append(bad, v)
		}
	}
	return e, bad
}

// Excluded 는 이 종류를 읽지 않는지다.
func (e Excluder) Excluded(group, resource string) bool {
	gr := schema.GroupResource{Group: group, Resource: resource}
	return alwaysExcluded[gr] || alwaysExcludedGroups[group] || e.groups[group] || e.resources[gr]
}

// keptColumns 는 남기는 표의 열이다 (소문자). CRD 는 열을 마음대로 정할 수 있어 Secret 이름, 주소, 오류 메시지가
// 나오기도 하므로, 상태와 개수처럼 정해 둔 것만 남긴다.
var keptColumns = func() map[string]bool {
	out := map[string]bool{}
	for _, c := range strings.Split("ready,status,state,phase,health,healthy,health status,sync status,robustness,available,accepted,"+
		"programmed,reconciled,valid,approved,denied,active,disabled,paused,suspend,suspended,schedulable,scheduled,allowscheduling,"+
		"readytouse,conflicting,applied,established,reason,instances,replicas,desired,desired replicas,current,nodes,pods,ready pods,"+
		"expected,webhooks,size,capacity,version,kafka version,type,node,class,schedule,cron,admission,background,failure policy,"+
		"pass,fail,warn,skip,partitions,replication factor,weight,progress,primary", ",") {
		out[c] = true
	}
	return out
}()

// safeCell 은 짧은 상태 값으로 보이는 것만 받는다. 문장이나 주소처럼 보이면 버린다.
var safeCell = regexp.MustCompile(`^[\p{L}\p{N}][\p{L}\p{N} .,:/%+*()<>_-]{0,63}$`)

// table 은 Table 응답에서 쓰는 부분만 읽는다. 나머지(어노테이션 등)는 해석하지 않고 버린다.
type table struct {
	Kind     string `json:"kind"`
	Metadata struct {
		Continue string `json:"continue"`
	} `json:"metadata"`
	ColumnDefinitions []struct {
		Name string `json:"name"`
	} `json:"columnDefinitions"`
	Rows []struct {
		Cells  []any `json:"cells"`
		Object struct {
			Metadata struct {
				Name              string    `json:"name"`
				Namespace         string    `json:"namespace"`
				UID               string    `json:"uid"`
				CreationTimestamp time.Time `json:"creationTimestamp"`
				Annotations       struct {
					ArgoID           string `json:"argocd.argoproj.io/tracking-id"`
					ReleaseName      string `json:"meta.helm.sh/release-name"`
					ReleaseNamespace string `json:"meta.helm.sh/release-namespace"`
				} `json:"annotations"`
				ManagedFields []struct {
					Manager     string    `json:"manager"`
					Operation   string    `json:"operation"`
					Subresource string    `json:"subresource"`
					Time        time.Time `json:"time"`
				} `json:"managedFields"`
			} `json:"metadata"`
		} `json:"object"`
	} `json:"rows"`
}

func parseTable(raw []byte) (table, []string, []flusher.CatalogItem, error) {
	var t table
	if err := json.Unmarshal(raw, &t); err != nil {
		return t, nil, nil, fmt.Errorf("표 해석: %w", err)
	}
	if t.Kind != "Table" {
		return t, nil, nil, fmt.Errorf("표가 아닌 응답: %q", t.Kind)
	}
	columns := []string{}
	for _, c := range t.ColumnDefinitions {
		if keptColumns[strings.ToLower(strings.TrimSpace(c.Name))] {
			columns = append(columns, c.Name)
		}
	}
	items := make([]flusher.CatalogItem, 0, len(t.Rows))
	for _, r := range t.Rows {
		m := r.Object.Metadata
		if m.Name == "" {
			continue
		}
		it := flusher.CatalogItem{UID: m.UID, Namespace: m.Namespace, Name: m.Name, CreatedAt: m.CreationTimestamp}
		it.Installer = installer(m.Annotations.ArgoID, m.Annotations.ReleaseNamespace, m.Annotations.ReleaseName)
		// 마지막으로 쓴 도구와 시각 (status 하위 리소스는 컨트롤러가 상태만 고친 것이라 뺀다)
		for _, f := range m.ManagedFields {
			if f.Subresource != "" || f.Time.IsZero() || !f.Time.After(it.ChangedAt) {
				continue
			}
			if v := strings.TrimSpace(f.Manager); safeCell.MatchString(v) {
				it.ChangedAt, it.ChangedBy = f.Time, v
			}
		}
		for i, c := range t.ColumnDefinitions {
			if i >= len(r.Cells) || !keptColumns[strings.ToLower(strings.TrimSpace(c.Name))] {
				continue
			}
			if v := cellText(r.Cells[i]); safeCell.MatchString(v) {
				if it.Cells == nil {
					it.Cells = map[string]string{}
				}
				it.Cells[c.Name] = v
			}
		}
		items = append(items, it)
	}
	return t, columns, items, nil
}

// installer 는 무엇이 설치했는지다. Argo CD 의 추적 표시("앱:그룹/종류:네임스페이스/이름")가 먼저고, 없으면 Helm 의 릴리스다.
func installer(argoID, releaseNamespace, release string) string {
	out := ""
	if app, _, ok := strings.Cut(argoID, ":"); ok && app != "" {
		out = "argo:" + app
	} else if release != "" {
		out = "helm:" + releaseNamespace + "/" + release
	}
	if !installerName.MatchString(out) {
		return ""
	}
	return out
}

var installerName = regexp.MustCompile(`^(argo:|helm:[a-z0-9-]{1,63}/)[A-Za-z0-9][A-Za-z0-9._-]{0,252}$`)

func cellText(v any) string {
	switch x := v.(type) {
	case string:
		return x
	case bool:
		return strconv.FormatBool(x)
	case float64:
		return strconv.FormatFloat(x, 'f', -1, 64)
	}
	return ""
}

// kindsOf 는 discovery 결과에서 목록을 볼 수 있는 종류를 뽑는다. 하위 리소스(pods/log 등)는 뺀다.
func kindsOf(lists []*metav1.APIResourceList, ex Excluder) []flusher.CatalogKind {
	out := []flusher.CatalogKind{}
	for _, l := range lists {
		gv, err := schema.ParseGroupVersion(l.GroupVersion)
		if err != nil {
			continue
		}
		for _, r := range l.APIResources {
			listable := false
			for _, v := range r.Verbs {
				listable = listable || v == "list"
			}
			if !listable || strings.Contains(r.Name, "/") {
				continue
			}
			k := flusher.CatalogKind{Group: gv.Group, Version: gv.Version, Resource: r.Name, Kind: r.Kind, Namespaced: r.Namespaced}
			if ex.Excluded(gv.Group, r.Name) {
				k.Access = AccessExcluded
			}
			out = append(out, k)
		}
	}
	sort.Slice(out, func(i, j int) bool {
		return out[i].Group < out[j].Group || out[i].Group == out[j].Group && out[i].Resource < out[j].Resource
	})
	return out
}

// Collector 는 주기적으로 전체 목록을 읽어 보낸다.
type Collector struct {
	ClusterID         string
	ExcludeNamespaces []string
	Exclude           Excluder
	Send              func(context.Context, flusher.Batch) error
	Log               *slog.Logger

	discover func() ([]*metav1.APIResourceList, error)
	allowed  func(context.Context, flusher.CatalogKind) (bool, error)
	fetch    func(ctx context.Context, k flusher.CatalogKind, cursor string) ([]byte, error)
}

// New 는 API 서버에 붙는 Collector 를 만든다. 일반 조회를 밀어내지 않게 요청 속도를 따로 제한한다.
func New(cfg *rest.Config) (*Collector, error) {
	c := rest.CopyConfig(cfg)
	c.QPS, c.Burst = 8, 16
	disc, err := discovery.NewDiscoveryClientForConfig(c)
	if err != nil {
		return nil, err
	}
	auth, err := authclient.NewForConfig(c)
	if err != nil {
		return nil, err
	}
	return &Collector{
		discover: disc.ServerPreferredResources,
		allowed: func(ctx context.Context, k flusher.CatalogKind) (bool, error) {
			r, err := auth.SelfSubjectAccessReviews().Create(ctx, &authv1.SelfSubjectAccessReview{Spec: authv1.SelfSubjectAccessReviewSpec{
				ResourceAttributes: &authv1.ResourceAttributes{Verb: "list", Group: k.Group, Version: k.Version, Resource: k.Resource},
			}}, metav1.CreateOptions{})
			if err != nil {
				return false, err
			}
			return r.Status.Allowed, nil
		},
		fetch: func(ctx context.Context, k flusher.CatalogKind, cursor string) ([]byte, error) {
			path := "/apis/" + k.Group + "/" + k.Version + "/" + k.Resource
			if k.Group == "" {
				path = "/api/" + k.Version + "/" + k.Resource
			}
			req := disc.RESTClient().Get().AbsPath(path).SetHeader("Accept", tableAccept).
				Param("limit", strconv.Itoa(pageSize)).Param("includeObject", "Metadata")
			if cursor != "" {
				req = req.Param("continue", cursor)
			}
			return req.Do(ctx).Raw()
		},
	}, nil
}

// Run 은 바로 한 번, 그 뒤로 Interval 마다 읽는다.
func (c *Collector) Run(ctx context.Context) {
	tick := time.NewTicker(Interval)
	defer tick.Stop()
	for {
		start := time.Now()
		kinds, objects, failed, err := c.Scan(ctx, start.UTC())
		switch {
		case ctx.Err() != nil:
			return
		case err != nil:
			c.Log.Warn("catalog: scan failed", "err", err)
		default:
			c.Log.Info("catalog: scan done", "kinds", kinds, "objects", objects, "failed_kinds", failed, "took", time.Since(start).Round(time.Millisecond).String())
		}
		select {
		case <-ctx.Done():
			return
		case <-tick.C:
		}
	}
}

// Scan 은 전체를 한 번 읽어 보낸다. 한 종류가 실패해도 나머지는 계속 읽는다.
func (c *Collector) Scan(ctx context.Context, at time.Time) (kinds, objects, failed int, err error) {
	lists, derr := c.discover()
	list := kindsOf(lists, c.Exclude)
	if len(list) == 0 {
		if derr == nil {
			derr = fmt.Errorf("종류가 없다")
		}
		return 0, 0, 0, derr
	}
	// 집계 API 하나가 죽어도 나머지는 온다. 다만 그때는 빠진 종류를 없어진 것으로 보면 안 된다.
	complete := derr == nil
	for i := range list {
		if list[i].Access != "" {
			continue
		}
		ok, aerr := c.allowed(ctx, list[i])
		if aerr != nil {
			return 0, 0, 0, fmt.Errorf("권한 확인: %w", aerr)
		}
		if list[i].Access = AccessDenied; ok {
			list[i].Access = AccessAllowed
		}
	}
	if err := c.Send(ctx, flusher.Batch{Catalog: &flusher.Catalog{ClusterID: c.ClusterID, ScanAt: at, Kinds: list, Complete: complete}}); err != nil {
		return 0, 0, 0, err
	}
	for _, k := range list {
		if k.Access != AccessAllowed {
			continue
		}
		n, serr := c.scanKind(ctx, k, at)
		if ctx.Err() != nil {
			return len(list), objects, failed, ctx.Err()
		}
		if serr != nil {
			failed++
			c.Log.Warn("catalog: list failed", "group", k.Group, "resource", k.Resource, "err", serr)
			continue
		}
		objects += n
	}
	return len(list), objects, failed, nil
}

func (c *Collector) scanKind(ctx context.Context, k flusher.CatalogKind, at time.Time) (int, error) {
	skip := map[string]bool{}
	for _, ns := range c.ExcludeNamespaces {
		skip[ns] = true
	}
	isCRD := k.Group == "apiextensions.k8s.io" && k.Resource == "customresourcedefinitions"
	read, kept, cursor := 0, 0, ""
	for {
		pctx, cancel := context.WithTimeout(ctx, 30*time.Second)
		raw, err := c.fetch(pctx, k, cursor)
		cancel()
		if err != nil {
			return kept, err // 커서가 만료됐어도 여기서 그만둔다. 다음 주기에 처음부터 읽는다.
		}
		t, columns, items, err := parseTable(raw)
		if err != nil {
			return kept, err
		}
		read += len(t.Rows)
		page := &flusher.CatalogPage{Group: k.Group, Resource: k.Resource, Columns: columns, Items: make([]flusher.CatalogItem, 0, len(items))}
		for _, it := range items {
			// Namespace 자체도 제외한 이름이면 싣지 않는다.
			if skip[it.Namespace] || (k.Group == "" && k.Resource == "namespaces" && skip[it.Name]) {
				continue
			}
			if !isCRD {
				it.Installer = "" // 종류를 누가 들여왔는지만 쓴다
			}
			page.Items = append(page.Items, it)
		}
		kept += len(page.Items)
		cursor = t.Metadata.Continue
		page.Truncated = cursor != "" && read >= maxObjects
		page.Done = cursor == "" || page.Truncated
		if err := c.Send(ctx, flusher.Batch{Catalog: &flusher.Catalog{ClusterID: c.ClusterID, ScanAt: at, Page: page}}); err != nil {
			return kept, err
		}
		if page.Done {
			return kept, nil
		}
	}
}
