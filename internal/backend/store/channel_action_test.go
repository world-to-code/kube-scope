package store

import (
	"encoding/json"
	"strings"
	"testing"
)

// 정책 제안 버튼(policy_)도 받는다. 값은 id·틀·값 JSON 이라 500자까지, 넘으면 버린다 (잘린 값은 챗봇이 거절한다).
func TestCleanActionsPolicy(t *testing.T) {
	value := `{"i":"e3d669c0ab85","t":"exec-deny","v":["base64"]}`
	in := Incoming{Origin: json.RawMessage(`{"channel":"C1","ts":"1.2"}`), Actions: []BotAction{
		{ID: "policy_approve", Value: value, Label: "차단으로 PR", Style: "primary"},
		{ID: "policy_ignore", Value: value, Label: "무시"},
		{ID: "policy_approve", Value: strings.Repeat("x", actionValueMax+1), Label: "너무 김"},
		{ID: "policyx", Value: "x", Label: "이상한 이름"},
	}}
	in.cleanActions()
	if len(in.Actions) != 2 || in.Actions[0].ID != "policy_approve" || in.Actions[0].Value != value || in.Actions[1].ID != "policy_ignore" {
		t.Fatalf("%+v", in.Actions)
	}
}
