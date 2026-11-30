package api

import (
	"context"
	"slices"

	"github.com/world-to-code/kube-scope/internal/backend/store"
)

const maxOwnerDepth = 6

// rootsOf 는 리소스마다 소유 사슬의 맨 위를 찾는다. 지워진 리소스도 관측 이력으로 따라간다.
// 수집하지 않는 소유자에서 멈추고, Node 는 소유자로 보지 않는다 (static Pod). 맨 위가 자신이거나 모르면 빠진다.
func (s *Server) rootsOf(ctx context.Context, uids []string) (map[string]ResourceRef, error) {
	known := map[string]store.OwnerRow{}
	asked := map[string]bool{}
	next := uids
	for depth := 0; depth <= maxOwnerDepth; depth++ {
		var ask []string
		for _, uid := range next {
			if uid != "" && !asked[uid] {
				asked[uid] = true
				ask = append(ask, uid)
			}
		}
		if len(ask) == 0 {
			break
		}
		found, err := s.store.Owners(ctx, s.cluster, ask)
		if err != nil {
			return nil, err
		}
		next = next[:0:0]
		for uid, r := range found {
			known[uid] = r
			for _, o := range r.OwnerRefs {
				next = append(next, o.UID)
			}
		}
	}
	out := map[string]ResourceRef{}
	for _, uid := range uids {
		cur, ok := known[uid]
		if !ok {
			continue
		}
		for depth := 0; depth < maxOwnerDepth; depth++ {
			up, ok := directOwner(cur, known)
			if !ok {
				break
			}
			cur = up
		}
		if cur.UID != uid {
			out[uid] = ResourceRef{UID: cur.UID, Kind: cur.Kind, Namespace: cur.Namespace, Name: cur.Name}
		}
	}
	return out, nil
}

// directOwner 는 NewState 와 같은 규칙으로 직속 소유자를 고른다: controller 를 먼저, 없으면 첫 번째.
func directOwner(r store.OwnerRow, known map[string]store.OwnerRow) (store.OwnerRow, bool) {
	refs := slices.Clone(r.OwnerRefs)
	slices.SortStableFunc(refs, func(a, b store.OwnerRef) int {
		switch {
		case a.Controller == b.Controller:
			return 0
		case a.Controller:
			return -1
		}
		return 1
	})
	for _, ref := range refs {
		if o, ok := known[ref.UID]; ok && o.Kind != "Node" && o.UID != r.UID {
			return o, true
		}
	}
	return store.OwnerRow{}, false
}

// rootRef 는 응답에 넣을 값이다. 없으면 null 이 되도록 nil.
func rootRef(roots map[string]ResourceRef, uid string) *ResourceRef {
	if r, ok := roots[uid]; ok {
		return &r
	}
	return nil
}
