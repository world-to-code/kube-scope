package store

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"regexp"
	"strconv"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"

	"github.com/world-to-code/kube-scope/internal/backend/access"
)

// 채널에서 챗봇 글의 버튼을 누른다. KubeScope 는 버튼을 실행하지 않는다: 누른 것을 적어 두면 챗봇(chat-gateway)이 가져가
// Slack 에서 누른 것처럼 챗봇에게 넘기고, 챗봇이 원래 규칙(제안 확인, 허용 대상, 승인 정책)대로 처리한 뒤 카드를 고친다.

const (
	actionsMax    = 5
	originMax     = 16 << 10
	actPickup     = 2 * time.Minute // 이보다 늦게 가져가면 실행하지 않는다 (상황이 바뀌었을 수 있다)
	actRepeatWait = time.Minute     // 같은 글의 같은 버튼을 다시 누를 수 있기까지
)

// 챗봇의 버튼 이름: 조치(act_), 보안(sec_), 학습(mlops_), 정책 제안(policy_), 수정안(fix_) 만 받는다.
var actionID = regexp.MustCompile(`^(act|sec|mlops|policy|fix)_[a-z_]{1,40}$`)

// 버튼 값의 최대 길이. 정책 제안 버튼은 id·틀·값을 JSON 으로 담는다 (챗봇이 누른 뒤 값을 다시 검사한다).
const actionValueMax = 500

// BotAction 은 챗봇 글의 버튼 하나다.
type BotAction struct {
	ID      string   `json:"id"`
	Value   string   `json:"value"`
	Label   string   `json:"label"`
	Style   string   `json:"style,omitempty"` // primary | danger
	Confirm *Confirm `json:"confirm,omitempty"`
}

// Confirm 은 누르기 전에 보이는 확인 창이다 (챗봇이 정한 고정 문구).
type Confirm struct {
	Title string `json:"title"`
	Text  string `json:"text"`
	OK    string `json:"ok"`
}

// Acting 은 누른 버튼이 처리되는 중이라는 표시다.
type Acting struct {
	Action string    `json:"action"`
	By     string    `json:"by"`
	Status string    `json:"status"` // asked | taken
	At     time.Time `json:"at"`
}

func (in *Incoming) cleanActions() {
	var origin map[string]any
	if len(in.Origin) > originMax || json.Unmarshal(in.Origin, &origin) != nil || origin["channel"] == nil || origin["ts"] == nil {
		in.Origin, in.Actions = nil, nil // 원래 글을 모르면 버튼을 넘길 수 없다
		return
	}
	var out []BotAction
	for _, a := range in.Actions {
		if len(out) == actionsMax || !actionID.MatchString(a.ID) || len(a.Value) > actionValueMax {
			continue
		}
		a.Label = clip(strings.TrimSpace(a.Label), 75)
		if a.Label == "" {
			a.Label = a.ID
		}
		if a.Style != "primary" && a.Style != "danger" {
			a.Style = ""
		}
		if a.Confirm != nil {
			a.Confirm = &Confirm{Title: clip(a.Confirm.Title, 100), Text: clip(a.Confirm.Text, 600), OK: clip(a.Confirm.OK, 30)}
		}
		out = append(out, a)
	}
	in.Actions = out
}

func actionsJSON(a []BotAction) string {
	if len(a) == 0 {
		return "[]"
	}
	raw, _ := json.Marshal(a)
	return string(raw)
}

func originJSON(o json.RawMessage) string {
	if len(o) == 0 {
		return "{}"
	}
	return string(o)
}

// updateBot 은 같은 key 의 챗봇 글을 모든 채널에서 고친다. 제목·라벨과 원래 글의 스레드는 그대로 둔다 (고치는 쪽은 스레드를 모른다).
func updateBot(ctx context.Context, tx pgx.Tx, in Incoming) (int, error) {
	links, _ := json.Marshal(in.Links)
	if in.Links == nil {
		links = []byte("[]")
	}
	tag, err := tx.Exec(ctx, `
update channel_message set body = $2, links = $3::jsonb, actions = $4::jsonb,
  origin = case when $5::jsonb = '{}'::jsonb then origin else origin || ($5::jsonb - 'thread') end, updated_at = now()
where kind = 'bot' and fingerprint = $1`,
		in.Fingerprint, in.Body, string(links), actionsJSON(in.Actions), originJSON(in.Origin))
	if err != nil {
		return 0, fmt.Errorf("챗봇 글 고치기: %w", err)
	}
	return int(tag.RowsAffected()), nil
}

// replyBot 은 챗봇 글의 스레드 답글을 위 글이 있는 채널마다 넣는다. 스레드와 등급은 위 글을 따른다.
// 위 글은 key 가 Parent 인 글, 없으면 Parent 를 스레드로 가진 글 중 처음 것이다 (Slack 은 스레드 첫 글의 답글로 주지만,
// KubeScope 에는 첫 글인 알림 없이 같은 스레드의 보고서 카드만 있을 때가 많다).
func replyBot(ctx context.Context, tx pgx.Tx, in Incoming) (int, error) {
	links, _ := json.Marshal(in.Links)
	if in.Links == nil {
		links = []byte("[]")
	}
	tag, err := tx.Exec(ctx, `
insert into channel_message (channel_id, source, kind, thread, fingerprint, parent, severity, title, body, links, actions, origin)
select p.channel_id, $1, 'bot', p.thread, $2, p.fingerprint, p.severity, $4, $5, $6::jsonb, $7::jsonb, $8::jsonb
from (select distinct on (channel_id) channel_id, thread, fingerprint, severity from channel_message
  where kind = 'bot' and (fingerprint = $3 or thread = $3) and parent = '' order by channel_id, fingerprint = $3 desc, id) p
on conflict (coalesce(channel_id, '00000000-0000-0000-0000-000000000000'::uuid), fingerprint) where kind = 'bot' and fingerprint <> ''
do update set title = excluded.title, body = excluded.body, links = excluded.links, actions = excluded.actions, origin = excluded.origin, updated_at = now()`,
		in.Source, in.Fingerprint, in.Parent, in.Title, in.Body, string(links), actionsJSON(in.Actions), originJSON(in.Origin))
	if err != nil {
		return 0, fmt.Errorf("챗봇 답글 저장: %w", err)
	}
	return int(tag.RowsAffected()), nil
}

// Act 는 채널의 챗봇 글에서 버튼을 누른다 (channel.act, "기타 알림" 은 최고 관리자). 감사 기록에 남고, 챗봇이 가져가 처리한다.
func (s *Store) Act(ctx context.Context, who Actor, channel string, message int64, action string) error {
	c := change{action: "channel.act", target: channel, detail: map[string]any{"message": message, "action": action}}
	_, err := s.changeAccess(ctx, who, c, func(tx pgx.Tx, st *access.State) (string, error) {
		if !access.Catalog[access.ChannelAct].Ready {
			return "", access.ErrDenied
		}
		var ch *string
		if channel == UnsortedChannel {
			if !st.Root(who.ID) {
				return "", access.ErrNotFound
			}
		} else {
			if _, err := channelUnit(ctx, tx, st, who.ID, channel, access.ChannelAct); err != nil {
				return "", err
			}
			if ok, err := mayRead(ctx, tx, st, who.ID, access.ChannelAct, channel, `m.id = $3`, message); err != nil {
				return "", err
			} else if !ok {
				return "", access.ErrNotFound
			}
			ch = &channel
		}
		var raw []byte
		var kind string
		err := tx.QueryRow(ctx, `select kind, actions from channel_message where id = $1 and channel_id is not distinct from $2::uuid for update`, message, ch).Scan(&kind, &raw)
		if errors.Is(err, pgx.ErrNoRows) {
			return "", access.ErrNotFound
		}
		if err != nil {
			return "", fmt.Errorf("글 조회: %w", err)
		}
		var actions []BotAction
		_ = json.Unmarshal(raw, &actions)
		var picked *BotAction
		for i := range actions {
			if actions[i].ID == action {
				picked = &actions[i]
			}
		}
		if kind != "bot" || picked == nil {
			return "", access.ErrInvalid // 버튼이 없어졌다 (이미 처리되어 카드가 바뀜)
		}
		c.detail["label"], c.detail["value"] = picked.Label, picked.Value
		var recent bool
		if err := tx.QueryRow(ctx, `select exists (select 1 from channel_action where message_id = $1 and action_id = $2 and created_at > $3)`,
			message, action, time.Now().Add(-actRepeatWait)).Scan(&recent); err != nil {
			return "", fmt.Errorf("버튼 기록 조회: %w", err)
		}
		if recent {
			return "", ErrTooMany // 두 번 누름, 또는 다른 사람이 방금 누름
		}
		var id int64
		if err := tx.QueryRow(ctx, `insert into channel_action (message_id, action_id, value, user_id) values ($1, $2, $3, $4) returning id`,
			message, action, picked.Value, who.ID).Scan(&id); err != nil {
			return "", fmt.Errorf("버튼 기록 저장: %w", err)
		}
		return strconv.FormatInt(id, 10), nil
	})
	return err
}

// ActionRequest 는 챗봇이 가져가는 눌린 버튼이다.
type ActionRequest struct {
	ID       int64           `json:"id"`
	User     string          `json:"user"`
	UserName string          `json:"userName"`
	Action   string          `json:"action"`
	Value    string          `json:"value"`
	Origin   json.RawMessage `json:"origin"`
}

// TakeActions 는 아직 가져가지 않은 눌린 버튼을 가져간다 (채널에 묶이지 않은 받는 토큰만). actPickup 보다 오래된 것은 넘기지 않는다.
// 수정안 화면에서 누른 것은 진행 글이 채널에 없으면 수정안이 기억하는 Slack 글(채널·ts·스레드)로 넘긴다.
func (s *Store) TakeActions(ctx context.Context, h Hook, limit int) ([]ActionRequest, error) {
	if h.Channel != "" {
		return nil, access.ErrDenied
	}
	rows, err := s.pool.Query(ctx, `
with taken as (
  update channel_action set status = 'taken' where id in (
    select id from channel_action where status = 'asked' and created_at > $1 order by id limit $2 for update skip locked)
  returning id, message_id, fix_id, action_id, value, user_id)
select t.id, t.user_id::text, coalesce(u.name, ''), t.action_id, t.value,
  case when m.origin ? 'channel' then m.origin
       when f.slack <> '' and f.place <> '' then jsonb_build_object('channel', f.slack, 'ts', f.place, 'thread', f.thread)
       else '{}' end
from taken t left join channel_message m on m.id = t.message_id left join fix_proposal f on f.id = t.fix_id
left join access_user u on u.id = t.user_id
order by t.id`, time.Now().Add(-actPickup), limit)
	if err != nil {
		return nil, fmt.Errorf("버튼 가져가기: %w", err)
	}
	out, err := pgx.CollectRows(rows, func(r pgx.CollectableRow) (ActionRequest, error) {
		var a ActionRequest
		var origin []byte
		err := r.Scan(&a.ID, &a.User, &a.UserName, &a.Action, &a.Value, &origin)
		a.Origin = origin
		return a, err
	})
	if err != nil {
		return nil, fmt.Errorf("버튼 가져가기: %w", err)
	}
	return out, nil
}
