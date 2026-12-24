package store

import (
	"context"
	"fmt"
	"strconv"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/world-to-code/kube-scope/internal/backend/access"
)

// FixRequestAction 은 화면에서 시작한 수정안 요청의 버튼 이름이다. 챗봇(gateway → n8n WF-07)이 Slack 글 없이 agent 에 넘긴다.
const FixRequestAction = "fix_request"

// fixRequestMax 는 요청 하나(인계서 JSON)의 최대 크기다. n8n 도 같은 한도(8KB)로 다시 본다.
const fixRequestMax = 8 << 10

// RequestFix 는 KubeScope 화면(비용·네트워크 정책)에서 만든 인계서를 버튼 대기열에 넣는다.
// 그 리소스를 고칠 KubeScope 권한(resource.patch)이 있는 사람만. 같은 사람이 잇달아 누르면 ErrTooMany.
func (s *Store) RequestFix(ctx context.Context, who Actor, target access.Scope, kind string, handoff []byte) (int64, error) {
	if len(handoff) == 0 || len(handoff) > fixRequestMax {
		return 0, access.ErrInvalid
	}
	c := change{action: "fix.request", target: target.Namespace + "/" + target.Name,
		detail: map[string]any{"kind": kind, "resource": target.Resource, "namespace": target.Namespace, "name": target.Name}}
	id, err := s.changeAccess(ctx, who, c, func(tx pgx.Tx, st *access.State) (string, error) {
		perm := access.ResourcePatch // 있는 리소스를 고친다
		if kind == "create" {
			perm = access.ResourceCreate // 새 리소스를 저장소에 더한다
		}
		if !access.Catalog[access.ChannelAct].Ready || !st.Can(who.ID, perm, target) {
			return "", access.ErrDenied
		}
		var recent bool
		if err := tx.QueryRow(ctx, `select exists (select 1 from channel_action where user_id = $1 and action_id = $2 and created_at > $3)`,
			who.ID, FixRequestAction, time.Now().Add(-actRepeatWait)).Scan(&recent); err != nil {
			return "", fmt.Errorf("수정안 요청 조회: %w", err)
		}
		if recent {
			return "", ErrTooMany
		}
		var aid int64
		if err := tx.QueryRow(ctx, `insert into channel_action (action_id, value, user_id) values ($1, $2, $3) returning id`,
			FixRequestAction, string(handoff), who.ID).Scan(&aid); err != nil {
			return "", fmt.Errorf("수정안 요청 저장: %w", err)
		}
		return strconv.FormatInt(aid, 10), nil
	})
	if err != nil {
		return 0, err
	}
	return strconv.ParseInt(id, 10, 64)
}
