package manage

import (
	"context"
	"errors"

	"github.com/world-to-code/kube-scope/internal/backend/access"
	"github.com/world-to-code/kube-scope/internal/backend/auth"
	"github.com/world-to-code/kube-scope/internal/backend/store"
)

// Accounts 는 로그인 계정과 권한을 읽는다.
type Accounts interface {
	ActorFor(ctx context.Context, issuer, subject string) (store.Actor, error)
	LoadAccess(ctx context.Context) (*access.State, error)
}

// Authorizer 는 KubeScope 권한으로 조회 범위를 정한다. 기억해 두지 않으므로 거둔 권한은 다음 요청부터 적용된다.
type Authorizer struct {
	Accounts Accounts
	// Kubernetes 를 주면 쿠버네티스 RBAC 도 허용한 것만 보인다.
	Kubernetes interface {
		Scope(ctx context.Context, userID string) (*store.Scope, error)
	}
}

// Scope 는 요청한 사용자의 범위다. 등록되지 않았거나 사용 중지된 계정은 store.ErrNotFound.
func (a *Authorizer) Scope(ctx context.Context) (*store.Scope, error) {
	who, ok := auth.TokenActorFrom(ctx) // API 토큰: 주인의 권한 그대로
	if !ok {
		u, ok := auth.UserFrom(ctx)
		if !ok {
			return nil, errors.New("로그인한 사용자가 없다")
		}
		var err error
		if who, err = a.Accounts.ActorFor(ctx, u.Issuer, u.Subject); err != nil {
			return nil, err
		}
	}
	st, err := a.Accounts.LoadAccess(ctx)
	if err != nil {
		return nil, err
	}
	mine, err := store.NewAccessScope(st, who.ID)
	if err != nil || a.Kubernetes == nil {
		return mine, err
	}
	limit, err := a.Kubernetes.Scope(ctx, who.ID)
	if err != nil {
		return nil, err
	}
	return store.Intersect(mine, limit), nil
}
