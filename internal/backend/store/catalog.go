package store

import (
	"context"
	"encoding/json"
	"fmt"
	"time"

	"github.com/jackc/pgx/v5"

	"github.com/world-to-code/kube-scope/internal/agent/flusher"
	"github.com/world-to-code/kube-scope/internal/backend/access"
)

// CatalogKind 는 API 서버가 제공하는 종류 하나다.
type CatalogKind struct {
	Group      string     `json:"group"`
	Version    string     `json:"version"`
	Resource   string     `json:"resource"`
	Kind       string     `json:"kind"`
	Namespaced bool       `json:"namespaced"`
	Access     string     `json:"access"`
	Columns    []string   `json:"columns"`
	Count      *int       `json:"count"`
	Truncated  bool       `json:"truncated"`
	ListedAt   *time.Time `json:"listedAt"`
}

// CatalogObject 는 리소스 하나의 이름과 표의 값이다.
type CatalogObject struct {
	Group     string            `json:"group"`
	Resource  string            `json:"resource"`
	Namespace string            `json:"namespace"`
	Name      string            `json:"name"`
	UID       string            `json:"uid"`
	CreatedAt *time.Time        `json:"createdAt"`
	Cells     map[string]string `json:"cells"`
	// Installer 는 CRD 를 설치한 것이다: argo:<앱> 또는 helm:<네임스페이스>/<릴리스>. 모르거나 CRD 가 아니면 비어 있다.
	Installer string `json:"installer,omitempty"`
}

// CatalogKey 는 목록의 정렬 순서이자 커서다.
type CatalogKey struct{ Group, Resource, Namespace, Name string }

// CatalogFilter 는 목록 조건이다. Resource 가 비어 있으면 모든 종류에서 찾는다.
type CatalogFilter struct {
	Group, Resource string
	Namespace       *string
	Query           string
	Name            string // 권한의 이름 칸과 같은 뜻 (web-*)
	Owner           string // 권한의 워크로드 칸과 같은 뜻
	After           *CatalogKey
	Limit           int
}

// WriteCatalog 는 전체 목록 읽기의 한 단계를 저장한다. 에이전트가 교체될 때 두 읽기가 섞일 수 있으므로
// 더 오래된 읽기는 새것을 덮거나 지우지 못한다.
func (s *Store) WriteCatalog(ctx context.Context, c flusher.Catalog) error {
	return pgx.BeginFunc(ctx, s.pool, func(tx pgx.Tx) error {
		cluster, at := clusterOf(c.ClusterID), c.ScanAt
		if len(c.Kinds) > 0 {
			if err := writeCatalogKinds(ctx, tx, cluster, c); err != nil {
				return err
			}
		}
		if c.Page == nil {
			return nil
		}
		p := c.Page
		// 읽는 사이에 새 읽기가 시작됐거나 읽지 않기로 한 종류면 버린다.
		var current bool
		err := tx.QueryRow(ctx, `select exists (select 1 from catalog_kind
			where cluster_id = $1 and api_group = $2 and resource = $3 and scan_at = $4 and access = 'allowed')`, cluster, p.Group, p.Resource, at).Scan(&current)
		if err != nil {
			return fmt.Errorf("종류 확인: %w", err)
		}
		if !current {
			return nil
		}
		b := &pgx.Batch{}
		for _, it := range p.Items {
			cells := it.Cells
			if cells == nil {
				cells = map[string]string{}
			}
			b.Queue(`insert into catalog_object (cluster_id, api_group, resource, namespace, name, uid, created_at, cells, scan_at, changed_at, changed_by, installer)
				values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)
				on conflict (cluster_id, api_group, resource, namespace, name) do update
				set uid = excluded.uid, created_at = excluded.created_at, cells = excluded.cells, scan_at = excluded.scan_at,
				    changed_at = excluded.changed_at, changed_by = excluded.changed_by, installer = excluded.installer`,
				cluster, p.Group, p.Resource, it.Namespace, it.Name, it.UID, nullTime(it.CreatedAt), cells, at, nullTime(it.ChangedAt), it.ChangedBy, it.Installer)
		}
		if p.Done {
			columns, err := json.Marshal(append([]string{}, p.Columns...))
			if err != nil {
				return err
			}
			b.Queue(`delete from catalog_object where cluster_id = $1 and api_group = $2 and resource = $3 and scan_at < $4`, cluster, p.Group, p.Resource, at)
			b.Queue(`update catalog_kind set columns = $5, truncated = $6, listed_at = $4,
				object_count = (select count(*) from catalog_object where cluster_id = $1 and api_group = $2 and resource = $3)
				where cluster_id = $1 and api_group = $2 and resource = $3`, cluster, p.Group, p.Resource, at, columns, p.Truncated)
		}
		if err := tx.SendBatch(ctx, b).Close(); err != nil {
			return fmt.Errorf("목록 저장: %w", err)
		}
		return nil
	})
}

func writeCatalogKinds(ctx context.Context, tx pgx.Tx, cluster string, c flusher.Catalog) error {
	b := &pgx.Batch{}
	for _, k := range c.Kinds {
		b.Queue(`insert into catalog_kind (cluster_id, api_group, resource, version, kind, namespaced, access, scan_at)
			values ($1,$2,$3,$4,$5,$6,$7,$8)
			on conflict (cluster_id, api_group, resource) do update
			set version = excluded.version, kind = excluded.kind, namespaced = excluded.namespaced, access = excluded.access, scan_at = excluded.scan_at
			where catalog_kind.scan_at <= excluded.scan_at`,
			cluster, k.Group, k.Resource, k.Version, k.Kind, k.Namespaced, k.Access, c.ScanAt)
	}
	if c.Complete {
		b.Queue(`delete from catalog_kind where cluster_id = $1 and scan_at < $2`, cluster, c.ScanAt)
	}
	// 더는 읽지 않는 종류의 이름과 개수를 남겨 두지 않는다.
	b.Queue(`update catalog_kind set object_count = null, listed_at = null, columns = '[]', truncated = false
		where cluster_id = $1 and access <> 'allowed' and listed_at is not null`, cluster)
	b.Queue(`delete from catalog_object o where o.cluster_id = $1 and not exists (select 1 from catalog_kind k
		where k.cluster_id = o.cluster_id and k.api_group = o.api_group and k.resource = o.resource and k.access = 'allowed')`, cluster)
	if err := tx.SendBatch(ctx, b).Close(); err != nil {
		return fmt.Errorf("종류 저장: %w", err)
	}
	return nil
}

// CatalogKinds 는 모든 종류를 돌려준다.
func (s *Store) CatalogKinds(ctx context.Context, cluster string) ([]CatalogKind, error) {
	rows, err := s.pool.Query(ctx, `select api_group, version, resource, kind, namespaced, access, columns, object_count, truncated, listed_at
		from catalog_kind where cluster_id = $1 order by api_group, resource`, cluster)
	if err != nil {
		return nil, fmt.Errorf("종류 조회: %w", err)
	}
	out, err := pgx.CollectRows(rows, func(r pgx.CollectableRow) (k CatalogKind, err error) {
		err = r.Scan(&k.Group, &k.Version, &k.Resource, &k.Kind, &k.Namespaced, &k.Access, &k.Columns, &k.Count, &k.Truncated, &k.ListedAt)
		return k, err
	})
	if err != nil {
		return nil, fmt.Errorf("종류 조회: %w", err)
	}
	return s.scopeCatalogKinds(ctx, cluster, out)
}

// scopeCatalogKinds 는 개수를 사용자가 볼 수 있는 것만 센 값으로 바꾼다. 전체 개수도 정보이기 때문이다.
// 종류 이름은 API 서버가 로그인한 누구에게나 알려 주므로 남긴다.
func (s *Store) scopeCatalogKinds(ctx context.Context, cluster string, kinds []CatalogKind) ([]CatalogKind, error) {
	sc := ScopeFrom(ctx)
	if sc == nil {
		return kinds, nil
	}
	args := []any{cluster}
	cond := scopeCatalog(ctx, &args)
	rows, err := s.pool.Query(ctx, `select api_group || '/' || resource, count(*)::int from catalog_object where cluster_id = $1`+cond+` group by 1`, args...)
	if err != nil {
		return nil, fmt.Errorf("종류별 개수 조회: %w", err)
	}
	counts := map[string]int{}
	var name string
	var n int
	if _, err := pgx.ForEachRow(rows, []any{&name, &n}, func() error { counts[name] = n; return nil }); err != nil {
		return nil, fmt.Errorf("종류별 개수 조회: %w", err)
	}
	for i := range kinds {
		k := &kinds[i]
		key := k.Group + "/" + k.Resource
		if k.Access == "allowed" && !sc.every(func(f filter) bool { return f.partial(key) }) {
			k.Access, k.Count, k.Truncated, k.ListedAt = "forbidden", nil, false, nil
		} else if k.Count != nil {
			c := counts[key]
			k.Count = &c
		}
	}
	return kinds, nil
}

// CatalogChange 는 [from, to] 에 생겼거나 마지막으로 쓰인 카탈로그 리소스 하나다.
type CatalogChange struct {
	Group, Resource, Kind, Namespace, Name, UID string
	CreatedAt, ChangedAt                        *time.Time
	ChangedBy                                   string
}

// CatalogChanges 는 [from, to] 에 생겼거나 쓰인 카탈로그 리소스를 준다 (권한 범위 안). 자세히 수집하는 종류는 관측 기록에 있으므로 여기 없다.
// 마지막으로 쓴 것만 남으므로, 그 뒤에 또 쓰였으면 앞의 변경은 보이지 않는다.
func (s *Store) CatalogChanges(ctx context.Context, cluster string, from, to time.Time, limit int) ([]CatalogChange, error) {
	args := []any{cluster, from, to}
	// 범위 조건은 catalog_object 의 열을 이름만으로 쓰므로 다른 표를 join 하지 않는다 (종류 이름은 하위 질의로)
	sql := `select api_group, resource,
  coalesce((select k.kind from catalog_kind k where k.cluster_id = catalog_object.cluster_id and k.api_group = catalog_object.api_group and k.resource = catalog_object.resource), ''),
  namespace, name, uid, created_at, changed_at, changed_by
from catalog_object where cluster_id = $1 and (created_at between $2 and $3 or changed_at between $2 and $3)`
	sql += scopeCatalog(ctx, &args)
	args = append(args, limit)
	sql += fmt.Sprintf(" order by greatest(created_at, changed_at) desc limit $%d", len(args))
	rows, err := s.pool.Query(ctx, sql, args...)
	if err != nil {
		return nil, fmt.Errorf("카탈로그 변경 조회: %w", err)
	}
	return pgx.CollectRows(rows, func(r pgx.CollectableRow) (c CatalogChange, err error) {
		err = r.Scan(&c.Group, &c.Resource, &c.Kind, &c.Namespace, &c.Name, &c.UID, &c.CreatedAt, &c.ChangedAt, &c.ChangedBy)
		return c, err
	})
}

// CatalogObjects 는 커서 다음의 리소스를 정렬 순서대로 돌려준다. 앞쪽을 건너뛰며 세지 않으므로 뒤쪽도 느려지지 않는다.
func (s *Store) CatalogObjects(ctx context.Context, cluster string, f CatalogFilter) ([]CatalogObject, error) {
	sql := `select api_group, resource, namespace, name, uid, created_at, cells, installer from catalog_object where cluster_id = $1`
	args := []any{cluster}
	add := func(cond string, vals ...any) {
		marks := make([]any, len(vals))
		for i, v := range vals {
			args = append(args, v)
			marks[i] = len(args)
		}
		sql += " and " + fmt.Sprintf(cond, marks...)
	}
	if f.Resource != "" {
		add("api_group = $%d and resource = $%d", f.Group, f.Resource)
	}
	if f.Namespace != nil {
		add("namespace = $%d", *f.Namespace)
	}
	if f.Query != "" {
		add("name ilike $%d", "%"+escapeLike(f.Query)+"%")
	}
	if f.Name != "" {
		add("name like $%d", likeName(f.Name))
	}
	if f.Owner != "" {
		t := newTable()
		if t.owner(f.Owner) == 0 {
			return nil, nil
		}
		sql += " and (cluster_id, uid, 1) in (" + descendants(t.ownerGroups, t.ownerKinds, t.ownerNames, &args) + ")"
	}
	if a := f.After; a != nil {
		add("(api_group, resource, namespace, name) > ($%d, $%d, $%d, $%d)", a.Group, a.Resource, a.Namespace, a.Name)
	}
	sc := ScopeFrom(ctx)
	sql += scopeCatalog(ctx, &args)
	args = append(args, f.Limit)
	sql += fmt.Sprintf(" order by api_group, resource, namespace, name limit $%d", len(args))
	rows, err := s.pool.Query(ctx, sql, args...)
	if err != nil {
		return nil, fmt.Errorf("목록 조회: %w", err)
	}
	return pgx.CollectRows(rows, func(r pgx.CollectableRow) (o CatalogObject, err error) {
		err = r.Scan(&o.Group, &o.Resource, &o.Namespace, &o.Name, &o.UID, &o.CreatedAt, &o.Cells, &o.Installer)
		if sc != nil && o.Group == "" && o.Resource == "configmaps" &&
			!sc.every(func(f filter) bool { return f.configKey(o.Namespace, o.Name, access.Any) }) {
			delete(o.Cells, "Data") // 키의 수. 모든 키를 볼 수 있을 때만 남긴다.
		}
		return o, err
	})
}
