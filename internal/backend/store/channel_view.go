package store

import (
	"context"
	"encoding/json"
	"fmt"
	"strings"

	"github.com/jackc/pgx/v5"

	"github.com/world-to-code/kube-scope/internal/backend/access"
)

// channelView 는 한 사람이 채널마다 볼 수 있는 글의 범위다. 좁히지 않은 채널은 넣지 않는다 (모든 글).
// 채널 자체를 볼 수 있는지는 부르는 쪽이 따로 확인한다.
type channelView struct {
	rows []viewRow
}

type viewRow struct {
	Channel   string `json:"ch"`
	Namespace string `json:"ns"` // 정규식. 비면 모두
	Severity  string `json:"severity"`
	Source    string `json:"source"`
}

// viewOf 는 user 가 채널에서 p 를 할 수 있는 글의 범위다.
func viewOf(st *access.State, user string, p access.Permission) channelView {
	var v channelView
	for _, ch := range st.Channels() {
		for _, a := range st.Alerts(user, p, ch) {
			if !a.All() {
				v.rows = append(v.rows, viewRow{ch, namespaceRegexp(a.Namespace), a.Severity, a.Source})
			}
		}
	}
	return v
}

// namespaceRegexp 는 "demo-*" 를 값 전체와 견주는 정규식으로 바꾼다. 쿠버네티스 이름에 없는 글자는 그대로의 글자로 본다.
func namespaceRegexp(pattern string) string {
	if pattern == "" {
		return ""
	}
	parts := strings.Split(pattern, access.Any)
	for i := range parts {
		parts[i] = quoteRegexp(parts[i])
	}
	return "^" + strings.Join(parts, ".*") + "$"
}

func quoteRegexp(s string) string {
	var b strings.Builder
	for _, r := range s {
		if !(r >= 'a' && r <= 'z' || r >= 'A' && r <= 'Z' || r >= '0' && r <= '9' || r == '-') {
			b.WriteByte('\\')
		}
		b.WriteRune(r)
	}
	return b.String()
}

// arg 는 sql 의 view 자리에 넣는 값이다.
func (v channelView) arg() string {
	raw, _ := json.Marshal(v.rows)
	if v.rows == nil {
		return "[]"
	}
	return string(raw)
}

// sql 은 channel_message m 이 보이는지의 조건이다. view 와 user 는 arg() 와 사용자 ID 의 자리($n)다.
// 좁힌 채널에서는 알림·챗봇 글의 라벨이 범위에 맞거나, 위 글(parent)이 맞는 챗봇 답글이거나, 자기가 연 질문 스레드여야 한다.
func (v channelView) sql(view, user string) string {
	if len(v.rows) == 0 {
		return "(" + view + "::text is not null and " + user + "::text is not null)" // 자리의 타입만 정한다
	}
	match := func(m string) string {
		return `(v.ns = '' or ` + m + `.labels->>'namespace' ~ v.ns) and (v.severity = '' or ` + m + `.severity = v.severity) and (v.source = '' or ` + m + `.source = v.source)`
	}
	return `(m.channel_id is null
  or not exists (select 1 from jsonb_array_elements(` + view + `::jsonb) x where x->>'ch' = m.channel_id::text)
  or m.kind in ('alert', 'bot') and exists (select 1 from jsonb_to_recordset(` + view + `::jsonb) v(ch text, ns text, severity text, source text)
      where v.ch = m.channel_id::text and (m.parent = '' and ` + match("m") + `
        or m.parent <> '' and exists (select 1 from channel_message p where p.channel_id = m.channel_id and p.kind = 'bot' and p.fingerprint = m.parent and ` + match("p") + `)))
  or m.kind = 'question' and m.author = ` + user + ` and m.thread in ('', m.id::text)
  or m.thread <> '' and exists (select 1 from channel_message q where q.id::text = m.thread and q.channel_id = m.channel_id and q.kind = 'question' and q.author = ` + user + `))`
}

// mayRead 는 채널에서 cond($3 = value)에 맞는 글이 p 의 범위 안인지다.
func mayRead(ctx context.Context, q querier, st *access.State, user string, p access.Permission, channel, cond string, value any) (bool, error) {
	v := viewOf(st, user, p)
	rows, err := q.Query(ctx, `select exists (select 1 from channel_message m where m.channel_id::text = $4 and `+cond+` and `+v.sql("$1", "$2")+`)`,
		v.arg(), user, value, channel)
	if err != nil {
		return false, fmt.Errorf("글 범위 확인: %w", err)
	}
	ok, err := pgx.CollectExactlyOneRow(rows, pgx.RowTo[bool])
	if err != nil {
		return false, fmt.Errorf("글 범위 확인: %w", err)
	}
	return ok, nil
}
