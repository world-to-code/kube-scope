package manage

import (
	"context"
	"net/http"
	"slices"

	"github.com/world-to-code/kube-scope/internal/backend/access"
	"github.com/world-to-code/kube-scope/internal/backend/cost"
	"github.com/world-to-code/kube-scope/internal/backend/store"
)

// Cost 는 비용 단가의 저장소다 (store.Store).
type Cost interface {
	CostPrice(ctx context.Context, cluster string) (cost.Price, error)
	SetCostPrice(ctx context.Context, who store.Actor, cluster string, p cost.Price) (cost.Price, error)
	Clusters(ctx context.Context) ([]store.Cluster, error)
}

// costRoutes 는 단가를 보고 바꾸는 엔드포인트를 단다. setting.cost 권한이 있어야 한다. 비용 보고서 자체는 조회 API(/api/v1/cost)에 있다.
func (s *Server) costRoutes(mux *http.ServeMux, c Cost) {
	cluster := func(r *http.Request) (string, error) {
		want := r.URL.Query().Get("cluster")
		if want == "" || want == s.Cluster {
			return s.Cluster, nil
		}
		known, err := c.Clusters(r.Context())
		if err != nil {
			return "", err
		}
		if !slices.ContainsFunc(known, func(k store.Cluster) bool { return k.ID == want }) {
			return "", access.ErrNotFound
		}
		return want, nil
	}
	mux.Handle("GET /api/v1/cost/price", s.topOnly(access.SettingCost, func(r *http.Request, _ store.Actor) (any, error) {
		id, err := cluster(r)
		if err != nil {
			return nil, err
		}
		return c.CostPrice(r.Context(), id)
	}))
	mux.Handle("PUT /api/v1/cost/price", s.topOnly(access.SettingCost, func(r *http.Request, who store.Actor) (any, error) {
		id, err := cluster(r)
		if err != nil {
			return nil, err
		}
		var in cost.Price
		if err := decode(r, &in); err != nil {
			return nil, access.ErrInvalid
		}
		return c.SetCostPrice(r.Context(), who, id, in)
	}))
}
