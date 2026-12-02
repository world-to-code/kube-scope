package api

import (
	"encoding/base64"
	"encoding/json"
	"net/http"
	"strings"
	"unicode/utf8"

	"github.com/world-to-code/kube-scope/internal/backend/store"
)

// 전체 목록: 자세히 수집하지 않는 종류까지 이름으로 훑어본다. 지금 것만 있다 (at 을 받지 않는다).

func (s *Server) catalogKinds(r *http.Request) (any, error) {
	kinds, err := s.store.CatalogKinds(r.Context(), s.cl(r.Context()))
	if err != nil {
		return nil, err
	}
	if kinds == nil {
		kinds = []store.CatalogKind{}
	}
	return map[string]any{"items": kinds}, nil
}

func (s *Server) catalogObjects(r *http.Request) (any, error) {
	q := r.URL.Query()
	f := store.CatalogFilter{Group: q.Get("group"), Resource: q.Get("resource"), Namespace: parseNamespace(r), Query: strings.TrimSpace(q.Get("q")),
		Name: q.Get("name"), Owner: q.Get("owner")}
	if f.Resource == "" && utf8.RuneCountInString(f.Query) < 2 {
		return nil, badRequest("모든 종류에서 찾을 때는 q 가 두 글자 이상이어야 한다")
	}
	if utf8.RuneCountInString(f.Query) > 253 {
		return nil, badRequest("q 가 너무 길다")
	}
	if len(f.Name) > 253 || len(f.Owner) > 400 || strings.Count(f.Name, "*") > 3 {
		return nil, badRequest("name 이나 owner 가 올바르지 않다")
	}
	limit, err := parseLimit(r)
	if err != nil {
		return nil, err
	}
	if c := q.Get("cursor"); c != "" {
		var key [4]string
		raw, err := base64.RawURLEncoding.DecodeString(c)
		if err != nil || json.Unmarshal(raw, &key) != nil || key[1] == "" {
			return nil, badRequest("cursor 가 올바르지 않다")
		}
		f.After = &store.CatalogKey{Group: key[0], Resource: key[1], Namespace: key[2], Name: key[3]}
	}
	f.Limit = limit + 1 // 다음 쪽이 있는지 보려고 하나 더 읽는다
	rows, err := s.store.CatalogObjects(r.Context(), s.cl(r.Context()), f)
	if err != nil {
		return nil, err
	}
	if rows == nil {
		rows = []store.CatalogObject{}
	}
	var next *string
	if len(rows) > limit {
		rows = rows[:limit]
		last := rows[limit-1]
		raw, err := json.Marshal([4]string{last.Group, last.Resource, last.Namespace, last.Name})
		if err != nil {
			return nil, err
		}
		c := base64.RawURLEncoding.EncodeToString(raw)
		next = &c
	}
	return map[string]any{"items": rows, "nextCursor": next}, nil
}
