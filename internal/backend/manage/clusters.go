package manage

import (
	"net/http"
	"time"

	"github.com/world-to-code/kube-scope/internal/backend/access"
	"github.com/world-to-code/kube-scope/internal/backend/store"
)

type clusterJSON struct {
	ID        string     `json:"id"`
	Local     bool       `json:"local"`
	CreatedAt *time.Time `json:"createdAt,omitempty"`
	CreatedBy string     `json:"createdBy,omitempty"`
	LastSeen  *time.Time `json:"lastSeen,omitempty"`
}

// root 는 최고 관리자만 통과시킨다. 다른 클러스터의 기록은 지금 최고 관리자만 볼 수 있다.
// needTop 은 맨 위 영역에서 p 를 할 수 있는지 본다.
func (s *Server) needTop(r *http.Request, who store.Actor, p access.Permission) error {
	st, err := s.store.LoadAccess(r.Context())
	if err != nil {
		return err
	}
	if !st.CanTop(who.ID, p) {
		return access.ErrDenied
	}
	return nil
}

// clusters 는 자기 클러스터와 등록한 다른 클러스터다.
func (s *Server) clusters(r *http.Request, who store.Actor) (any, error) {
	if err := s.needTop(r, who, access.SettingClusters); err != nil {
		return nil, err
	}
	rows, err := s.store.Clusters(r.Context())
	if err != nil {
		return nil, err
	}
	out := []clusterJSON{{ID: s.localCluster(), Local: true}}
	for _, c := range rows {
		at := c.CreatedAt
		out = append(out, clusterJSON{ID: c.ID, CreatedAt: &at, CreatedBy: c.CreatedBy, LastSeen: c.LastSeen})
	}
	return map[string]any{"items": out}, nil
}

// createCluster 는 다른 클러스터를 등록하고 그 agent 의 키를 한 번만 돌려준다.
func (s *Server) createCluster(r *http.Request, who store.Actor) (any, error) {
	if err := s.needTop(r, who, access.SettingClusters); err != nil {
		return nil, err
	}
	var in struct {
		ID string `json:"id"`
	}
	if err := decode(r, &in); err != nil {
		return nil, err
	}
	key, err := s.store.CreateCluster(r.Context(), who, in.ID, s.localCluster())
	if err != nil {
		return nil, err
	}
	return map[string]any{"id": in.ID, "key": key}, nil
}

// deleteCluster 는 키를 지운다. 그 agent 의 연결은 1분 안에 끊기고, 받은 기록은 보존 기간 동안 남는다.
func (s *Server) deleteCluster(r *http.Request, who store.Actor) (any, error) {
	if err := s.needTop(r, who, access.SettingClusters); err != nil {
		return nil, err
	}
	if err := s.store.DeleteCluster(r.Context(), who, r.PathValue("id")); err != nil {
		if err == store.ErrNotFound {
			return nil, access.ErrNotFound
		}
		return nil, err
	}
	return nil, nil
}

func (s *Server) localCluster() string {
	if s.Cluster == "" {
		return "default"
	}
	return s.Cluster
}
