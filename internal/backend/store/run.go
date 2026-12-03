package store

import (
	"context"
	"encoding/json"
	"fmt"
	"math"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/jackc/pgx/v5"

	"github.com/world-to-code/kube-scope/internal/backend/access"
)

// Run 은 챗봇이 질문 하나에 답하려고 한 일이다. 챗봇이 마지막 답과 함께 보내고, 감사 기록(chatbot.answer)에 남는다.
// 도구가 돌려준 내용은 없다 (로그·설정 값이 들어 있을 수 있다). 도구의 인자만 있다.
type Run struct {
	Result    string    `json:"result"`              // answer, ok, warning, error, budget 등 (챗봇이 정한다)
	Seconds   float64   `json:"seconds"`             // 질문을 받은 때부터 답까지
	CostUSD   float64   `json:"costUsd"`             // LLM 비용 (의도 분류 포함)
	LLMCalls  int       `json:"llmCalls"`            // LLM 을 부른 수
	ToolCalls int       `json:"toolCalls"`           // 도구를 부른 수 (막힌 것 포함)
	Model     string    `json:"model,omitempty"`     // 답을 쓴 모델
	StoppedBy string    `json:"stoppedBy,omitempty"` // done 이 아니면 한도에 걸려 멈춘 것
	Tools     []RunTool `json:"tools"`
	Denied    []string  `json:"denied"` // 묻는 사람의 권한 밖이라 부르지 않은 도구
}

// RunTool 은 챗봇이 부른 도구 하나다.
type RunTool struct {
	Tool   string         `json:"tool"`
	Args   map[string]any `json:"args"`
	Status string         `json:"status"` // ok | error | denied
	MS     int            `json:"ms"`
}

const runMax = 32 << 10

// ParseRun 은 챗봇이 보낸 실행 내역(chat-gateway 의 모양, snake_case)을 읽는다. 모르는 값은 버리고 길이를 자른다.
func ParseRun(raw json.RawMessage) (*Run, error) {
	if len(raw) > runMax {
		return nil, access.ErrInvalid
	}
	var in struct {
		Result    string  `json:"result"`
		Seconds   float64 `json:"seconds"`
		CostUSD   float64 `json:"cost_usd"`
		LLMCalls  float64 `json:"llm_calls"`
		ToolCalls float64 `json:"tool_calls"`
		Model     string  `json:"model"`
		StoppedBy string  `json:"stopped_by"`
		Tools     []struct {
			Tool   string         `json:"tool"`
			Args   map[string]any `json:"args"`
			Status string         `json:"status"`
			MS     float64        `json:"ms"`
		} `json:"tools"`
		Denied []string `json:"denied"`
	}
	if err := json.Unmarshal(raw, &in); err != nil {
		return nil, access.ErrInvalid
	}
	num := func(v float64) float64 {
		if math.IsNaN(v) || math.IsInf(v, 0) || v < 0 || v > 1e9 {
			return 0
		}
		return v
	}
	text := func(s string, n int) string {
		s = strings.ToValidUTF8(strings.ReplaceAll(s, "\x00", ""), "")
		for len(s) > n {
			_, size := utf8.DecodeLastRuneInString(s)
			s = s[:len(s)-size]
		}
		return s
	}
	r := &Run{Result: text(in.Result, 40), Seconds: num(in.Seconds), CostUSD: num(in.CostUSD), LLMCalls: int(num(in.LLMCalls)),
		ToolCalls: int(num(in.ToolCalls)), Model: text(in.Model, 80), StoppedBy: text(in.StoppedBy, 40), Tools: []RunTool{}, Denied: []string{}}
	for i, t := range in.Tools {
		if i == 50 {
			break
		}
		if t.Args == nil {
			t.Args = map[string]any{}
		}
		r.Tools = append(r.Tools, RunTool{Tool: text(t.Tool, 120), Args: t.Args, Status: text(t.Status, 10), MS: int(num(t.MS))})
	}
	for i, d := range in.Denied {
		if i == 50 {
			break
		}
		r.Denied = append(r.Denied, text(d, 120))
	}
	return r, nil
}

// QuestionLogin 은 질문 토큰으로 부른 도구의 감사 기록에 남는 이름이다 (TokenActor).
func QuestionLogin(question int64) string {
	return "chatbot:question/" + strconv.FormatInt(question, 10)
}

// auditRun 은 답의 실행 내역을 감사 기록에 한 번만 남긴다 (같은 답을 다시 보내도 하나).
func auditRun(ctx context.Context, tx pgx.Tx, question int64, channel *string, run *Run) error {
	detail := map[string]any{"question": question, "run": run}
	if channel != nil {
		detail["channel"] = *channel
	}
	raw, err := json.Marshal(detail)
	if err != nil || len(raw) > auditDetailMax {
		detail["run"] = Run{Result: run.Result, Seconds: run.Seconds, CostUSD: run.CostUSD, LLMCalls: run.LLMCalls, ToolCalls: run.ToolCalls,
			Model: run.Model, StoppedBy: run.StoppedBy, Tools: []RunTool{}, Denied: run.Denied}
		if raw, err = json.Marshal(detail); err != nil {
			return fmt.Errorf("실행 내역 변환: %w", err)
		}
	}
	target := strconv.FormatInt(question, 10)
	_, err = tx.Exec(ctx, `
insert into audit_log (actor_id, actor, actor_login, action, target, outcome, detail)
select 'chatbot', '챗봇', $1, 'chatbot.answer', $2, 'allowed', $3::jsonb
where not exists (select 1 from audit_log where action = 'chatbot.answer' and target = $2)`,
		QuestionLogin(question), target, string(raw))
	if err != nil {
		return fmt.Errorf("실행 내역 저장: %w", err)
	}
	return nil
}

// QuestionAudit 는 챗봇에게 한 질문 하나와 챗봇이 그걸로 한 일이다 (감사 기록에서 모은다).
type QuestionAudit struct {
	Seq        int64             `json:"seq"`
	At         time.Time         `json:"at"`
	Question   int64             `json:"question"` // 예전 기록에는 없다 (0)
	ActorID    string            `json:"actorId"`
	Actor      string            `json:"actor"`
	ActorLogin string            `json:"actorLogin"`
	ActorNow   string            `json:"actorNow"`
	Channel    string            `json:"channel"`     // 채널 ID ("" 은 기타 알림)
	ChannelNow string            `json:"channelName"` // 지금 이름. 지워졌으면 ""
	Room       bool              `json:"room"`
	Text       string            `json:"text"`
	About      map[string]string `json:"about"`
	Outcome    string            `json:"outcome"` // 질문을 받았는지 (denied 면 묻지 못함)
	Reason     string            `json:"reason"`
	AnsweredAt *time.Time        `json:"answeredAt"`
	Run        *Run              `json:"run"`
	MCPCalls   int               `json:"mcpCalls"` // 이 질문의 토큰으로 KubeScope 에 부른 도구 수 (KubeScope 가 직접 센 것)
}

// QuestionFilter 는 질문 감사 기록을 고르는 조건이다.
type QuestionFilter struct {
	Before int64
	Query  string // 질문, 사람
	From   time.Time
	To     time.Time
	Limit  int
}

// QuestionAudits 는 챗봇 질문을 최근 것부터 준다. 볼 수 있는지는 부르는 쪽이 확인한다 (최고 관리자).
func (s *Store) QuestionAudits(ctx context.Context, f QuestionFilter) ([]QuestionAudit, error) {
	var q query
	q.sql.WriteString(`
select a.seq, a.ts, coalesce((a.detail->>'question')::bigint, 0), a.actor_id, a.actor, a.actor_login,
  coalesce((select u.name from access_user u where u.id::text = a.actor_id), ''),
  a.target, coalesce(c.name, ''), c.owner_id is not null, coalesce(a.detail->>'text', ''), coalesce(a.detail->'about', '{}'::jsonb),
  a.outcome, a.reason, r.ts, r.detail->'run',
  (select count(*) from audit_log m where m.action = 'mcp.tool' and m.actor_login = 'chatbot:question/' || (a.detail->>'question'))
from audit_log a
left join channel c on c.id::text = a.target
left join lateral (select ts, detail from audit_log r where r.action = 'chatbot.answer' and r.target = a.detail->>'question' order by r.seq limit 1) r on true
where a.action = 'channel.ask'`)
	if f.Before > 0 {
		q.and("a.seq < ", f.Before)
	}
	if f.Query != "" {
		q.and("concat_ws(' ', a.actor, a.actor_login, a.detail->>'text', c.name) ilike ", "%"+escapeLike(f.Query)+"%")
	}
	if !f.From.IsZero() {
		q.and("a.ts >= ", f.From)
	}
	if !f.To.IsZero() {
		q.and("a.ts < ", f.To)
	}
	q.sql.WriteString(" order by a.seq desc limit ")
	q.arg(f.Limit)
	rows, err := s.pool.Query(ctx, q.sql.String(), q.args...)
	if err != nil {
		return nil, fmt.Errorf("질문 감사 조회: %w", err)
	}
	defer rows.Close()
	out := []QuestionAudit{}
	for rows.Next() {
		var e QuestionAudit
		var about, run []byte
		if err := rows.Scan(&e.Seq, &e.At, &e.Question, &e.ActorID, &e.Actor, &e.ActorLogin, &e.ActorNow, &e.Channel, &e.ChannelNow, &e.Room,
			&e.Text, &about, &e.Outcome, &e.Reason, &e.AnsweredAt, &run, &e.MCPCalls); err != nil {
			return nil, fmt.Errorf("질문 감사 조회: %w", err)
		}
		_ = json.Unmarshal(about, &e.About)
		if len(run) > 0 && string(run) != "null" {
			e.Run = &Run{}
			if err := json.Unmarshal(run, e.Run); err != nil {
				e.Run = nil
			}
		}
		out = append(out, e)
	}
	return out, rows.Err()
}
