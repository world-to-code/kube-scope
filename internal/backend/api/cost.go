package api

import (
	"context"
	"net/http"
	"time"

	"github.com/world-to-code/kube-scope/internal/backend/cost"
)

// CostReader 는 비용 계산의 재료를 읽는다 (store.Store). 저장소가 이것을 갖지 않으면 /api/v1/cost 는 404 다.
type CostReader interface {
	CostInput(ctx context.Context, cluster string, now time.Time) (cost.Input, error)
}

// costReport 는 비용 화면의 전체다. 보는 사람의 범위 안의 Pod·PVC 만 세고, 노드·PV 는 범위가 없는 사람에게만 준다.
func (s *Server) costReport(r *http.Request) (any, error) {
	c, ok := s.store.(CostReader)
	if !ok {
		return nil, &apiError{http.StatusNotFound, "not_found", "비용 화면이 없습니다"}
	}
	in, err := c.CostInput(r.Context(), s.cl(r.Context()), s.now())
	if err != nil {
		return nil, err
	}
	if ns := parseNamespace(r); ns != nil {
		in.Namespace = *ns
	}
	return cost.Compute(in), nil
}
