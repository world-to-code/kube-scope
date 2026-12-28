package store

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/jackc/pgx/v5"

	"github.com/world-to-code/kube-scope/internal/backend/access"
)

// 채널: 알림(Alertmanager, 챗봇)과 대화가 모이는 곳. 관리 영역 하나에 속하고 channel.* 권한으로 본다.

const (
	HookPrefix         = "ksh_"
	ChannelKeep        = 30 * 24 * time.Hour
	channelMessageMax  = 10000 // 채널마다
	channelBodyMax     = 4 << 10
	channelTitleMax    = 300
	channelLabelsMax   = 40
	channelRoutesMax   = 20
	channelMatchersMax = 10
	askMax             = 1000             // 질문 글자 수
	askPerMinute       = 5                // 사람마다 1분에
	askPickup          = 10 * time.Minute // 이보다 오래 가져가지 않은 질문은 챗봇에 넘기지 않는다
)

// ErrTooMany 는 짧은 시간에 너무 많이 물었다는 뜻이다.
var ErrTooMany = errors.New("too many")

// Sources 는 채널에 글을 넣는 출처다.
var Sources = []string{"alertmanager", "chatops", "siem"}

// AnySource 는 연결 조건이 출처를 가리지 않는다는 뜻이다 (Alertmanager 알림과 챗봇 글 모두).
const AnySource = "any"

// Channel 은 채널 하나다. Unread 는 요청한 사람이 읽지 않은 수다.
type Channel struct {
	ID          string         `json:"id"`
	Unit        string         `json:"unit"`
	Name        string         `json:"name"`
	Description string         `json:"description"`
	Routes      []ChannelRoute `json:"routes"`
	Unread      int            `json:"unread"`
	Firing      int            `json:"firing"`
	CanManage   bool           `json:"canManage"`
	CanEdit     bool           `json:"canEdit"`
	CanHook     bool           `json:"canHook"`
	CanAsk      bool           `json:"canAsk"`
	CanAct      bool           `json:"canAct"`
	// Alerts 가 있으면 이 범위에 맞는 알림만 보인다 (좁힌 권한을 받은 사람).
	Alerts []access.AlertScope `json:"alerts,omitempty"`
	// Room 이 있으면 질문방이다: 이 사람만 보고, 이 리소스의 그래프와 네임스페이스 안에서만 챗봇이 답한다.
	Room *RoomTarget `json:"room,omitempty"`
}

// ChannelRoute 는 연결 조건 하나다. Matchers 가 모두 맞아야 한다.
type ChannelRoute struct {
	Source   string    `json:"source"`
	Matchers []Matcher `json:"matchers"`
}

// Matcher 는 라벨 조건 하나다 (Alertmanager 와 같은 뜻: =~ 는 값 전체가 맞아야 한다).
type Matcher struct {
	Label string `json:"label"`
	Op    string `json:"op"`
	Value string `json:"value"`
	re    *regexp.Regexp
}

var labelName = regexp.MustCompile(`^[a-zA-Z_][a-zA-Z0-9_]*$`)

func (m *Matcher) compile() error {
	if !labelName.MatchString(m.Label) || len(m.Value) > 500 {
		return access.ErrInvalid
	}
	switch m.Op {
	case "=", "!=":
	case "=~", "!~":
		re, err := regexp.Compile("^(?:" + m.Value + ")$")
		if err != nil {
			return access.ErrInvalid
		}
		m.re = re
	default:
		return access.ErrInvalid
	}
	return nil
}

func (m *Matcher) matches(labels map[string]string) bool {
	v := labels[m.Label]
	switch m.Op {
	case "=":
		return v == m.Value
	case "!=":
		return v != m.Value
	case "=~":
		return m.re.MatchString(v)
	default:
		return !m.re.MatchString(v)
	}
}

// Matches 는 라벨이 이 조건에 모두 맞는지 본다.
func (r *ChannelRoute) Matches(labels map[string]string) bool {
	for i := range r.Matchers {
		if !r.Matchers[i].matches(labels) {
			return false
		}
	}
	return len(r.Matchers) > 0
}

func checkRoutes(routes []ChannelRoute) error {
	if len(routes) > channelRoutesMax {
		return access.ErrInvalid
	}
	for i := range routes {
		r := &routes[i]
		if (r.Source != AnySource && !containsStr(Sources, r.Source)) || len(r.Matchers) == 0 || len(r.Matchers) > channelMatchersMax {
			return access.ErrInvalid
		}
		for j := range r.Matchers {
			if err := r.Matchers[j].compile(); err != nil {
				return err
			}
		}
	}
	return nil
}

func containsStr(list []string, v string) bool {
	for _, x := range list {
		if x == v {
			return true
		}
	}
	return false
}

func cleanName(name string, max int) (string, error) {
	name = strings.TrimSpace(name)
	if name == "" || utf8.RuneCountInString(name) > max {
		return "", access.ErrInvalid
	}
	return name, nil
}

// ── 관리 ─────────────────────────────────────────────────────────────────────

// CreateChannel 은 unit 안에 채널을 만든다 (channel.manage).
func (s *Store) CreateChannel(ctx context.Context, who Actor, unit, name, description string) (string, error) {
	c := change{action: "channel.create", detail: map[string]any{"unit": unit, "name": name}}
	return s.changeAccess(ctx, who, c, func(tx pgx.Tx, st *access.State) (string, error) {
		n, err := cleanName(name, 60)
		if err != nil || utf8.RuneCountInString(description) > 300 {
			return "", access.ErrInvalid
		}
		if err := st.CreateIn(who.ID, access.ChannelManage, unit); err != nil {
			return "", err
		}
		var id string
		err = tx.QueryRow(ctx, `insert into channel (unit_id, name, description, created_by) values ($1, $2, $3, $4) returning id::text`,
			unit, n, strings.TrimSpace(description), who.ID).Scan(&id)
		if err != nil {
			return "", fmt.Errorf("채널 저장: %w", err)
		}
		return id, nil
	})
}

// channelUnit 은 채널이 속한 영역이다. 없거나 볼 수 없으면 access.ErrNotFound, 보지만 p 를 못 하면 access.ErrDenied.
// 질문방은 영역이 없고 주인만 본다: 주인은 보기와 묻기만 할 수 있고(묻기는 챗봇을 쓸 수 있는 사람만), 빈 영역을 돌려준다.
func channelUnit(ctx context.Context, q querier, st *access.State, who, id string, p access.Permission) (string, error) {
	unit, owner, _, found, err := roomOf(ctx, q, id)
	if err != nil {
		return "", err
	}
	if found && owner != "" {
		if owner != who {
			return "", access.ErrNotFound
		}
		if p == access.ChannelView || p == access.ChannelAsk && mayAsk(st, who) {
			return "", nil
		}
		return "", access.ErrDenied
	}
	if !found || len(st.Alerts(who, access.ChannelView, id)) == 0 {
		return "", access.ErrNotFound
	}
	if len(st.Alerts(who, p, id)) == 0 {
		return "", access.ErrDenied
	}
	return unit, nil
}

// UpdateChannel 은 이름·설명·연결 조건을 바꾼다 (channel.edit). 연결 조건은 통째로 바꾼다.
func (s *Store) UpdateChannel(ctx context.Context, who Actor, id, name, description string, routes []ChannelRoute) error {
	raw, _ := json.Marshal(routes)
	c := change{action: "channel.update", target: id, detail: map[string]any{"name": name, "description": description, "routes": json.RawMessage(raw)}}
	_, err := s.changeAccess(ctx, who, c, func(tx pgx.Tx, st *access.State) (string, error) {
		n, err := cleanName(name, 60)
		if err != nil || utf8.RuneCountInString(description) > 300 {
			return "", access.ErrInvalid
		}
		if err := checkRoutes(routes); err != nil {
			return "", err
		}
		if _, err := channelUnit(ctx, tx, st, who.ID, id, access.ChannelEdit); err != nil {
			return "", err
		}
		if _, err := tx.Exec(ctx, `update channel set name = $2, description = $3 where id::text = $1`, id, n, strings.TrimSpace(description)); err != nil {
			return "", fmt.Errorf("채널 저장: %w", err)
		}
		if _, err := tx.Exec(ctx, `delete from channel_route where channel_id::text = $1`, id); err != nil {
			return "", fmt.Errorf("연결 조건 지우기: %w", err)
		}
		for _, r := range routes {
			m, _ := json.Marshal(r.Matchers)
			if _, err := tx.Exec(ctx, `insert into channel_route (channel_id, source, matchers) values ($1, $2, $3::jsonb)`, id, r.Source, string(m)); err != nil {
				return "", fmt.Errorf("연결 조건 저장: %w", err)
			}
		}
		return id, nil
	})
	return err
}

// DeleteChannel 은 채널과 그 기록, 연결 조건, 받는 토큰을 지운다 (channel.manage). 질문방은 주인이 지운다.
func (s *Store) DeleteChannel(ctx context.Context, who Actor, id string) error {
	_, err := s.changeAccess(ctx, who, change{action: "channel.delete", target: id}, func(tx pgx.Tx, st *access.State) (string, error) {
		_, owner, _, _, err := roomOf(ctx, tx, id)
		if err != nil {
			return "", err
		}
		if owner != "" && owner != who.ID {
			return "", access.ErrNotFound
		}
		if owner == "" {
			if _, err := channelUnit(ctx, tx, st, who.ID, id, access.ChannelManage); err != nil {
				return "", err
			}
		}
		if _, err := tx.Exec(ctx, `delete from channel where id::text = $1`, id); err != nil {
			return "", fmt.Errorf("채널 지우기: %w", err)
		}
		return id, nil
	})
	return err
}

// ── 받는 토큰 ────────────────────────────────────────────────────────────────

// ChannelHook 은 받는 토큰의 정보다. 토큰은 만들 때만 돌려준다.
type ChannelHook struct {
	ID         string     `json:"id"`
	Channel    string     `json:"channel"` // 비면 연결 조건으로 나눈다
	Name       string     `json:"name"`
	CreatedAt  time.Time  `json:"createdAt"`
	CreatedBy  string     `json:"createdBy"`
	ExpiresAt  time.Time  `json:"expiresAt"`
	LastUsedAt *time.Time `json:"lastUsedAt,omitempty"`
}

// CreateHook 은 받는 토큰을 만든다. channel 이 있으면 그 채널의 channel.hook, 없으면(조건으로 나눔) 최고 관리자.
func (s *Store) CreateHook(ctx context.Context, who Actor, channel, name string, ttl time.Duration) (string, ChannelHook, error) {
	var out ChannelHook
	token, err := newToken()
	if err != nil {
		return "", out, err
	}
	token = HookPrefix + strings.TrimPrefix(token, TokenPrefix)
	c := change{action: "channel.hook.create", target: channel, detail: map[string]any{"name": name, "days": int(ttl.Hours() / 24)}}
	_, err = s.changeAccess(ctx, who, c, func(tx pgx.Tx, st *access.State) (string, error) {
		n, err := cleanName(name, 64)
		if err != nil || ttl <= 0 || ttl > TokenMaxTTL {
			return "", access.ErrInvalid
		}
		if channel == "" {
			if !st.Root(who.ID) {
				return "", access.ErrDenied
			}
		} else if _, err := channelUnit(ctx, tx, st, who.ID, channel, access.ChannelHook); err != nil {
			return "", err
		}
		var ch *string
		if channel != "" {
			ch = &channel
		}
		err = tx.QueryRow(ctx, `
insert into channel_hook (channel_id, name, hash, created_by, expires_at)
values ($1, $2, $3, $4, now() + $5::interval)
returning id::text, coalesce(channel_id::text, ''), name, created_at, created_by, expires_at`,
			ch, n, HashToken(token), who.ID, fmt.Sprintf("%d seconds", int64(ttl.Seconds()))).
			Scan(&out.ID, &out.Channel, &out.Name, &out.CreatedAt, &out.CreatedBy, &out.ExpiresAt)
		if err != nil {
			return "", fmt.Errorf("받는 토큰 저장: %w", err)
		}
		return out.ID, nil
	})
	if err != nil {
		return "", ChannelHook{}, err
	}
	return token, out, nil
}

// Hooks 는 받는 토큰 목록이다. channel 이 비면 조건으로 나누는 토큰(최고 관리자만).
func (s *Store) Hooks(ctx context.Context, who Actor, channel string) ([]ChannelHook, error) {
	st, err := s.LoadAccess(ctx)
	if err != nil {
		return nil, err
	}
	if channel == "" {
		if !st.Root(who.ID) {
			return nil, access.ErrDenied
		}
	} else if _, err := channelUnit(ctx, s.pool, st, who.ID, channel, access.ChannelHook); err != nil {
		return nil, err
	}
	rows, err := s.pool.Query(ctx, `
select id::text, coalesce(channel_id::text, ''), name, created_at, created_by, expires_at, last_used_at from channel_hook
where coalesce(channel_id::text, '') = $1 order by created_at desc`, channel)
	if err != nil {
		return nil, fmt.Errorf("받는 토큰 조회: %w", err)
	}
	return pgx.CollectRows(rows, func(r pgx.CollectableRow) (ChannelHook, error) {
		var h ChannelHook
		return h, r.Scan(&h.ID, &h.Channel, &h.Name, &h.CreatedAt, &h.CreatedBy, &h.ExpiresAt, &h.LastUsedAt)
	})
}

// RevokeHook 은 받는 토큰을 지운다.
func (s *Store) RevokeHook(ctx context.Context, who Actor, id string) error {
	_, err := s.changeAccess(ctx, who, change{action: "channel.hook.revoke", target: id}, func(tx pgx.Tx, st *access.State) (string, error) {
		var channel string
		err := tx.QueryRow(ctx, `select coalesce(channel_id::text, '') from channel_hook where id::text = $1`, id).Scan(&channel)
		if errors.Is(err, pgx.ErrNoRows) {
			return "", access.ErrNotFound
		}
		if err != nil {
			return "", fmt.Errorf("받는 토큰 조회: %w", err)
		}
		if channel == "" {
			if !st.Root(who.ID) {
				return "", access.ErrNotFound
			}
		} else if _, err := channelUnit(ctx, tx, st, who.ID, channel, access.ChannelHook); err != nil {
			return "", err
		}
		if _, err := tx.Exec(ctx, `delete from channel_hook where id::text = $1`, id); err != nil {
			return "", fmt.Errorf("받는 토큰 지우기: %w", err)
		}
		return id, nil
	})
	return err
}

// Hook 은 받는 토큰으로 찾은 것이다.
type Hook struct {
	ID      string
	Channel string // 비면 연결 조건으로 나눈다
}

// HookFor 는 받는 토큰을 확인한다. 없거나 만료면 ErrNotFound.
func (s *Store) HookFor(ctx context.Context, token string, now time.Time) (Hook, error) {
	var h Hook
	if !strings.HasPrefix(token, HookPrefix) {
		return h, ErrNotFound
	}
	err := s.pool.QueryRow(ctx, `
update channel_hook set last_used_at = $2 where hash = $1 and expires_at > $2
returning id::text, coalesce(channel_id::text, '')`, HashToken(token), now).Scan(&h.ID, &h.Channel)
	if errors.Is(err, pgx.ErrNoRows) {
		return Hook{}, ErrNotFound
	}
	if err != nil {
		return Hook{}, fmt.Errorf("받는 토큰 확인: %w", err)
	}
	return h, nil
}

// ── 넣기 ─────────────────────────────────────────────────────────────────────

// Incoming 은 채널에 넣을 글 하나다.
type Incoming struct {
	Source      string
	Kind        string // alert | bot | answer
	Thread      string
	Fingerprint string // 알림: 같은 채널의 같은 값이면 한 줄을 고친다
	Status      string
	Severity    string
	Title       string
	Body        string
	Labels      map[string]string
	Links       []Link
	StartsAt    *time.Time
	EndsAt      *time.Time
	Channel     string // 있으면 연결 조건 대신 이 채널
	// ReplyTo 가 있으면 그 질문의 채널·스레드에 답으로 넣는다 (연결 조건, Channel 을 쓰지 않는다).
	// Fingerprint 가 같으면 한 줄을 고친다 ("조사 중" → 결과).
	ReplyTo int64
	// 챗봇 글의 버튼과 원래 글(Slack). 버튼은 Origin 이 있어야 쓸 수 있다.
	Actions []BotAction
	Origin  json.RawMessage
	// Parent 가 있으면 그 key 의 챗봇 글(스레드 답글이 아닌 것)이 있는 채널마다 그 글의 답글로 넣는다. 그 key 의 글이 없으면
	// 그 key 를 스레드로 가진 글(같은 Slack 스레드의 보고서 카드)을 위 글로 삼는다. 둘 다 없으면 버린다.
	// 같은 채널의 같은 Fingerprint 면 한 줄을 고친다 (Slack 의 같은 답글).
	Parent string
	// UpdateOnly 면 새로 넣지 않고, 같은 Fingerprint 의 챗봇 글(모든 채널)의 본문·링크·버튼만 고친다 (Slack 카드가 바뀜).
	UpdateOnly bool
	// Run 은 질문에 대한 마지막 답과 함께 오는 챗봇의 실행 내역이다 (ReplyTo 가 있을 때만).
	Run *Run
}

// Link 는 글에 붙는 링크다 (http, https 만).
type Link struct {
	Label string `json:"label"`
	URL   string `json:"url"`
}

func clip(s string, max int) string {
	if len(s) <= max {
		return s
	}
	cut := max
	for cut > 0 && !utf8.RuneStart(s[cut]) {
		cut--
	}
	return s[:cut] + "…"
}

func (in *Incoming) clean() {
	in.Title = clip(strings.TrimSpace(in.Title), channelTitleMax)
	if in.Title == "" {
		in.Title = "(제목 없음)"
	}
	in.Body = clip(in.Body, channelBodyMax)
	if len(in.Labels) > channelLabelsMax {
		keep := map[string]string{}
		for k, v := range in.Labels {
			if len(keep) == channelLabelsMax {
				break
			}
			keep[k] = v
		}
		in.Labels = keep
	}
	for k, v := range in.Labels {
		in.Labels[k] = clip(v, 300)
	}
	var links []Link
	for _, l := range in.Links {
		if (strings.HasPrefix(l.URL, "https://") || strings.HasPrefix(l.URL, "http://")) && len(l.URL) < 2000 && len(links) < 10 {
			links = append(links, Link{Label: clip(l.Label, 100), URL: l.URL})
		}
	}
	in.Links = links
	in.cleanActions()
	in.Fingerprint = clip(in.Fingerprint, 100)
	in.Thread = clip(in.Thread, 100)
	in.Parent = clip(in.Parent, 100)
	in.Severity = clip(in.Severity, 30)
}

// Deliver 는 글을 채널에 넣는다. 채널을 정하지 않았으면 그 출처의 연결 조건이 맞는 모든 채널에,
// 하나도 맞지 않으면 "기타 알림"(채널 없음)에 넣는다. 넣은 채널 수를 돌려준다.
func (s *Store) Deliver(ctx context.Context, items []Incoming) (int, error) {
	routes, err := s.routes(ctx)
	if err != nil {
		return 0, err
	}
	n := 0
	err = s.inTx(ctx, func(tx pgx.Tx) error {
		for _, in := range items {
			in.clean()
			if in.UpdateOnly {
				if in.Kind != "bot" || in.Fingerprint == "" {
					continue
				}
				m, err := updateBot(ctx, tx, in)
				if err != nil {
					return err
				}
				n += m
				continue
			}
			if in.Parent != "" {
				if in.Kind != "bot" || in.Fingerprint == "" {
					continue
				}
				m, err := replyBot(ctx, tx, in)
				if err != nil {
					return err
				}
				n += m
				continue
			}
			if in.ReplyTo != 0 {
				ok, err := reply(ctx, tx, in)
				if err != nil {
					return err
				}
				if ok {
					n++
				}
				continue
			}
			var targets []*string
			if in.Channel != "" {
				c := in.Channel
				targets = []*string{&c}
			} else {
				seen := map[string]bool{}
				for _, r := range routes {
					if (r.source == in.Source || r.source == AnySource) && !seen[r.channel] && r.Matches(in.Labels) {
						seen[r.channel] = true
						c := r.channel
						targets = append(targets, &c)
					}
				}
				if len(targets) == 0 {
					targets = []*string{nil}
				}
			}
			labels, _ := json.Marshal(in.Labels)
			links, _ := json.Marshal(in.Links)
			if in.Links == nil {
				links = []byte("[]")
			}
			for _, ch := range targets {
				if in.Kind == "bot" && in.Fingerprint != "" {
					_, err = tx.Exec(ctx, `
insert into channel_message (channel_id, source, kind, thread, fingerprint, severity, title, body, labels, links, actions, origin)
values ($1,$2,'bot',$3,$4,$5,$6,$7,$8::jsonb,$9::jsonb,$10::jsonb,$11::jsonb)
on conflict (coalesce(channel_id, '00000000-0000-0000-0000-000000000000'::uuid), fingerprint) where kind = 'bot' and fingerprint <> ''
do update set severity = excluded.severity, title = excluded.title, body = excluded.body, labels = excluded.labels,
  links = excluded.links, actions = excluded.actions, origin = excluded.origin, updated_at = now()`,
						ch, in.Source, in.Thread, in.Fingerprint, in.Severity, in.Title, in.Body, string(labels), string(links), actionsJSON(in.Actions), originJSON(in.Origin))
				} else if in.Kind == "alert" && in.Fingerprint != "" {
					_, err = tx.Exec(ctx, `
insert into channel_message (channel_id, source, kind, thread, fingerprint, status, severity, title, body, labels, links, starts_at, ends_at)
values ($1,$2,'alert',$3,$4,$5,$6,$7,$8,$9::jsonb,$10::jsonb,$11,$12)
on conflict (coalesce(channel_id, '00000000-0000-0000-0000-000000000000'::uuid), fingerprint) where kind = 'alert'
do update set status = excluded.status, severity = excluded.severity, title = excluded.title, body = excluded.body,
  labels = excluded.labels, links = excluded.links, ends_at = excluded.ends_at, updated_at = now(),
  starts_at = case when channel_message.status = 'resolved' and excluded.status = 'firing' then excluded.starts_at else channel_message.starts_at end`,
						ch, in.Source, in.Thread, in.Fingerprint, in.Status, in.Severity, in.Title, in.Body, string(labels), string(links), in.StartsAt, in.EndsAt)
				} else {
					_, err = tx.Exec(ctx, `
insert into channel_message (channel_id, source, kind, thread, fingerprint, status, severity, title, body, labels, links, starts_at, ends_at)
values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::jsonb,$11::jsonb,$12,$13)`,
						ch, in.Source, in.Kind, in.Thread, in.Fingerprint, in.Status, in.Severity, in.Title, in.Body, string(labels), string(links), in.StartsAt, in.EndsAt)
				}
				if err != nil { // 그사이 채널이 지워졌어도 실패로 돌려준다. 보낸 쪽이 다시 보내면 새 조건으로 나뉜다.
					return fmt.Errorf("채널 기록 저장: %w", err)
				}
				n++
			}
		}
		return nil
	})
	return n, err
}

// answerLabels 는 답 글의 라벨에 챗봇이 부른 도구 이름을 `tools` 로 더한다 (부른 차례, 같은 이름은 한 번, 막힌 것 뺌).
// 화면이 답 아래 "조회: …" 로 보인다. 인자와 결과는 넣지 않는다: 그것은 감사 기록(최고 관리자)에만 있다.
func answerLabels(in map[string]string, run *Run) map[string]string {
	if run == nil || len(run.Tools) == 0 {
		return in
	}
	seen := map[string]bool{}
	var names []string
	for _, t := range run.Tools {
		if t.Status == "denied" || t.Tool == "" || seen[t.Tool] {
			continue
		}
		seen[t.Tool] = true
		names = append(names, t.Tool)
	}
	if len(names) == 0 {
		return in
	}
	out := make(map[string]string, len(in)+1)
	for k, v := range in {
		out[k] = v
	}
	out["tools"] = strings.Join(names, ",")
	return out
}

// reply 는 답을 질문의 채널·스레드에 넣는다. 그 질문이 없으면(지워짐, 보관 기간 지남) 넣지 않는다.
func reply(ctx context.Context, tx pgx.Tx, in Incoming) (bool, error) {
	var ch *string
	var thread string
	err := tx.QueryRow(ctx, `select channel_id::text, thread from channel_message where id = $1 and kind = 'question'`, in.ReplyTo).Scan(&ch, &thread)
	if errors.Is(err, pgx.ErrNoRows) {
		return false, nil
	}
	if err != nil {
		return false, fmt.Errorf("질문 조회: %w", err)
	}
	labels, _ := json.Marshal(answerLabels(in.Labels, in.Run))
	links, _ := json.Marshal(in.Links)
	if in.Links == nil {
		links = []byte("[]")
	}
	_, err = tx.Exec(ctx, `
insert into channel_message (channel_id, source, kind, thread, fingerprint, severity, title, body, labels, links)
values ($1,$2,'answer',$3,$4,$5,$6,$7,$8::jsonb,$9::jsonb)
on conflict (coalesce(channel_id, '00000000-0000-0000-0000-000000000000'::uuid), fingerprint) where kind = 'answer' and fingerprint <> ''
do update set severity = excluded.severity, title = excluded.title, body = excluded.body, labels = excluded.labels,
  links = excluded.links, updated_at = now()`,
		ch, in.Source, thread, in.Fingerprint, in.Severity, in.Title, in.Body, string(labels), string(links))
	if err != nil {
		return false, fmt.Errorf("답 저장: %w", err)
	}
	if in.Run != nil {
		if err := auditRun(ctx, tx, in.ReplyTo, ch, in.Run); err != nil {
			return false, err
		}
	}
	return true, nil
}

// ── 묻기 ─────────────────────────────────────────────────────────────────────

// Ask 는 채널에서 챗봇에게 묻는다 (channel.ask, "기타 알림" 은 최고 관리자). 질문 글까지 감사 기록에 남는다.
// thread 가 있으면 그 질문에 이어서 묻는다 (같은 채널의 첫 질문 ID). 질문 ID 를 돌려준다.
// About 은 질문할 때 보고 있던 리소스와 시각이다. 챗봇에 맥락으로 넘기고, 화면은 질문에서 그 리소스로 돌아가는 링크를 단다.
// 이름은 질문 글에 직접 적을 수 있는 것과 같아 새 권한이 아니다. 링크를 열 때 탐색기가 볼 권한을 다시 확인한다.
type About struct {
	UID       string `json:"uid"`
	Kind      string `json:"kind"`
	Namespace string `json:"namespace"`
	Name      string `json:"name"`
	At        string `json:"at,omitempty"` // 과거 시점을 보고 있었으면 그 시각 (RFC3339)
}

var (
	aboutUID  = regexp.MustCompile(`^[0-9a-f-]{36}$`)
	aboutKind = regexp.MustCompile(`^[A-Za-z][A-Za-z0-9]{0,62}$`)
	aboutName = regexp.MustCompile(`^[a-z0-9]([a-z0-9.:-]{0,251}[a-z0-9])?$`)
)

// labels 는 질문 글의 labels 열에 넣는 모양이다 (about_ 로 시작한다).
func (a *About) labels() (map[string]string, error) {
	if a == nil {
		return map[string]string{}, nil
	}
	if !aboutUID.MatchString(a.UID) || !aboutKind.MatchString(a.Kind) || !aboutName.MatchString(a.Name) || (a.Namespace != "" && !aboutName.MatchString(a.Namespace)) {
		return nil, access.ErrInvalid
	}
	out := map[string]string{"about_uid": a.UID, "about_kind": a.Kind, "about_namespace": a.Namespace, "about_name": a.Name}
	if a.At != "" {
		t, err := time.Parse(time.RFC3339, a.At)
		if err != nil {
			return nil, access.ErrInvalid
		}
		out["about_at"] = t.UTC().Format(time.RFC3339)
	}
	return out, nil
}

func (s *Store) Ask(ctx context.Context, who Actor, channel, thread, text string, about *About) (int64, error) {
	return s.AskHeld(ctx, who, channel, thread, text, about, nil)
}

// AskHeld 는 Ask 와 같고, outside(질문에 나온 채널 밖 네임스페이스)가 있으면 챗봇에 넘기지 않고 묻는 사람의 확인을 기다린다 (status confirm).
func (s *Store) AskHeld(ctx context.Context, who Actor, channel, thread, text string, about *About, outside []string) (int64, error) {
	text = strings.TrimSpace(text)
	labels, err := about.labels()
	if err != nil {
		return 0, err
	}
	status := "asked"
	if len(outside) > 0 {
		if labels == nil {
			labels = map[string]string{}
		}
		labels["outside"], status = strings.Join(outside, ","), "confirm"
	}
	labelsJSON, _ := json.Marshal(labels)
	c := change{action: "channel.ask", target: channel, detail: map[string]any{"thread": thread, "text": clip(text, askMax*4), "about": labels}}
	id, err := s.changeAccess(ctx, who, c, func(tx pgx.Tx, st *access.State) (string, error) {
		if !access.Catalog[access.ChannelAsk].Ready {
			return "", access.ErrDenied
		}
		if n := utf8.RuneCountInString(text); n == 0 || n > askMax || len(thread) > 20 {
			return "", access.ErrInvalid
		}
		var ch *string
		if channel == UnsortedChannel {
			if !st.Root(who.ID) {
				return "", access.ErrNotFound
			}
		} else {
			if _, err := channelUnit(ctx, tx, st, who.ID, channel, access.ChannelAsk); err != nil {
				return "", err
			}
			ch = &channel
		}
		if thread != "" {
			var ok bool
			err := tx.QueryRow(ctx, `
select exists (select 1 from channel_message where id::text = $1 and thread = $1 and kind = 'question' and channel_id is not distinct from $2::uuid)`,
				thread, ch).Scan(&ok)
			if err != nil {
				return "", fmt.Errorf("스레드 조회: %w", err)
			}
			if ok && ch != nil {
				ok, err = mayRead(ctx, tx, st, who.ID, access.ChannelAsk, channel, `m.id::text = $3`, thread)
				if err != nil {
					return "", err
				}
			}
			if !ok {
				return "", access.ErrInvalid
			}
		}
		var recent int
		if err := tx.QueryRow(ctx, `select count(*) from channel_message where kind = 'question' and author = $1 and created_at > now() - interval '1 minute'`,
			who.ID).Scan(&recent); err != nil {
			return "", fmt.Errorf("질문 수 조회: %w", err)
		}
		if recent >= askPerMinute {
			return "", ErrTooMany
		}
		var id int64
		err := tx.QueryRow(ctx, `
insert into channel_message (channel_id, source, kind, thread, status, title, body, author, labels)
values ($1, 'kubescope', 'question', $2, $7, $3, $4, $5, $6::jsonb) returning id`,
			ch, thread, clip(strings.Join(strings.Fields(text), " "), 120), text, who.ID, string(labelsJSON), status).Scan(&id)
		if err != nil {
			return "", fmt.Errorf("질문 저장: %w", err)
		}
		c.detail["question"] = id // 감사 기록에서 답(chatbot.answer)과 챗봇이 부른 도구(chatbot:question/<id>)를 잇는다
		if thread == "" {
			if _, err := tx.Exec(ctx, `update channel_message set thread = id::text where id = $1`, id); err != nil {
				return "", fmt.Errorf("질문 저장: %w", err)
			}
		}
		return strconv.FormatInt(id, 10), nil
	})
	if err != nil {
		return 0, err
	}
	return strconv.ParseInt(id, 10, 64)
}

// Question 은 챗봇이 가져가는 질문이다.
type Question struct {
	ID      int64  `json:"id"`
	Channel string `json:"channel"` // 비면 "기타 알림"
	Thread  string `json:"thread"`
	Text    string `json:"text"`
	User    string `json:"user"`
	// Namespace 가 있으면 질문방의 질문이다: 챗봇은 이 네임스페이스 안만 본다.
	Namespace string `json:"namespace,omitempty"`
	// Token 은 챗봇이 이 질문에 답하는 동안 KubeScope 를 읽는 토큰 (묻는 사람의 권한, 15분), Scope 는 다른 도구에서 지킬 범위.
	// 만들지 못하면 Token 은 비고 Scope 는 빈 범위다 (챗봇은 아무것도 조회하지 않는다).
	Token string      `json:"token,omitempty"`
	Scope *AgentScope `json:"scope,omitempty"`
	// Wide 는 묻는 사람이 채널 밖까지 자기 권한으로 보라고 고른 질문이다 (네임스페이스에 묶인 채널에서만 뜻이 있다).
	Wide bool `json:"-"`
	// History 는 이 질문 앞의 같은 스레드 글이다 (알림, 챗봇 답, 앞 질문). 챗봇이 "그거", "그 파드" 를 여기서 찾는다.
	// 사람은 "사람", 나머지는 "봇" 으로만 적는다. 스레드의 첫 질문이면 비어 있다.
	History string `json:"history,omitempty"`
}

// 챗봇에 넘기는 스레드 앞 글의 상한 (chat-gateway 의 Slack 앞 글과 같다)
const (
	historyMax   = 8000
	historyOne   = 1500
	historyLimit = 30
)

type historyRow struct{ kind, title, body string }

// threadHistory 는 스레드의 앞 글(오래된 순)을 "봇: …" / "사람: …" 줄로 만든다. 넘치면 첫 글과 마지막 글들을 남긴다.
func threadHistory(rows []historyRow) string {
	lines := make([]string, 0, len(rows))
	for _, r := range rows {
		who := "봇"
		if r.kind == "question" {
			who = "사람"
		}
		// 알림·챗봇 글은 제목과 본문, 질문은 본문(제목은 본문을 줄인 것)
		src := []string{r.title, r.body}
		if r.kind == "question" && strings.TrimSpace(r.body) != "" {
			src = []string{r.body}
		}
		var parts []string
		for _, t := range src {
			if t = strings.Join(strings.Fields(t), " "); t != "" {
				parts = append(parts, t)
			}
		}
		text := strings.Join(parts, " / ")
		if text == "" {
			continue
		}
		lines = append(lines, who+": "+clip(text, historyOne))
	}
	if len(lines) == 0 {
		return ""
	}
	all := strings.Join(lines, "\n")
	if utf8.RuneCountInString(all) <= historyMax {
		return all
	}
	first := clip(lines[0], historyMax/3)
	budget := historyMax - utf8.RuneCountInString(first) - 20
	var tail []string
	for i := len(lines) - 1; i >= 1; i-- {
		n := utf8.RuneCountInString(lines[i]) + 1
		if n > budget {
			break
		}
		budget -= n
		tail = append([]string{lines[i]}, tail...)
	}
	out := []string{first}
	if skipped := len(lines) - 1 - len(tail); skipped > 0 {
		out = append(out, fmt.Sprintf("(중간 글 %d개 생략)", skipped))
	}
	return strings.Join(append(out, tail...), "\n")
}

// questionHistory 는 질문 앞의 같은 스레드 글을 읽는다. 스레드의 뿌리 글(id = thread)과 그 답글들.
func (s *Store) questionHistory(ctx context.Context, q Question) (string, error) {
	if q.Thread == "" || q.Thread == strconv.FormatInt(q.ID, 10) {
		return "", nil
	}
	rows, err := s.pool.Query(ctx, `
select kind, title, body from (
  select id, kind, title, body from channel_message
  where (id::text = $1 or thread = $1) and id < $2 and coalesce(channel_id::text, '') = $3
  order by id desc limit $4) t order by id`, q.Thread, q.ID, q.Channel, historyLimit)
	if err != nil {
		return "", err
	}
	got, err := pgx.CollectRows(rows, func(r pgx.CollectableRow) (historyRow, error) {
		var h historyRow
		err := r.Scan(&h.kind, &h.title, &h.body)
		return h, err
	})
	if err != nil {
		return "", err
	}
	return threadHistory(got), nil
}

// TakeQuestions 는 아직 가져가지 않은 질문을 가져간다고 표시하고 돌려준다. 채널에 묶이지 않은 받는 토큰만 (최고 관리자가 만든 것).
// 한 번 가져간 질문은 다시 주지 않는다. askPickup 보다 오래된 질문은 넘기지 않는다 (화면에 "받지 못함" 으로 보인다).
func (s *Store) TakeQuestions(ctx context.Context, h Hook, limit int) ([]Question, error) {
	if h.Channel != "" {
		return nil, access.ErrDenied
	}
	// 챗봇이 살아 있다는 표시. 길게 기다리는 동안 여러 번 불리므로 30초에 한 번만 쓴다
	if _, err := s.pool.Exec(ctx, `update channel_hook set polled_at = now()
where id::text = $1 and (polled_at is null or polled_at < now() - interval '30 seconds')`, h.ID); err != nil {
		return nil, fmt.Errorf("챗봇 시각 기록: %w", err)
	}
	rows, err := s.pool.Query(ctx, `
with taken as (
  update channel_message set status = 'taken', updated_at = now() where id in (
    select id from channel_message where kind = 'question' and status = 'asked'
      and coalesce((labels->>'scope_at')::timestamptz, created_at) > $1
    order by id limit $2 for update skip locked)
  returning id, channel_id, thread, body, author, labels)
select t.id, coalesce(t.channel_id::text, ''), t.thread, t.body, t.author, t.labels, coalesce(c.room->>'namespace', '')
from taken t left join channel c on c.id = t.channel_id order by t.id`, time.Now().Add(-askPickup), limit)
	if err != nil {
		return nil, fmt.Errorf("질문 가져가기: %w", err)
	}
	out, err := pgx.CollectRows(rows, func(r pgx.CollectableRow) (Question, error) {
		var q Question
		var labels map[string]string
		if err := r.Scan(&q.ID, &q.Channel, &q.Thread, &q.Text, &q.User, &labels, &q.Namespace); err != nil {
			return q, err
		}
		q.Text = withAbout(q.Text, labels)
		q.Wide = labels["scope"] == "mine"
		return q, nil
	})
	if err != nil {
		return nil, fmt.Errorf("질문 가져가기: %w", err)
	}
	// 앞 글을 읽지 못해도 질문은 넘긴다 (챗봇이 앞 글 없이 답한다)
	for i := range out {
		if h, err := s.questionHistory(ctx, out[i]); err == nil {
			out[i].History = h
		}
	}
	return out, nil
}

type route struct {
	ChannelRoute
	channel, source string
}

func (s *Store) routes(ctx context.Context) ([]route, error) {
	rows, err := s.pool.Query(ctx, `select channel_id::text, source, matchers from channel_route`)
	if err != nil {
		return nil, fmt.Errorf("연결 조건 조회: %w", err)
	}
	defer rows.Close()
	var out []route
	for rows.Next() {
		var r route
		var raw []byte
		if err := rows.Scan(&r.channel, &r.source, &raw); err != nil {
			return nil, fmt.Errorf("연결 조건 조회: %w", err)
		}
		if json.Unmarshal(raw, &r.Matchers) != nil {
			continue
		}
		r.Source = r.source
		if checkRoutes([]ChannelRoute{r.ChannelRoute}) != nil {
			continue // 저장된 조건이 지금 규칙에 맞지 않으면 쓰지 않는다
		}
		out = append(out, r)
	}
	return out, rows.Err()
}

// ── 보기 ─────────────────────────────────────────────────────────────────────

// UnsortedChannel 은 어느 연결 조건에도 맞지 않은 글을 모은 자리의 ID 다 (최고 관리자만).
const UnsortedChannel = "unsorted"

// Channels 는 who 가 볼 수 있는 채널이다. 최고 관리자에게는 맨 끝에 "기타 알림" 이 붙는다.
func (s *Store) Channels(ctx context.Context, who Actor) ([]Channel, error) {
	st, err := s.LoadAccess(ctx)
	if err != nil {
		return nil, err
	}
	owners := map[string]string{}
	var owner string
	seen := viewOf(st, who.ID, access.ChannelView)
	rows, err := s.pool.Query(ctx, `
select c.id::text, coalesce(c.unit_id::text, ''), coalesce(c.owner_id::text, ''), c.room, c.name, c.description,
  coalesce((select jsonb_agg(jsonb_build_object('source', r.source, 'matchers', r.matchers) order by r.id) from channel_route r where r.channel_id = c.id), '[]'),
  (select count(*) from channel_message m where m.channel_id = c.id and m.id > coalesce((select last_id from channel_read x where x.channel_id = c.id and x.user_id::text = $1), 0) and `+seen.sql("$2", "$1")+`),
  (select count(*) from channel_message m where m.channel_id = c.id and m.kind = 'alert' and m.status = 'firing' and `+seen.sql("$2", "$1")+`)
from channel c order by c.name`, who.ID, seen.arg())
	if err != nil {
		return nil, fmt.Errorf("채널 조회: %w", err)
	}
	all, err := pgx.CollectRows(rows, func(r pgx.CollectableRow) (Channel, error) {
		var c Channel
		var routes, room []byte
		if err := r.Scan(&c.ID, &c.Unit, &owner, &room, &c.Name, &c.Description, &routes, &c.Unread, &c.Firing); err != nil {
			return c, err
		}
		_ = json.Unmarshal(routes, &c.Routes)
		if owner != "" {
			c.Room = &RoomTarget{}
			_ = json.Unmarshal(room, c.Room)
			owners[c.ID] = owner
		}
		return c, nil
	})
	if err != nil {
		return nil, fmt.Errorf("채널 조회: %w", err)
	}
	out := []Channel{}
	for _, c := range all {
		if c.Room != nil { // 질문방은 주인에게만
			if owners[c.ID] == who.ID {
				c.CanAsk, c.Routes = mayAsk(st, who.ID), nil
				out = append(out, c)
			}
			continue
		}
		alerts := st.Alerts(who.ID, access.ChannelView, c.ID)
		if len(alerts) == 0 {
			continue
		}
		if !alerts[0].All() {
			c.Alerts = alerts
		}
		can := func(p access.Permission) bool { return len(st.Alerts(who.ID, p, c.ID)) > 0 && access.Catalog[p].Ready }
		c.CanManage, c.CanEdit, c.CanHook = can(access.ChannelManage), can(access.ChannelEdit), can(access.ChannelHook)
		c.CanAsk, c.CanAct = can(access.ChannelAsk), can(access.ChannelAct)
		if !c.CanEdit {
			c.Routes = nil // 연결 조건은 바꿀 수 있는 사람만
		}
		out = append(out, c)
	}
	if st.Root(who.ID) {
		var c Channel
		c.ID, c.Name, c.CanManage, c.CanEdit, c.CanHook = UnsortedChannel, "기타 알림", true, true, true
		c.CanAsk = access.Catalog[access.ChannelAsk].Ready
		c.CanAct = access.Catalog[access.ChannelAct].Ready
		c.Description = "어느 채널의 연결 조건에도 맞지 않은 알림입니다. 최고 관리자만 봅니다."
		if err := s.pool.QueryRow(ctx, `
select count(*) filter (where id > coalesce((select last_id from channel_unsorted_read where user_id::text = $1), 0)),
  count(*) filter (where kind = 'alert' and status = 'firing')
from channel_message where channel_id is null`, who.ID).Scan(&c.Unread, &c.Firing); err != nil {
			return nil, fmt.Errorf("채널 조회: %w", err)
		}
		out = append(out, c)
	}
	return out, nil
}

// Message 는 채널 기록 하나다.
type Message struct {
	ID          int64  `json:"id"`
	Source      string `json:"source"`
	Kind        string `json:"kind"`
	Thread      string `json:"thread,omitempty"`
	Fingerprint string `json:"fingerprint,omitempty"`
	// Parent 는 챗봇 글의 스레드 답글일 때 위 글의 fingerprint 다
	Parent     string            `json:"parent,omitempty"`
	Status     string            `json:"status,omitempty"`
	Severity   string            `json:"severity,omitempty"`
	Title      string            `json:"title"`
	Body       string            `json:"body,omitempty"`
	Labels     map[string]string `json:"labels"`
	Links      []Link            `json:"links"`
	Author     string            `json:"author,omitempty"`
	AuthorName string            `json:"authorName,omitempty"`
	Actions    []BotAction       `json:"actions"`
	// Acting 은 이 글의 버튼을 누른 뒤 아직 카드가 바뀌지 않은 것 (가장 최근 하나)
	Acting    *Acting    `json:"acting,omitempty"`
	StartsAt  *time.Time `json:"startsAt,omitempty"`
	EndsAt    *time.Time `json:"endsAt,omitempty"`
	CreatedAt time.Time  `json:"createdAt"`
	UpdatedAt time.Time  `json:"updatedAt"`
}

// messageCols 를 쓰는 조회는 channel_message 를 m 으로 부른다.
const messageCols = `id, source, kind, thread, fingerprint, status, severity, title, body, labels, links, author,
  coalesce((select u.name from access_user u where u.id::text = m.author), ''), actions,
  (select jsonb_build_object('action', a.action_id, 'by', coalesce(u.name, ''), 'status', a.status, 'at', a.created_at)
   from channel_action a left join access_user u on u.id = a.user_id
   where a.message_id = m.id and a.created_at > m.updated_at order by a.id desc limit 1),
  starts_at, ends_at, created_at, updated_at, parent`

func scanMessage(r pgx.Row, more ...any) (Message, error) {
	var m Message
	var labels, links, actions, acting []byte
	err := r.Scan(append([]any{&m.ID, &m.Source, &m.Kind, &m.Thread, &m.Fingerprint, &m.Status, &m.Severity, &m.Title, &m.Body, &labels, &links,
		&m.Author, &m.AuthorName, &actions, &acting, &m.StartsAt, &m.EndsAt, &m.CreatedAt, &m.UpdatedAt, &m.Parent}, more...)...)
	_ = json.Unmarshal(labels, &m.Labels)
	_ = json.Unmarshal(links, &m.Links)
	if m.Links == nil {
		m.Links = []Link{}
	}
	_ = json.Unmarshal(actions, &m.Actions)
	if m.Actions == nil {
		m.Actions = []BotAction{}
	}
	if len(acting) > 0 {
		m.Acting = &Acting{}
		_ = json.Unmarshal(acting, m.Acting)
	}
	return m, err
}

// Messages 는 채널 기록을 최근 것부터 준다. before 가 0 이 아니면 그 ID 보다 앞의 것. firing 이면 발생 중인 알림만.
func (s *Store) Messages(ctx context.Context, who Actor, channel string, before int64, limit int, firing bool) ([]Message, error) {
	st, err := s.LoadAccess(ctx)
	if err != nil {
		return nil, err
	}
	cond := `channel_id is null`
	args := []any{}
	if channel == UnsortedChannel {
		if !st.Root(who.ID) {
			return nil, access.ErrNotFound
		}
	} else {
		if _, err := channelUnit(ctx, s.pool, st, who.ID, channel, access.ChannelView); err != nil {
			return nil, err
		}
		seen := viewOf(st, who.ID, access.ChannelView)
		cond = `channel_id::text = $1 and ` + seen.sql("$2", "$3")
		args = append(args, channel, seen.arg(), who.ID)
	}
	if before > 0 {
		args = append(args, before)
		cond += fmt.Sprintf(` and id < $%d`, len(args))
	}
	if firing {
		cond += ` and kind = 'alert' and status = 'firing'`
	}
	args = append(args, limit)
	rows, err := s.pool.Query(ctx, `
select `+messageCols+`
from channel_message m where `+cond+fmt.Sprintf(` order by id desc limit $%d`, len(args)), args...)
	if err != nil {
		return nil, fmt.Errorf("채널 기록 조회: %w", err)
	}
	out, err := pgx.CollectRows(rows, func(r pgx.CollectableRow) (Message, error) { return scanMessage(r) })
	if err != nil {
		return nil, fmt.Errorf("채널 기록 조회: %w", err)
	}
	return out, nil
}

// MarkRead 는 채널을 lastID 까지 읽었다고 적는다. 앞으로만 간다.
func (s *Store) MarkRead(ctx context.Context, who Actor, channel string, lastID int64) error {
	st, err := s.LoadAccess(ctx)
	if err != nil {
		return err
	}
	if channel == UnsortedChannel {
		if !st.Root(who.ID) {
			return access.ErrNotFound
		}
		_, err = s.pool.Exec(ctx, `
insert into channel_unsorted_read (user_id, last_id) values ($1, $2)
on conflict (user_id) do update set last_id = greatest(channel_unsorted_read.last_id, excluded.last_id)`, who.ID, lastID)
		if err != nil {
			return fmt.Errorf("읽음 저장: %w", err)
		}
		return nil
	}
	if _, err := channelUnit(ctx, s.pool, st, who.ID, channel, access.ChannelView); err != nil {
		return err
	}
	_, err = s.pool.Exec(ctx, `
insert into channel_read (user_id, channel_id, last_id) values ($1, $2, $3)
on conflict (user_id, channel_id) do update set last_id = greatest(channel_read.last_id, excluded.last_id)`, who.ID, channel, lastID)
	if err != nil {
		return fmt.Errorf("읽음 저장: %w", err)
	}
	return nil
}

// PurgeChannels 는 보관 기간이 지난 기록과, 채널마다 최대 수를 넘는 오래된 기록을 지운다.
// 발생 중인 알림은 오래돼도 남긴다.
func (s *Store) PurgeChannels(ctx context.Context, now time.Time) (int64, error) {
	tag, err := s.pool.Exec(ctx, `
delete from channel_message m where (m.updated_at < $1 and not (m.kind = 'alert' and m.status = 'firing'))
  or m.id in (select id from (select id, row_number() over (partition by channel_id order by id desc) n from channel_message) x where x.n > $2)`,
		now.Add(-ChannelKeep), channelMessageMax)
	if err != nil {
		return 0, fmt.Errorf("채널 기록 정리: %w", err)
	}
	if _, err := s.pool.Exec(ctx, `delete from api_token where (question is not null or chat_actor is not null) and expires_at < $1`, now); err != nil {
		return 0, fmt.Errorf("질문 토큰 정리: %w", err)
	}
	if _, err := s.pool.Exec(ctx, `delete from fix_proposal where updated_at < $1`, now.Add(-ChannelKeep)); err != nil {
		return 0, fmt.Errorf("수정안 정리: %w", err)
	}
	if _, err := s.pool.Exec(ctx, `delete from chat_link_code where expires_at < $1`, now); err != nil {
		return 0, fmt.Errorf("계정 연결 링크 정리: %w", err)
	}
	return tag.RowsAffected(), nil
}

// AlertGoneWait 는 대상이 지워진 알림을 끝내기 전에 기다리는 시간이다. 그사이 해소가 오면 그것을 따른다.
const AlertGoneWait = 10 * time.Minute

// EndAlerts 는 해소를 받지 못한 채 "발생 중" 으로 남은 Alertmanager 알림을 끝낸다. 다른 알림에 눌린 동안 멈췄거나
// 라우팅이 바뀌었거나 Alertmanager 가 다시 시작하면 해소가 오지 않는다. 끝낸 까닭은 라벨 ended_by 에 적는다.
//   - target_gone: 라벨이 가리키는 리소스(cluster 의 것)가 지워졌고 같은 이름의 것도 없다
//   - silent: silent 동안 다시 오지 않았다 (Alertmanager 는 이어지는 알림을 repeat_interval 마다 다시 보낸다). 0 이면 보지 않는다
//
// 아직 이어지는 알림이면 다음에 올 때 다시 발생 중이 된다.
func (s *Store) EndAlerts(ctx context.Context, cluster string, now time.Time, silent time.Duration) (int64, error) {
	tag, err := s.pool.Exec(ctx, `
with firing as (
  select id, updated_at, case when jsonb_typeof(labels) = 'object' then labels else '{}'::jsonb end as labels
    from channel_message where source = 'alertmanager' and kind = 'alert' and status = 'firing' and updated_at < $2::timestamptz - $3::interval
), target as (
  select f.id, r.uid, c.deleted and c.observed_at < $2::timestamptz - $3::interval as deleted, r.kind, r.name
    from firing f
    cross join lateral (values ('Pod', f.labels->>'pod'), ('Deployment', f.labels->>'deployment'), ('StatefulSet', f.labels->>'statefulset'),
      ('DaemonSet', f.labels->>'daemonset'), ('Job', f.labels->>'job_name'), ('CronJob', f.labels->>'cronjob')) t(kind, name)
    join lateral (select distinct o.uid, o.kind, o.name from resource_observation o
      where o.cluster_id = $1 and o.kind = t.kind and o.namespace = f.labels->>'namespace' and o.name = t.name) r on true
    join resource_latest c on c.cluster_id = $1 and c.uid = r.uid
   where coalesce(t.name, '') <> '' and coalesce(f.labels->>'cluster', $1) = $1
), gone as (
  select distinct id from (select id from target group by id, kind, name having bool_and(deleted)) x
), done as (
  select f.id, f.labels, case when g.id is not null then 'target_gone' else 'silent' end as why
    from firing f left join gone g on g.id = f.id
   where g.id is not null or ($4::interval > interval '0' and f.updated_at < $2::timestamptz - $4::interval)
)
update channel_message m set status = 'resolved', ends_at = $2, updated_at = $2, labels = d.labels || jsonb_build_object('ended_by', d.why)
  from done d where m.id = d.id and m.status = 'firing'`, cluster, now, AlertGoneWait, silent)
	if err != nil {
		return 0, fmt.Errorf("멈춘 알림 끝내기: %w", err)
	}
	return tag.RowsAffected(), nil
}

// withAbout 은 챗봇에 넘기는 질문 앞에 보고 있던 리소스와 시각을 붙인다. 값은 Ask 에서 모양을 확인한 것뿐이다.
func withAbout(text string, l map[string]string) string {
	if l["about_uid"] == "" {
		return text
	}
	what := l["about_kind"] + " " + l["about_name"]
	if l["about_namespace"] != "" {
		what = l["about_kind"] + " " + l["about_namespace"] + "/" + l["about_name"]
	}
	when := "지금"
	if l["about_at"] != "" {
		when = l["about_at"] + " 시점"
	}
	return "[KubeScope 에서 보던 것: " + what + " (uid " + l["about_uid"] + "), " + when + "]\n" + text
}

// ── 채널 질문의 조회 범위 ─────────────────────────────────────────────────────

// ChannelNamespaces 는 채널이 받는 알림의 네임스페이스다. 연결 조건마다 namespace 라벨을 = 나 =~ 로 정했으면
// names(클러스터의 네임스페이스) 가운데 그 조건에 맞는 것을 모은다. 조건 하나라도 네임스페이스를 정하지 않았으면
// (모든 네임스페이스의 알림을 받는다) 묶이지 않은 채널이다 (bound=false).
func ChannelNamespaces(routes []ChannelRoute, names []string) (list []string, bound bool) {
	if len(routes) == 0 {
		return nil, false
	}
	list = []string{}
	for _, r := range routes {
		var only []Matcher
		positive := false
		for _, m := range r.Matchers {
			if m.Label != "namespace" {
				continue
			}
			if m.compile() != nil {
				return nil, false
			}
			only = append(only, m)
			positive = positive || m.Op == "=" || m.Op == "=~"
		}
		if !positive {
			return nil, false
		}
		for _, ns := range names {
			ok := true
			for i := range only {
				ok = ok && only[i].matches(map[string]string{"namespace": ns})
			}
			if ok && !slices.Contains(list, ns) {
				list = append(list, ns)
			}
		}
	}
	slices.Sort(list)
	return list, true
}

// ChannelRoutesOf 는 채널의 연결 조건이다 (권한을 보지 않는다: 챗봇에 넘길 질문의 범위를 정할 때만 쓴다). 질문방이나 없는 채널이면 빈 목록.
func (s *Store) ChannelRoutesOf(ctx context.Context, channel string) ([]ChannelRoute, error) {
	rows, err := s.pool.Query(ctx, `select r.source, r.matchers from channel_route r join channel c on c.id = r.channel_id
where c.id::text = $1 and c.room is null order by r.id`, channel)
	if err != nil {
		return nil, fmt.Errorf("채널 연결 조건: %w", err)
	}
	out, err := pgx.CollectRows(rows, func(r pgx.CollectableRow) (ChannelRoute, error) {
		var cr ChannelRoute
		err := r.Scan(&cr.Source, &cr.Matchers)
		return cr, err
	})
	if err != nil {
		return nil, fmt.Errorf("채널 연결 조건: %w", err)
	}
	return out, nil
}

// WidenQuestion 은 확인을 기다리는 질문(채널 밖 네임스페이스가 나온 질문)을 챗봇에 넘긴다. 묻는 사람만, 질문하고 askPickup 안에.
// wide 면 그 질문 하나만 묻는 사람의 권한 전체로, 아니면 채널 범위로 답하게 한다.
func (s *Store) WidenQuestion(ctx context.Context, who Actor, channel string, id int64, wide bool) error {
	scope, action := "channel", "channel.ask.narrow"
	if wide {
		scope, action = "mine", "channel.ask.widen"
	}
	return pgx.BeginFunc(ctx, s.pool, func(tx pgx.Tx) error {
		var outside string
		err := tx.QueryRow(ctx, `
update channel_message set status = 'asked', updated_at = now(),
  labels = coalesce(labels, '{}'::jsonb) || jsonb_build_object('scope', $4::text, 'scope_at', now()::text)
where id = $1 and channel_id::text = $2 and kind = 'question' and status = 'confirm' and author = $3 and created_at > $5
returning coalesce(labels->>'outside', '')`, id, channel, who.ID, scope, time.Now().Add(-askPickup)).Scan(&outside)
		if errors.Is(err, pgx.ErrNoRows) {
			return ErrNotFound
		}
		if err != nil {
			return fmt.Errorf("질문 범위 정하기: %w", err)
		}
		return audit(ctx, tx, who, change{action: action, target: channel, detail: map[string]any{"question": id, "outside": SplitNamespaces(outside)}}, "allowed")
	})
}

// BotState 는 챗봇(질문을 가져가는 쪽)의 연결 상태다.
type BotState struct {
	// Configured 는 질문을 가져갈 수 있는 토큰(채널에 묶이지 않은 것)이 있는지다.
	Configured bool `json:"configured"`
	// SeenAt 은 챗봇이 질문을 가져간 마지막 시각이다.
	SeenAt *time.Time `json:"seenAt"`
	// Online 은 SeenAt 이 BotFresh 안인지다 (챗봇은 20초씩 기다리며 계속 묻는다).
	Online bool `json:"online"`
}

// BotFresh 안에 질문을 가져갔으면 챗봇이 연결돼 있다고 본다.
const BotFresh = 3 * time.Minute

func (s *Store) BotState(ctx context.Context) (BotState, error) {
	var st BotState
	var n int
	err := s.pool.QueryRow(ctx, `select count(*), max(polled_at) from channel_hook
where channel_id is null and expires_at > now()`).Scan(&n, &st.SeenAt)
	if err != nil {
		return st, fmt.Errorf("챗봇 상태: %w", err)
	}
	st.Configured = n > 0
	st.Online = st.SeenAt != nil && time.Since(*st.SeenAt) < BotFresh
	return st, nil
}
