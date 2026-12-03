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
// 챗봇 질문 토큰이면 그 주인의 범위이고, 질문방의 것이면 그 네임스페이스로 더 줄인다.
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
	return a.ScopeFor(ctx, who.ID, who.Namespace)
}

// ScopeFor 는 user 의 범위다. namespace 가 있으면 그 안으로 줄인다. 챗봇이 묻는 사람 대신 읽을 범위를 정할 때도 쓴다.
func (a *Authorizer) ScopeFor(ctx context.Context, user, namespace string) (*store.Scope, error) {
	st, err := a.Accounts.LoadAccess(ctx)
	if err != nil {
		return nil, err
	}
	sc, err := store.NewAccessScope(st, user)
	if err != nil {
		return nil, err
	}
	if a.Kubernetes != nil {
		limit, err := a.Kubernetes.Scope(ctx, user)
		if err != nil {
			return nil, err
		}
		sc = store.Intersect(sc, limit)
	}
	if namespace != "" {
		only, err := store.NamespaceScope(namespace)
		if err != nil {
			return nil, err
		}
		sc = store.Intersect(sc, only)
	}
	if sc == nil {
		return nil, errors.New("범위를 정하지 못했다")
	}
	return sc, nil
}
