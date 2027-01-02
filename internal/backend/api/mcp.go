package api

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/world-to-code/kube-scope/internal/backend/auth"
	"github.com/world-to-code/kube-scope/internal/backend/store"
)

// MCP 서버 (Model Context Protocol, Streamable HTTP 의 상태 없는 JSON 응답 방식).
// AI 에이전트가 API 토큰으로 KubeScope 가 모은 것을 읽는다. 읽기만 하고, 토큰 주인의 권한으로 거른다.
// 도구는 화면이 쓰는 처리 함수를 그대로 불러 권한 거르기와 결과가 화면과 같다.

const (
	mcpProtocol    = "2025-06-18"
	mcpBodyMax     = 64 << 10
	mcpResultMax   = 60 << 10 // 에이전트의 문맥을 채우지 않게 자른다
	mcpListDefault = 20
	mcpListMax     = 100
)

var mcpProtocols = []string{"2025-06-18", "2025-03-26", "2024-11-05"}

// ToolAuditor 는 토큰으로 부른 도구를 감사 기록에 남긴다.
type ToolAuditor interface {
	AuditTool(ctx context.Context, who store.Actor, tool string, args map[string]any, outcome string) error
}

type rpcRequest struct {
	JSONRPC string          `json:"jsonrpc"`
	ID      json.RawMessage `json:"id,omitempty"`
	Method  string          `json:"method"`
	Params  json.RawMessage `json:"params,omitempty"`
}

type rpcError struct {
	Code    int    `json:"code"`
	Message string `json:"message"`
}

type mcpTool struct {
	Name        string         `json:"name"`
	Title       string         `json:"title"`
	Description string         `json:"description"`
	InputSchema map[string]any `json:"inputSchema"`
	Annotations map[string]any `json:"annotations"`
	run         func(s *Server, ctx context.Context, a mcpArgs) (any, error)
}

type mcpArgs map[string]any

func (a mcpArgs) str(k string) string {
	v, _ := a[k].(string)
	return strings.TrimSpace(v)
}

func prop(typ, desc string) map[string]any { return map[string]any{"type": typ, "description": desc} }

func schema(props map[string]any, required ...string) map[string]any {
	s := map[string]any{"type": "object", "properties": props, "additionalProperties": false}
	if len(required) > 0 {
		s["required"] = required
	}
	return s
}

var (
	refProps = map[string]any{
		"uid":       prop("string", "리소스 UID. 알면 이것만 준다."),
		"kind":      prop("string", "종류 (예: Pod, Deployment). uid 가 없을 때 namespace, name 과 함께."),
		"namespace": prop("string", "네임스페이스. 클러스터 범위 종류(Node 등)면 비운다."),
		"name":      prop("string", "이름 (정확히)."),
	}
	atProp = prop("string", "이 시각의 상태 (RFC3339, 예: 2026-12-03T10:00:00Z). 비우면 지금.")
)

func withProps(base map[string]any, more map[string]any) map[string]any {
	out := map[string]any{}
	for k, v := range base {
		out[k] = v
	}
	for k, v := range more {
		out[k] = v
	}
	return out
}

var readOnly = map[string]any{"readOnlyHint": true, "destructiveHint": false, "idempotentHint": true, "openWorldHint": false}

var mcpTools = []mcpTool{
	{
		Name: "find_resources", Title: "리소스 찾기",
		Description: "KubeScope 가 모은 쿠버네티스 리소스를 종류·네임스페이스·상태·이름 일부·라벨·어노테이션·이미지·노드로 찾는다. 문제 있는 것이 먼저 온다. 각 항목에 uid 와 화면 링크가 있다.",
		InputSchema: schema(map[string]any{
			"kind":       prop("string", "종류, 쉼표로 여러 개 (예: Pod,Deployment). 비우면 모두."),
			"namespace":  prop("string", "네임스페이스. 비우면 볼 수 있는 모든 곳."),
			"status":     prop("string", "상태, 쉼표로 여러 개: healthy, degraded, error, pending, terminating, unknown."),
			"query":      prop("string", "이름에 들어 있는 글자."),
			"label":      prop("string", "라벨 선택자, kubectl -l 과 같다 (예: app=web,tier!=db 또는 env in (prod,stage))."),
			"annotation": prop("string", "어노테이션 조건, 쉼표로 여러 개: key, !key, key=value, key!=value. 값의 * 는 아무 글자 (대소문자 무시)."),
			"image":      prop("string", "컨테이너 이미지에 들어 있는 글자 (Pod 와 워크로드)."),
			"node":       prop("string", "Pod 가 뜬 노드 이름에 들어 있는 글자."),
			"at":         atProp,
			"limit":      map[string]any{"type": "integer", "minimum": 1, "maximum": mcpListMax, "description": "최대 개수 (기본 20)."},
		}),
		run: (*Server).toolFind,
	},
	{
		Name: "resource_state", Title: "이 시각의 상태",
		Description: "리소스 하나의 상태, 요약(준비 수·재시작·이미지 등), 소유자와 자식, 관계, 최근 이벤트를 준다. at 을 주면 그 시각의 모습이다. " +
			"Argo CD 가 관리하면 origin 에 그 리소스가 만들어질 때(워크로드면 지금 버전이 나올 때) 적용된 배포가 있다: revision(커밋), " +
			"저장소 연결이 그 저장소를 읽을 수 있으면 commit(제목·작성자·PR·이슈, 배포 저장소의 커밋이 가리키는 앱 저장소의 원본 커밋 source). " +
			"\"이 파드는 어떤 커밋·PR 로 생겼나\" 를 물을 때 쓴다.",
		InputSchema: schema(withProps(refProps, map[string]any{"at": atProp})),
		run:         (*Server).toolState,
	},
	{
		Name: "recent_changes", Title: "최근 변화",
		Description: "리소스 하나에 생긴 변화(생성·수정·상태 바뀜·삭제)를 최근 것부터 준다.",
		InputSchema: schema(withProps(refProps, map[string]any{
			"from":  prop("string", "이 시각부터 (RFC3339). 비우면 보관 기간 전체."),
			"to":    prop("string", "이 시각까지 (RFC3339). 비우면 지금."),
			"limit": map[string]any{"type": "integer", "minimum": 1, "maximum": mcpListMax, "description": "최대 개수 (기본 20)."},
		})),
		run: (*Server).toolChanges,
	},
	{
		Name: "cause_chain", Title: "원인 사슬",
		Description: "리소스의 문제가 어떻게 이어졌는지(누가 무엇을 바꿔 무엇이 어떻게 움직였나)를 시간 순서로 준다. 기본은 to 앞 1시간.",
		InputSchema: schema(withProps(refProps, map[string]any{
			"from": prop("string", "시작 시각 (RFC3339). 비우면 to 의 1시간 전."),
			"to":   prop("string", "끝 시각 (RFC3339). 비우면 지금."),
		})),
		run: (*Server).toolStory,
	},
	{
		Name: "current_problems", Title: "지금의 문제",
		Description: "문제 상태인 리소스와, 여러 워크로드가 함께 겪는 문제(같은 노드·같은 설정 등)를 준다.",
		InputSchema: schema(map[string]any{
			"namespace": prop("string", "네임스페이스. 비우면 볼 수 있는 모든 곳."),
			"at":        atProp,
		}),
		run: (*Server).toolProblems,
	},
	{
		Name: "rollouts", Title: "배포 기록",
		Description: "기간 안에 시작된 배포(Deployment 가 새 ReplicaSet 을 만든 때)를 최신순으로 준다: 워크로드, 시작·끝, 새 파드 수, " +
			"Argo CD 가 관리하면 origin(그 배포의 커밋과, 저장소 연결이 있으면 제목·PR·이슈·원본 커밋). \"언제 무엇이 배포됐나\", \"장애 직전에 나간 변경\" 을 물을 때 쓴다.",
		InputSchema: schema(map[string]any{
			"namespace": prop("string", "네임스페이스. 비우면 볼 수 있는 모든 곳."),
			"from":      prop("string", "RFC 3339. 비우면 to 의 6시간 전. 범위는 24시간까지."),
			"to":        prop("string", "RFC 3339. 비우면 지금."),
		}),
		run: (*Server).toolRollouts,
	},
	{
		Name: "incidents", Title: "장애 목록",
		Description: "지난 기간의 장애를 워크로드별로 준다: 시작·끝(진행 중이면 끝 없음), 이유(OOMKilled, CrashLoopBackOff 등), 재시작·OOM 횟수, 그동안의 경고 이벤트. " +
			"배포 중 잠깐 생겼다 곧 회복한 상태(새 Pod 의 준비 전 등)는 장애로 세지 않는다. \"언제부터 얼마나 문제였나\" 를 물을 때 쓴다.",
		InputSchema: schema(map[string]any{
			"namespace": prop("string", "네임스페이스. 비우면 볼 수 있는 모든 곳."),
			"from":      prop("string", "RFC 3339. 비우면 to 의 24시간 전. 범위는 7일까지."),
			"to":        prop("string", "RFC 3339. 비우면 지금."),
		}),
		run: (*Server).toolIncidents,
	},
	{
		Name: "incident_evidence", Title: "장애의 근거",
		Description: "incidents 의 장애 하나(root, start, end)의 근거를 준다: 판정(findings: oom 은 한도와 그때 최대 메모리, crash 는 종료 코드, " +
			"spec 은 장애 앞의 이미지·한도·복제본 변경과 바꾼 도구, manual 은 kubectl 직접 수정, capacity·volume·image·config·node·security, exit 는 다시 시작하지 않는 Pod(Job·Workflow)의 0 이 아닌 종료 코드, liveness·readiness·startup 은 상태 검사 실패: readiness 는 재시작 없이 트래픽에서 빠짐, throttle 은 Prometheus 로 잰 CPU 한도에 막힌 비율), " +
			"재시작, 컨테이너 한도, Argo CD 배포, ConfigMap 변경, 사용량. level 이 cause 면 기록으로 확인된 것, likely 는 시간이 맞는 후보다.",
		InputSchema: schema(map[string]any{
			"root":  prop("string", "incidents 의 root.uid"),
			"start": prop("string", "incidents 의 start (RFC 3339)"),
			"end":   prop("string", "incidents 의 end. 진행 중이면 비운다."),
		}, "root", "start"),
		run: (*Server).toolEvidence,
	},
}

func init() {
	for i := range mcpTools {
		mcpTools[i].Annotations = readOnly
	}
}

// mcp 는 /mcp 처리기다. 인증(API 토큰)은 auth.Protect 가 먼저 한다.
func (s *Server) mcp(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		w.Header().Set("Allow", http.MethodPost)
		http.Error(w, "", http.StatusMethodNotAllowed) // 서버가 먼저 보내는 스트림(SSE)은 없다
		return
	}
	raw, err := io.ReadAll(io.LimitReader(r.Body, mcpBodyMax+1))
	if err != nil || len(raw) > mcpBodyMax {
		writeRPC(w, nil, nil, &rpcError{-32600, "요청이 너무 크거나 읽지 못했다"})
		return
	}
	var req rpcRequest
	if err := json.Unmarshal(raw, &req); err != nil || req.JSONRPC != "2.0" || req.Method == "" {
		writeRPC(w, nil, nil, &rpcError{-32600, "JSON-RPC 2.0 요청 하나여야 한다"})
		return
	}
	if len(req.ID) == 0 { // 알림과 응답에는 답하지 않는다
		w.WriteHeader(http.StatusAccepted)
		return
	}
	switch req.Method {
	case "initialize":
		var p struct {
			ProtocolVersion string `json:"protocolVersion"`
		}
		_ = json.Unmarshal(req.Params, &p)
		version := mcpProtocol
		if slices.Contains(mcpProtocols, p.ProtocolVersion) {
			version = p.ProtocolVersion
		}
		writeRPC(w, req.ID, map[string]any{
			"protocolVersion": version,
			"capabilities":    map[string]any{"tools": map[string]any{"listChanged": false}},
			"serverInfo":      map[string]any{"name": "kubescope", "title": "KubeScope", "version": "1"},
			"instructions": "KubeScope 가 모은 쿠버네티스 리소스의 상태·변화·원인 사슬을 읽는다. 읽기만 한다. " +
				"결과의 link 는 사람이 KubeScope 화면에서 같은 것을 여는 주소다. 답에 그대로 붙여 준다.",
		}, nil)
	case "ping":
		writeRPC(w, req.ID, map[string]any{}, nil)
	case "tools/list":
		writeRPC(w, req.ID, map[string]any{"tools": mcpTools}, nil)
	case "tools/call":
		var p struct {
			Name      string  `json:"name"`
			Arguments mcpArgs `json:"arguments"`
		}
		if err := json.Unmarshal(req.Params, &p); err != nil {
			writeRPC(w, req.ID, nil, &rpcError{-32602, "인자를 읽지 못했다"})
			return
		}
		i := slices.IndexFunc(mcpTools, func(t mcpTool) bool { return t.Name == p.Name })
		if i < 0 {
			writeRPC(w, req.ID, nil, &rpcError{-32602, "없는 도구다"})
			return
		}
		writeRPC(w, req.ID, s.callTool(r, mcpTools[i], p.Arguments), nil)
	default:
		writeRPC(w, req.ID, nil, &rpcError{-32601, "없는 메서드다"})
	}
}

func (s *Server) callTool(r *http.Request, t mcpTool, args mcpArgs) map[string]any {
	ctx, cancel := context.WithTimeout(r.Context(), 20*time.Second)
	defer cancel()
	if args == nil {
		args = mcpArgs{}
	}
	text, failed := "", false
	ctx, ae := s.prepare(ctx, r)
	if ae == nil {
		out, err := t.run(s, ctx, args)
		if err != nil {
			ae = s.publicError(r, err)
		} else {
			text = fitResult(out)
		}
	}
	if ae != nil {
		text, failed = ae.message, true
	}
	if who, ok := auth.TokenActorFrom(r.Context()); ok && s.Tools != nil {
		outcome, detail := "allowed", auditArgs(args)
		switch {
		case ae == nil:
		case ae.status >= 400 && ae.status < 500 && ae.status != http.StatusBadRequest:
			outcome = "denied" // 없는 것과 볼 수 없는 것은 답에서 구분하지 않으므로 기록도 함께 거부로 둔다
		default:
			detail["phase"] = "failed" // 인자를 잘못 줬거나 서버 오류. 거부로 세면 보안 관제의 거부 수가 부풀려진다
		}
		if err := s.Tools.AuditTool(r.Context(), who, t.Name, detail, outcome); err != nil {
			// 감사 기록을 남기지 못하면 결과를 주지 않는다
			s.log.Error("MCP 감사 기록 실패", "tool", t.Name, "error", err)
			text, failed = "감사 기록을 남기지 못해 결과를 줄 수 없다", true
		}
	}
	return map[string]any{"content": []map[string]any{{"type": "text", "text": text}}, "isError": failed}
}

// auditArgs 는 감사 기록에 남길 인자다. 짧은 문자열과 숫자만 둔다.
func auditArgs(a mcpArgs) map[string]any {
	out := map[string]any{}
	for k, v := range a {
		switch x := v.(type) {
		case string:
			if len(x) > 200 {
				x = x[:200]
			}
			out[k] = x
		case float64, bool:
			out[k] = x
		}
	}
	return out
}

// fitResult 는 결과를 상한 안의 JSON 으로 만든다. 글자 수로 자르면 JSON 이 깨져 받는 쪽이 아무것도 읽지 못하므로,
// 긴 목록의 뒤쪽과 긴 글의 끝을 줄이고 그렇게 했다고 적는다.
func fitResult(out any) string {
	raw, err := json.Marshal(out)
	if err != nil {
		return `{"error":"결과를 만들지 못했다"}`
	}
	if len(raw) <= mcpResultMax {
		return string(raw)
	}
	dec := json.NewDecoder(bytes.NewReader(raw))
	dec.UseNumber()
	var v any
	if err := dec.Decode(&v); err != nil {
		return `{"error":"결과를 만들지 못했다"}`
	}
	for _, step := range []struct{ items, chars int }{{50, 2000}, {20, 1000}, {10, 500}, {5, 300}, {2, 200}} {
		note := "결과가 길어 줄였다. 목록은 앞의 " + strconv.Itoa(step.items) + "개까지다. 더 보려면 범위를 좁혀 다시 묻는다"
		if b, err := json.Marshal(map[string]any{"truncated": note, "result": shorten(v, step.items, step.chars)}); err == nil && len(b) <= mcpResultMax {
			return string(b)
		}
	}
	return `{"truncated":"결과가 너무 길어 싣지 못했다. 범위를 좁혀 다시 묻는다"}`
}

// shorten 은 목록을 items 개, 글을 chars 자까지 줄인 사본을 준다.
func shorten(v any, items, chars int) any {
	switch x := v.(type) {
	case []any:
		out := make([]any, 0, min(len(x), items))
		for _, e := range x[:min(len(x), items)] {
			out = append(out, shorten(e, items, chars))
		}
		return out
	case map[string]any:
		out := make(map[string]any, len(x))
		for k, e := range x {
			out[k] = shorten(e, items, chars)
		}
		return out
	case string:
		if r := []rune(x); len(r) > chars {
			return string(r[:chars]) + "…"
		}
	}
	return v
}

func writeRPC(w http.ResponseWriter, id json.RawMessage, result any, e *rpcError) {
	body := map[string]any{"jsonrpc": "2.0", "id": id}
	if id == nil {
		body["id"] = nil
	}
	if e != nil {
		body["error"] = e
	} else {
		body["result"] = result
	}
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	_ = json.NewEncoder(w).Encode(body)
}

// ── 도구 ─────────────────────────────────────────────────────────────────────

// get 은 화면용 처리 함수를 같은 권한으로 부른다.
func (s *Server) get(ctx context.Context, f func(*http.Request) (any, error), q url.Values, uid string) (any, error) {
	r, err := http.NewRequestWithContext(ctx, http.MethodGet, "/?"+q.Encode(), nil)
	if err != nil {
		return nil, err
	}
	if uid != "" {
		r.SetPathValue("uid", uid)
	}
	return f(r)
}

func setIf(q url.Values, k, v string) {
	if v != "" {
		q.Set(k, v)
	}
}

func limitArg(a mcpArgs) string {
	n, ok := a["limit"].(float64)
	if !ok || n < 1 {
		return fmt.Sprint(mcpListDefault)
	}
	return fmt.Sprint(min(int(n), mcpListMax))
}

// link 는 사람이 같은 것을 여는 화면 주소다.
func (s *Server) link(path string, at string) string {
	if s.PublicURL == "" {
		return ""
	}
	u := strings.TrimRight(s.PublicURL, "/") + path
	if at != "" {
		u += "?at=" + url.QueryEscape(at)
	}
	return u
}

// resolve 는 uid, 또는 종류·네임스페이스·이름으로 리소스 하나를 찾는다.
func (s *Server) resolve(ctx context.Context, a mcpArgs) (string, error) {
	if uid := a.str("uid"); uid != "" {
		return uid, nil
	}
	kind, name := a.str("kind"), a.str("name")
	if kind == "" || name == "" {
		return "", badRequest("uid, 또는 kind 와 name 이 필요하다")
	}
	q := url.Values{"kind": {kind}, "q": {name}, "limit": {"5000"}} // 이름의 일부로 찾으므로 넉넉히 받아 정확한 것을 고른다
	setIf(q, "namespace", a.str("namespace"))
	setIf(q, "at", a.str("at"))
	out, err := s.get(ctx, s.resources, q, "")
	if err != nil {
		return "", err
	}
	items, ok := pageItems(out)
	if !ok {
		return "", errors.New("목록의 모양이 다르다")
	}
	uid, in := "", []string{}
	for _, r := range items {
		if r.Name == name && (a.str("namespace") == "" || r.Namespace == a.str("namespace")) {
			uid, in = r.UID, append(in, r.Namespace)
		}
	}
	switch {
	case uid == "":
		return "", store.ErrNotFound
	case len(in) > 1:
		// 아무것이나 고르면 다른 팀의 리소스를 두고 답하게 된다
		slices.Sort(in)
		return "", badRequest("같은 이름이 여러 네임스페이스에 있다. namespace 를 정해 다시 부른다: " + strings.Join(in, ", "))
	}
	return uid, nil
}

func pageItems(out any) ([]Resource, bool) {
	m, ok := out.(map[string]any)
	if !ok {
		return nil, false
	}
	items, ok := m["items"].([]Resource)
	return items, ok
}

func (s *Server) toolFind(ctx context.Context, a mcpArgs) (any, error) {
	q := url.Values{"limit": {limitArg(a)}}
	setIf(q, "kind", a.str("kind"))
	setIf(q, "namespace", a.str("namespace"))
	setIf(q, "status", a.str("status"))
	setIf(q, "q", a.str("query"))
	setIf(q, "label", a.str("label"))
	setIf(q, "annotation", a.str("annotation"))
	setIf(q, "image", a.str("image"))
	setIf(q, "node", a.str("node"))
	setIf(q, "at", a.str("at"))
	out, err := s.get(ctx, s.resources, q, "")
	if err != nil {
		return nil, err
	}
	list, ok := pageItems(out)
	if !ok {
		return out, nil
	}
	page, _ := out.(map[string]any)
	items := make([]map[string]any, 0, len(list))
	for _, r := range list {
		items = append(items, map[string]any{
			"uid": r.UID, "kind": r.Kind, "namespace": r.Namespace, "name": r.Name,
			"status": r.Status, "reason": r.Reason, "link": s.link("/inspect/"+r.UID, a.str("at")),
		})
	}
	return map[string]any{"at": page["at"], "total": page["total"], "items": items}, nil
}

func (s *Server) toolState(ctx context.Context, a mcpArgs) (any, error) {
	uid, err := s.resolve(ctx, a)
	if err != nil {
		return nil, err
	}
	q := url.Values{}
	setIf(q, "at", a.str("at"))
	out, err := s.get(ctx, s.resource, q, uid)
	if err != nil {
		return nil, err
	}
	return map[string]any{"link": s.link("/inspect/"+uid, a.str("at")), "state": out}, nil
}

func (s *Server) toolChanges(ctx context.Context, a mcpArgs) (any, error) {
	uid, err := s.resolve(ctx, a)
	if err != nil {
		return nil, err
	}
	q := url.Values{"uid": {uid}, "limit": {limitArg(a)}}
	setIf(q, "from", a.str("from"))
	setIf(q, "to", a.str("to"))
	out, err := s.get(ctx, s.changes, q, "")
	if err != nil {
		return nil, err
	}
	return map[string]any{"link": s.link("/inspect/"+uid, ""), "changes": out}, nil
}

func (s *Server) toolStory(ctx context.Context, a mcpArgs) (any, error) {
	uid, err := s.resolve(ctx, a)
	if err != nil {
		return nil, err
	}
	q := url.Values{}
	setIf(q, "from", a.str("from"))
	setIf(q, "to", a.str("to"))
	out, err := s.get(ctx, s.story, q, uid)
	if err != nil {
		return nil, err
	}
	return map[string]any{"link": s.link("/inspect/"+uid, a.str("to")), "story": out}, nil
}

func (s *Server) toolRollouts(ctx context.Context, a mcpArgs) (any, error) {
	q := url.Values{}
	setIf(q, "namespace", a.str("namespace"))
	setIf(q, "from", a.str("from"))
	setIf(q, "to", a.str("to"))
	out, err := s.get(ctx, s.rollouts, q, "")
	if err != nil {
		return nil, err
	}
	return map[string]any{"link": s.link("/rollouts", ""), "rollouts": out}, nil
}

func (s *Server) toolIncidents(ctx context.Context, a mcpArgs) (any, error) {
	q := url.Values{}
	setIf(q, "namespace", a.str("namespace"))
	setIf(q, "from", a.str("from"))
	setIf(q, "to", a.str("to"))
	out, err := s.get(ctx, s.incidents, q, "")
	if err != nil {
		return nil, err
	}
	return map[string]any{"link": s.link("/incidents", ""), "incidents": out}, nil
}

func (s *Server) toolEvidence(ctx context.Context, a mcpArgs) (any, error) {
	q := url.Values{}
	setIf(q, "root", a.str("root"))
	setIf(q, "start", a.str("start"))
	setIf(q, "end", a.str("end"))
	out, err := s.get(ctx, s.incidentEvidence, q, "")
	if err != nil {
		return nil, err
	}
	return map[string]any{"link": s.link("/incidents", ""), "evidence": out}, nil
}

func (s *Server) toolProblems(ctx context.Context, a mcpArgs) (any, error) {
	q := url.Values{}
	setIf(q, "namespace", a.str("namespace"))
	setIf(q, "at", a.str("at"))
	out, err := s.get(ctx, s.problemContext, q, "")
	if err != nil {
		return nil, err
	}
	return map[string]any{"link": s.link("/", a.str("at")), "problems": out}, nil
}
