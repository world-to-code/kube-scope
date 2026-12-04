package store

import (
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"time"

	"github.com/jackc/pgx/v5"

	"github.com/world-to-code/kube-scope/internal/backend/access"
)

// 역할과 할당. 판정은 access 패키지(role.go)가 하고, 여기서는 저장과 감사 기록만 한다.

func loadRoles(ctx context.Context, q querier) ([]access.RoleDef, []access.Assignment, error) {
	roles, err := collect[access.RoleDef](ctx, q, `select id::text, unit_id::text, name, description, statements from access_role`,
		func(r pgx.CollectableRow, v *access.RoleDef) error {
			var raw []byte
			if err := r.Scan(&v.ID, &v.Unit, &v.Name, &v.Description, &raw); err != nil {
				return err
			}
			return json.Unmarshal(raw, &v.Statements)
		})
	if err != nil {
		return nil, nil, err
	}
	assignments, err := collect[access.Assignment](ctx, q, `
select id::text, role_id::text, coalesce(user_id::text, ''), coalesce(group_id::text, ''), namespaces, expires_at from access_role_assignment`,
		func(r pgx.CollectableRow, v *access.Assignment) error {
			var exp *time.Time
			if err := r.Scan(&v.ID, &v.Role, &v.User, &v.Group, &v.Namespaces, &exp); err != nil {
				return err
			}
			if exp != nil {
				v.Expires = *exp
			}
			return nil
		})
	if err != nil {
		return nil, nil, err
	}
	return roles, assignments, nil
}

// roleDetail 은 감사 기록에 남기는 역할이다.
func roleDetail(r access.RoleDef) map[string]any {
	return map[string]any{"unit": r.Unit, "roleName": clean(r.Name), "description": clean(r.Description), "statements": r.Statements}
}

func roleJSON(r access.RoleDef) ([]byte, error) {
	raw, err := json.Marshal(r.Statements)
	if err != nil || len(raw) > auditDetailMax/2 { // 기록에 다 남길 수 있는 크기까지
		return nil, errors.Join(access.ErrInvalid, err)
	}
	return raw, nil
}

// CreateRole 은 역할을 만든다. 만들어도 아무도 받지 않는다.
func (s *Store) CreateRole(ctx context.Context, who Actor, r access.RoleDef) (string, error) {
	c := change{action: "role.create", detail: roleDetail(r)}
	return s.changeAccess(ctx, who, c, func(tx pgx.Tx, st *access.State) (string, error) {
		name, err := displayName(r.Name)
		if err != nil {
			return "", err
		}
		r.Name = name
		if err := st.CreateRole(who.ID, r); err != nil {
			return "", err
		}
		raw, err := roleJSON(r)
		if err != nil {
			return "", err
		}
		var id string
		if err := tx.QueryRow(ctx, `insert into access_role (unit_id, name, description, statements) values ($1,$2,$3,$4::jsonb) returning id::text`,
			r.Unit, r.Name, clean(r.Description), string(raw)).Scan(&id); err != nil {
			return "", fmt.Errorf("역할 저장: %w", err)
		}
		return id, nil
	})
}

// UpdateRole 은 역할을 고치고, 할당마다 늘어난 항목을 주고 줄어든 항목을 거둔다. 모두 되거나 아무것도 바뀌지 않는다.
func (s *Store) UpdateRole(ctx context.Context, who Actor, r access.RoleDef) error {
	detail := roleDetail(r)
	_, err := s.changeAccess(ctx, who, change{action: "role.update", target: r.ID, detail: detail}, func(tx pgx.Tx, st *access.State) (string, error) {
		name, err := displayName(r.Name)
		if err != nil {
			return "", err
		}
		r.Name = name
		if old, err := st.Role(who.ID, r.ID, access.RoleDefView); err == nil {
			detail["before"], detail["unit"] = roleDetail(old), old.Unit
		}
		sync, err := st.UpdateRole(who.ID, r)
		if err != nil {
			return "", err
		}
		raw, err := roleJSON(r)
		if err != nil {
			return "", err
		}
		if _, err := tx.Exec(ctx, `update access_role set name = $2, description = $3, statements = $4::jsonb, updated_at = now() where id = $1`,
			r.ID, r.Name, clean(r.Description), string(raw)); err != nil {
			return "", fmt.Errorf("역할 고치기: %w", err)
		}
		added := make([]grantDetail, 0, len(sync.Add))
		for _, g := range sync.Add {
			if _, err := insertGrant(ctx, tx, g); err != nil {
				return "", err
			}
			added = append(added, detailOf(g))
		}
		if len(sync.Remove) > 0 {
			if _, err := tx.Exec(ctx, `delete from access_grant where id = any($1::uuid[])`, sync.Remove); err != nil {
				return "", fmt.Errorf("역할 항목 거두기: %w", err)
			}
		}
		detail["added"], detail["removed"] = added, len(sync.Remove)
		return r.ID, nil
	})
	return err
}

// DeleteRole 은 할당이 없는 역할을 지운다.
func (s *Store) DeleteRole(ctx context.Context, who Actor, id string) error {
	detail := map[string]any{}
	return s.alter(ctx, who, change{action: "role.delete", target: id, detail: detail}, func(st *access.State) error {
		if r, err := st.Role(who.ID, id, access.RoleDefView); err == nil {
			maps.Copy(detail, roleDetail(r))
		}
		return st.DeleteRole(who.ID, id)
	}, `delete from access_role where id = $1`)
}

// AssignRole 은 역할을 사용자나 그룹에 할당한다. 역할의 항목마다 권한이 생긴다. 모두 주거나 하나도 주지 않는다.
func (s *Store) AssignRole(ctx context.Context, who Actor, a access.Assignment) (string, error) {
	if a.Namespaces == nil {
		a.Namespaces = []string{}
	}
	detail := map[string]any{"role": a.Role, "namespaces": a.Namespaces}
	if !a.Expires.IsZero() {
		detail["expires"] = a.Expires.UTC()
	}
	c := change{action: "role.assign", target: cmp.Or(a.User, a.Group), detail: detail}
	return s.changeAccess(ctx, who, c, func(tx pgx.Tx, st *access.State) (string, error) {
		grants, err := st.Assign(who.ID, a)
		if err != nil {
			return "", err
		}
		if r, err := st.Role(who.ID, a.Role, access.RoleDefView); err == nil {
			detail["roleName"] = r.Name
		}
		items := make([]grantDetail, 0, len(grants))
		for _, g := range grants {
			items = append(items, detailOf(g))
		}
		detail["grants"] = items
		var id string
		if err := tx.QueryRow(ctx, `
insert into access_role_assignment (role_id, user_id, group_id, namespaces, expires_at)
values ($1, nullif($2,'')::uuid, nullif($3,'')::uuid, $4, $5) returning id::text`,
			a.Role, a.User, a.Group, a.Namespaces, nullTime(a.Expires)).Scan(&id); err != nil {
			return "", fmt.Errorf("할당 저장: %w", err)
		}
		for _, g := range grants {
			g.Assignment = id
			if _, err := insertGrant(ctx, tx, g); err != nil {
				return "", err
			}
		}
		detail["assignment"] = id
		return id, nil // 감사 기록의 대상은 받은 사람(c.target)이고, 부른 쪽에는 새 할당을 준다
	})
}

// Unassign 은 할당과, 할당으로 생긴 권한과, 거기서 나눠 준 권한을 모두 거둔다.
func (s *Store) Unassign(ctx context.Context, who Actor, id string) error {
	detail := map[string]any{}
	return s.alter(ctx, who, change{action: "role.unassign", target: id, detail: detail}, func(st *access.State) error {
		a, err := st.Unassign(who.ID, id)
		if err != nil {
			return err
		}
		detail["recipient"], detail["role"], detail["namespaces"] = cmp.Or(a.User, a.Group), a.Role, a.Namespaces
		if r, err := st.Role(who.ID, a.Role, access.RoleDefView); err == nil {
			detail["roleName"] = r.Name
		}
		return nil
	}, `delete from access_role_assignment where id = $1`)
}
