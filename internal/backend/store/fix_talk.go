package store

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"regexp"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/jackc/pgx/v5"

	"github.com/world-to-code/kube-scope/internal/backend/access"
)

// 초안 논의: PR 을 올리기 전 수정안에 사람을 초대해 줄마다 의견을 나누고, 고른 댓글로 챗봇이 다시 쓰게 한다.
//
// 초대는 그 수정안 하나를 보는 것만 준다. 채널·네임스페이스·클러스터 권한은 생기지 않고, 버튼도 누르지 못한다.
// 초대·빼기·다시 쓰기는 그 채널의 챗봇 조치 승인(channel.act)이 있는 사람이 한다. PR 을 올린 뒤의 논의는 GitHub 로 모은다.

// FixRewriteAction 은 댓글로 다시 쓰기 버튼이다. 챗봇이 지금 다시 쓸 수 있을 때 수정안의 버튼으로 보낸다.
const FixRewriteAction = "act_fix_revise"

const (
	fixMembersMax   = 30
	fixCommentsMax  = 200
	fixCommentRunes = 2000
	rewritePickMax  = 20
	rewriteBytesMax = 12 << 10
	peopleMax       = 10
)

// ErrDraftChanged 는 보던 초안이 그 사이 바뀌었다는 뜻이다.
var ErrDraftChanged = errors.New("draft changed")

// ErrPickChanged 는 고른 댓글이 그 사이 해결됐거나 지워졌다는 뜻이다.
var ErrPickChanged = errors.New("picked comments changed")

// ErrPickTooLong 은 고른 댓글이 한 번에 넘길 수 있는 길이를 넘었다는 뜻이다.
var ErrPickTooLong = errors.New("picked comments too long")

// ErrTalkClosed 는 PR 을 올렸거나 끝나서 초안 논의가 닫혔다는 뜻이다.
var ErrTalkClosed = errors.New("talk closed")

// FixRewrite 는 댓글로 다시 쓴 결과다. Round 는 몇 번째 다시 쓰기인지.
type FixRewrite struct {
	Round   int               `json:"round"`
	Replies []FixRewriteReply `json:"replies"`
}

// FixRewriteReply 는 댓글 하나에 대한 챗봇의 답이다.
type FixRewriteReply struct {
	Comment int64  `json:"comment"`
	Done    bool   `json:"done"`
	Text    string `json:"text"`
}

func (r *FixRewrite) clean() *FixRewrite {
	if r == nil || r.Round < 1 || r.Round > 100 {
		return nil
	}
	out := FixRewrite{Round: r.Round}
	for _, x := range r.Replies {
		if len(out.Replies) < rewritePickMax && x.Comment > 0 {
			out.Replies = append(out.Replies, FixRewriteReply{Comment: x.Comment, Done: x.Done, Text: clipRunes(x.Text, 500)})
		}
	}
	return &out
}

// saveRewrite 는 챗봇의 답을 댓글에 적는다. 반영한 댓글은 해결로 둔다.
// 수정안은 상태마다 통째로 다시 오므로 같은 번째는 한 번만 적는다 (그 사이 사람이 다시 연 것을 덮지 않게).
func saveRewrite(ctx context.Context, tx pgx.Tx, fix string, r *FixRewrite) error {
	if r == nil {
		return nil
	}
	for _, x := range r.Replies {
		if _, err := tx.Exec(ctx, `
update fix_comment set reply = $3, reply_done = $4, reply_round = $5, reply_at = now(), resolved = resolved or $4
where id = $2 and fix_id = $1 and parent is null and reply_round < $5`, fix, x.Comment, x.Text, x.Done, r.Round); err != nil {
			return fmt.Errorf("댓글의 답 저장: %w", err)
		}
	}
	return nil
}

// FixMember 는 초안 논의에 초대한 사람이다.
type FixMember struct {
	ID   string    `json:"id"`
	Name string    `json:"name"`
	By   string    `json:"by"`
	Me   bool      `json:"me,omitempty"`
	At   time.Time `json:"at"`
}

// FixComment 는 초안의 댓글이다. Line 은 초안의 몇 번째 줄인지(0부터)이고, 지금 초안의 줄이 아니면 없다. Quote 는 단 때의 줄 내용이다.
type FixComment struct {
	ID        int64        `json:"id"`
	Parent    int64        `json:"parent,omitempty"`
	Line      *int         `json:"line,omitempty"`
	Path      string       `json:"path,omitempty"`
	Quote     string       `json:"quote,omitempty"`
	Body      string       `json:"body"`
	Author    string       `json:"author"`
	Mine      bool         `json:"mine"`
	CreatedAt time.Time    `json:"createdAt"`
	Resolved  bool         `json:"resolved"`
	Reply     *FixBotReply `json:"reply,omitempty"`
}

// FixBotReply 는 다시 쓴 챗봇이 댓글에 단 답이다.
type FixBotReply struct {
	Done  bool      `json:"done"`
	Text  string    `json:"text"`
	Round int       `json:"round"`
	At    time.Time `json:"at"`
}

// FixTalk 는 수정안 하나의 초안 논의다. Draft 는 지금 초안의 표시로, 줄 댓글을 달 때 함께 보낸다.
type FixTalk struct {
	Draft    string       `json:"draft"`
	Open     bool         `json:"open"`   // 댓글을 달 수 있다 (PR 전)
	Manage   bool         `json:"manage"` // 초대하고 다시 쓰게 할 수 있다
	Members  []FixMember  `json:"members"`
	Comments []FixComment `json:"comments"`
}

func draftOf(diff string) string {
	if diff == "" {
		return ""
	}
	sum := sha256.Sum256([]byte(diff))
	return hex.EncodeToString(sum[:8])
}

func talkOpen(f Fix) bool { return !f.Terminal && f.PR == nil && f.State != "pr_open" }

// mayActFix 는 수정안이 보이는 채널에서 챗봇 조치를 승인할 수 있는지다. 초대만 받은 사람(channel 없음)은 못 한다.
func mayActFix(ctx context.Context, q querier, st *access.State, who string, f Fix) error {
	switch f.Channel {
	case "":
		return access.ErrDenied
	case UnsortedChannel:
		if !st.Root(who) {
			return access.ErrDenied
		}
		return nil
	}
	if _, err := channelUnit(ctx, q, st, who, f.Channel, access.ChannelAct); err != nil {
		return err
	}
	if st.Alerts(who, access.ChannelAct, f.Channel)[0].All() {
		return nil
	}
	if f.Message == nil { // 좁힌 권한인데 어느 글의 수정안인지 모른다
		return access.ErrDenied
	}
	ok, err := mayRead(ctx, q, st, who, access.ChannelAct, f.Channel, `m.id = $3`, f.Message.ID)
	if err == nil && !ok {
		return access.ErrDenied
	}
	return err
}

// FixTalk 는 초안 논의를 준다. 수정안을 볼 수 없으면 ErrNotFound.
func (s *Store) FixTalk(ctx context.Context, who Actor, id string) (FixTalk, error) {
	f, err := s.FixDetail(ctx, who, id)
	if err != nil {
		return FixTalk{}, err
	}
	out := FixTalk{Draft: draftOf(f.Diff), Open: talkOpen(f)}
	st, err := s.LoadAccess(ctx)
	if err != nil {
		return FixTalk{}, err
	}
	switch err := mayActFix(ctx, s.pool, st, who.ID, f); {
	case err == nil:
		out.Manage = true
	case !errors.Is(err, access.ErrDenied) && !errors.Is(err, access.ErrNotFound):
		return FixTalk{}, err
	}
	rows, err := s.pool.Query(ctx, `select m.user_id::text, u.name, coalesce(b.name, ''), m.user_id::text = $2, m.created_at from fix_member m
join access_user u on u.id = m.user_id left join access_user b on b.id = m.invited_by where m.fix_id = $1 order by m.created_at, u.name`, id, who.ID)
	if err != nil {
		return FixTalk{}, fmt.Errorf("함께 보는 사람: %w", err)
	}
	if out.Members, err = pgx.CollectRows(rows, func(r pgx.CollectableRow) (FixMember, error) {
		var m FixMember
		err := r.Scan(&m.ID, &m.Name, &m.By, &m.Me, &m.At)
		return m, err
	}); err != nil {
		return FixTalk{}, fmt.Errorf("함께 보는 사람: %w", err)
	}
	rows, err = s.pool.Query(ctx, `select c.id, coalesce(c.parent, 0), c.line, c.draft, c.path, c.quote, c.body, coalesce(u.name, ''), coalesce(c.user_id::text, '') = $2,
  c.created_at, c.resolved, c.reply, c.reply_done, c.reply_round, c.reply_at
from fix_comment c left join access_user u on u.id = c.user_id where c.fix_id = $1 order by c.id`, id, who.ID)
	if err != nil {
		return FixTalk{}, fmt.Errorf("초안 댓글: %w", err)
	}
	if out.Comments, err = pgx.CollectRows(rows, func(r pgx.CollectableRow) (FixComment, error) {
		var c FixComment
		var b FixBotReply
		var draft string
		var at *time.Time
		err := r.Scan(&c.ID, &c.Parent, &c.Line, &draft, &c.Path, &c.Quote, &c.Body, &c.Author, &c.Mine, &c.CreatedAt, &c.Resolved, &b.Text, &b.Done, &b.Round, &at)
		if draft != out.Draft {
			c.Line = nil
		}
		if c.Author == "" {
			c.Author = "지운 사용자"
		}
		if at != nil {
			b.At = *at
			c.Reply = &b
		}
		return c, err
	}); err != nil {
		return FixTalk{}, fmt.Errorf("초안 댓글: %w", err)
	}
	return out, nil
}

// FixPerson 은 초대할 수 있는 사람이다 (이름만).
type FixPerson struct {
	ID   string `json:"id"`
	Name string `json:"name"`
}

var likeEscape = strings.NewReplacer(`\`, `\\`, `%`, `\%`, `_`, `\_`)

// FixPeople 은 이름으로 초대할 사람을 찾는다. 두 글자 이상, 초대할 수 있는 사람만 찾는다.
func (s *Store) FixPeople(ctx context.Context, who Actor, id, q string) ([]FixPerson, error) {
	t, err := s.FixTalk(ctx, who, id)
	if err != nil {
		return nil, err
	}
	if !t.Manage {
		return nil, access.ErrDenied
	}
	q = strings.TrimSpace(q)
	if n := utf8.RuneCountInString(q); n < 2 || n > 60 {
		return []FixPerson{}, nil
	}
	rows, err := s.pool.Query(ctx, `select u.id::text, u.name from access_user u where not u.disabled and u.name ilike $2 and u.id::text <> $3
  and not exists (select 1 from fix_member m where m.fix_id = $1 and m.user_id = u.id) order by u.name, u.id limit $4`,
		id, "%"+likeEscape.Replace(q)+"%", who.ID, peopleMax)
	if err != nil {
		return nil, fmt.Errorf("초대할 사람 찾기: %w", err)
	}
	out, err := pgx.CollectRows(rows, func(r pgx.CollectableRow) (FixPerson, error) {
		var p FixPerson
		err := r.Scan(&p.ID, &p.Name)
		return p, err
	})
	if err != nil {
		return nil, fmt.Errorf("초대할 사람 찾기: %w", err)
	}
	return out, nil
}

// InviteFix 는 초안 논의에 사람을 초대한다 (channel.act). 이미 초대했으면 그대로 둔다.
func (s *Store) InviteFix(ctx context.Context, who Actor, id, user string) error {
	f, err := s.FixDetail(ctx, who, id)
	if err != nil {
		return err
	}
	_, err = s.changeAccess(ctx, who, change{action: "fix.invite", target: user, detail: map[string]any{"fix": id}}, func(tx pgx.Tx, st *access.State) (string, error) {
		if err := mayActFix(ctx, tx, st, who.ID, f); err != nil {
			return "", err
		}
		if !talkOpen(f) {
			return "", ErrTalkClosed
		}
		var n int
		if err := tx.QueryRow(ctx, `select count(*) from fix_member where fix_id = $1`, id).Scan(&n); err != nil {
			return "", fmt.Errorf("함께 보는 사람 수: %w", err)
		}
		if n >= fixMembersMax {
			return "", access.ErrInvalid
		}
		tag, err := tx.Exec(ctx, `insert into fix_member (fix_id, user_id, invited_by) select $1, u.id, $3::uuid from access_user u where u.id::text = $2 and not u.disabled
on conflict do nothing`, id, user, who.ID)
		if err != nil {
			return "", fmt.Errorf("초대 저장: %w", err)
		}
		if tag.RowsAffected() == 0 {
			var known bool
			if err := tx.QueryRow(ctx, `select exists (select 1 from fix_member where fix_id = $1 and user_id::text = $2)`, id, user).Scan(&known); err != nil {
				return "", fmt.Errorf("초대 확인: %w", err)
			}
			if !known {
				return "", access.ErrInvalid
			}
		}
		return user, nil
	})
	return err
}

// UninviteFix 는 초대를 거둔다. 초대할 수 있는 사람이나 초대받은 사람 자신이 한다. 남긴 댓글은 남는다.
func (s *Store) UninviteFix(ctx context.Context, who Actor, id, user string) error {
	f, err := s.FixDetail(ctx, who, id)
	if err != nil {
		return err
	}
	_, err = s.changeAccess(ctx, who, change{action: "fix.uninvite", target: user, detail: map[string]any{"fix": id}}, func(tx pgx.Tx, st *access.State) (string, error) {
		if user != who.ID {
			if err := mayActFix(ctx, tx, st, who.ID, f); err != nil {
				return "", err
			}
		}
		tag, err := tx.Exec(ctx, `delete from fix_member where fix_id = $1 and user_id::text = $2`, id, user)
		if err != nil {
			return "", fmt.Errorf("초대 거두기: %w", err)
		}
		if tag.RowsAffected() == 0 {
			return "", access.ErrNotFound
		}
		if _, err := tx.Exec(ctx, `delete from fix_seen where fix_id = $1 and user_id::text = $2`, id, user); err != nil {
			return "", fmt.Errorf("읽은 자리 지우기: %w", err)
		}
		return user, nil
	})
	return err
}

// fixNews 는 초안 논의의 새 글 수(nw.n)다 ($3 = 보는 사람): 열어 보지 않은 초대, 남이 단 새 댓글, 챗봇이 다시 쓰고 단 답.
// 논의에 든 사람(초대받은·초대한·만든·댓글을 단 사람)에게만 세고, 논의가 닫히면(talkOpen) 세지 않는다.
const fixNews = `
left join fix_seen fs on fs.fix_id = f.id and fs.user_id::text = $3
left join lateral (
  select (fm.user_id is not null and fs.user_id is null)::int
    + count(*) filter (where c.id > coalesce(fs.last_comment, 0) and c.user_id::text is distinct from $3)::int
    + (coalesce(max(c.reply_round), 0) > coalesce(fs.last_round, 0))::int n
  from fix_comment c where c.fix_id = f.id
  having not f.terminal and f.pr is null and f.state <> 'pr_open'
    and (fm.user_id is not null or f.created_by = 'kubescope:' || $3 or bool_or(c.user_id::text = $3)
      or exists (select 1 from fix_member i where i.fix_id = f.id and i.invited_by::text = $3))) nw on true`

// FixNews 는 초안 논의에 새 글이 있는, 볼 수 있는 수정안 수다.
func (s *Store) FixNews(ctx context.Context, who Actor) (int, error) {
	ids, _, unsorted, view, err := s.visibleChannels(ctx, who)
	if err != nil {
		return 0, err
	}
	var n int
	if err := s.pool.QueryRow(ctx, `select count(*) `+fixVisible(view.sql("$4", "$3"))+` where `+fixSeen+` and nw.n > 0`, ids, unsorted, who.ID, view.arg()).Scan(&n); err != nil {
		return 0, fmt.Errorf("초안 논의의 새 글: %w", err)
	}
	return n, nil
}

// SeeFix 는 화면에 보인 마지막 댓글과 다시 쓰기 번째까지 읽은 것으로 적는다. 뒤로 가지 않고, 없는 번호는 있는 데까지로 줄인다.
func (s *Store) SeeFix(ctx context.Context, who Actor, id string, comment int64, round int) error {
	if _, err := s.FixDetail(ctx, who, id); err != nil {
		return err
	}
	if _, err := s.pool.Exec(ctx, `
insert into fix_seen (fix_id, user_id, last_comment, last_round)
select $1, $2::uuid, least($3::bigint, coalesce(max(id), 0)), least($4::int, coalesce(max(reply_round), 0)) from fix_comment where fix_id = $1
on conflict (fix_id, user_id) do update set last_comment = greatest(fix_seen.last_comment, excluded.last_comment), last_round = greatest(fix_seen.last_round, excluded.last_round)`,
		id, who.ID, max(comment, 0), max(round, 0)); err != nil {
		return fmt.Errorf("읽은 자리 저장: %w", err)
	}
	return nil
}

// NewFixComment 는 새 댓글이다. Parent 가 있으면 답글, Line 이 있으면 Draft 초안의 그 줄에 단다.
type NewFixComment struct {
	Body   string `json:"body"`
	Draft  string `json:"draft"`
	Line   *int   `json:"line"`
	Parent int64  `json:"parent"`
}

var draftHead = regexp.MustCompile(`^# (?:(.+) )?[0-9]+번째 줄부터$`)

// draftLine 은 초안의 줄 내용과 그 줄이 든 파일이다. 머리 줄(# 파일 N번째 줄부터)에는 달지 못한다.
func draftLine(diff, path string, n int) (quote, file string, ok bool) {
	lines := strings.Split(diff, "\n")
	if n < 0 || n >= len(lines) || draftHead.MatchString(lines[n]) {
		return "", "", false
	}
	file = path
	for i := n; i >= 0; i-- {
		if m := draftHead.FindStringSubmatch(lines[i]); m != nil {
			if m[1] != "" {
				file = m[1]
			}
			break
		}
	}
	return clipQuote(lines[n]), file, true
}

// clipQuote 는 길이만 줄인다 (앞의 +, - 와 들여쓰기는 그대로).
func clipQuote(s string) string {
	if r := []rune(s); len(r) > 300 {
		return string(r[:299]) + "…"
	}
	return s
}

// CommentFix 는 초안에 댓글을 단다. 수정안을 볼 수 있는 사람이면 된다.
func (s *Store) CommentFix(ctx context.Context, who Actor, id string, in NewFixComment) error {
	f, err := s.FixDetail(ctx, who, id)
	if err != nil {
		return err
	}
	if !talkOpen(f) {
		return ErrTalkClosed
	}
	body := strings.TrimSpace(in.Body)
	if body == "" || utf8.RuneCountInString(body) > fixCommentRunes || strings.ContainsRune(body, 0) || in.Parent != 0 && in.Line != nil {
		return access.ErrInvalid
	}
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return fmt.Errorf("댓글 저장: %w", err)
	}
	defer tx.Rollback(ctx) //nolint:errcheck
	var diff string        // 잠근 뒤의 초안으로 본다: 다시 쓴 초안이 막 들어왔을 수 있다
	if err := tx.QueryRow(ctx, `select diff from fix_proposal where id = $1 for update`, id).Scan(&diff); err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return access.ErrNotFound
		}
		return fmt.Errorf("초안 조회: %w", err)
	}
	var n int
	if err := tx.QueryRow(ctx, `select count(*) from fix_comment where fix_id = $1`, id).Scan(&n); err != nil {
		return fmt.Errorf("댓글 수: %w", err)
	}
	if n >= fixCommentsMax {
		return ErrTooMany
	}
	var parent *int64
	var quote, path string
	draft := draftOf(diff)
	switch {
	case in.Parent != 0:
		var ok bool
		if err := tx.QueryRow(ctx, `select exists (select 1 from fix_comment where id = $1 and fix_id = $2 and parent is null)`, in.Parent, id).Scan(&ok); err != nil {
			return fmt.Errorf("위 댓글 조회: %w", err)
		}
		if !ok {
			return access.ErrInvalid
		}
		parent = &in.Parent
	case in.Line != nil:
		if in.Draft != draft {
			return ErrDraftChanged
		}
		var ok bool
		if quote, path, ok = draftLine(diff, f.Path, *in.Line); !ok {
			return access.ErrInvalid
		}
	}
	if _, err := tx.Exec(ctx, `insert into fix_comment (fix_id, user_id, parent, line, draft, path, quote, body) values ($1, $2::uuid, $3, $4, $5, $6, $7, $8)`,
		id, who.ID, parent, in.Line, draft, path, quote, body); err != nil {
		return fmt.Errorf("댓글 저장: %w", err)
	}
	if err := tx.Commit(ctx); err != nil {
		return fmt.Errorf("댓글 저장: %w", err)
	}
	return nil
}

// ResolveFixComment 는 댓글을 해결로 두거나 다시 연다.
func (s *Store) ResolveFixComment(ctx context.Context, who Actor, id string, comment int64, resolved bool) error {
	return s.touchComment(ctx, who, id, `update fix_comment set resolved = $3 where id = $2 and fix_id = $1 and parent is null`, id, comment, resolved)
}

// DeleteFixComment 는 자기 댓글을 지운다. 답글이나 챗봇의 답이 달린 것은 지우지 못한다.
func (s *Store) DeleteFixComment(ctx context.Context, who Actor, id string, comment int64) error {
	return s.touchComment(ctx, who, id, `delete from fix_comment c where c.id = $2 and c.fix_id = $1 and c.user_id::text = $3 and c.reply_at is null
  and not exists (select 1 from fix_comment r where r.parent = c.id)`, id, comment, who.ID)
}

func (s *Store) touchComment(ctx context.Context, who Actor, id, sql string, args ...any) error {
	f, err := s.FixDetail(ctx, who, id)
	if err != nil {
		return err
	}
	if !talkOpen(f) {
		return ErrTalkClosed
	}
	tag, err := s.pool.Exec(ctx, sql, args...)
	if err != nil {
		return fmt.Errorf("댓글 바꾸기: %w", err)
	}
	if tag.RowsAffected() == 0 {
		return access.ErrNotFound
	}
	return nil
}

// ReviseFix 는 고른 댓글로 초안을 다시 쓰라고 챗봇에게 넘긴다 (channel.act). 댓글에는 답글을 붙이고 사람 이름은 넣지 않는다.
func (s *Store) ReviseFix(ctx context.Context, who Actor, id string, comments []int64) error {
	seen := map[int64]bool{}
	for _, c := range comments {
		if c <= 0 || seen[c] {
			return access.ErrInvalid
		}
		seen[c] = true
	}
	if len(comments) == 0 || len(comments) > rewritePickMax {
		return access.ErrInvalid
	}
	return s.pressFix(ctx, who, id, FixRewriteAction, func(tx pgx.Tx, detail map[string]any) (string, error) {
		type item struct {
			ID    int64  `json:"id"`
			Text  string `json:"text"`
			Path  string `json:"path,omitempty"`
			Quote string `json:"quote,omitempty"`
		}
		rows, err := tx.Query(ctx, `select c.id, c.body || coalesce((select string_agg(E'\n답글: ' || r.body, '' order by r.id) from fix_comment r where r.parent = c.id), ''), c.path, c.quote
from fix_comment c where c.fix_id = $1 and c.id = any($2) and c.parent is null and not c.resolved order by c.id`, id, comments)
		if err != nil {
			return "", fmt.Errorf("고른 댓글: %w", err)
		}
		items, err := pgx.CollectRows(rows, func(r pgx.CollectableRow) (item, error) {
			var x item
			err := r.Scan(&x.ID, &x.Text, &x.Path, &x.Quote)
			return x, err
		})
		if err != nil {
			return "", fmt.Errorf("고른 댓글: %w", err)
		}
		if len(items) != len(comments) {
			return "", ErrPickChanged
		}
		raw, err := json.Marshal(map[string]any{"fix": id, "comments": items})
		if err != nil {
			return "", fmt.Errorf("고른 댓글: %w", err)
		}
		if len(raw) > rewriteBytesMax {
			return "", ErrPickTooLong
		}
		detail["comments"] = comments
		return string(raw), nil
	})
}
