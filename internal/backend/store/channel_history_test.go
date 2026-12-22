package store

import (
	"strings"
	"testing"
	"unicode/utf8"
)

func TestThreadHistoryNamesOnlyBotOrPerson(t *testing.T) {
	got := threadHistory([]historyRow{
		{kind: "alert", title: "경고 · demo-app 재시작", body: "재시작 5회\n  demo/demo-app"},
		{kind: "question", title: "OOM 같은데…", body: "OOM 같은데 한도 올리면 돼?"},
		{kind: "answer", title: "답", body: ""},
		{kind: "question", title: "메모리는?", body: "메모리는?"},
		{kind: "bot", title: "", body: ""},
	})
	want := "봇: 경고 · demo-app 재시작 / 재시작 5회 demo/demo-app\n사람: OOM 같은데 한도 올리면 돼?\n봇: 답\n사람: 메모리는?"
	if got != want {
		t.Errorf("앞 글:\n%s\n바람:\n%s", got, want)
	}
	if threadHistory(nil) != "" {
		t.Error("앞 글이 없으면 빈 글")
	}
}

func TestThreadHistoryKeepsOpeningPostAndLatest(t *testing.T) {
	rows := []historyRow{{kind: "alert", title: "알림 첫 글"}}
	for i := 0; i < 200; i++ {
		rows = append(rows, historyRow{kind: "question", body: strings.Repeat("가", 100) + " 끝" + string(rune('A'+i%26))})
	}
	got := threadHistory(rows)
	if n := utf8.RuneCountInString(got); n > historyMax {
		t.Fatalf("길이 %d", n)
	}
	if !strings.HasPrefix(got, "봇: 알림 첫 글\n(중간 글 ") || !strings.HasSuffix(got, rows[len(rows)-1].body) {
		t.Errorf("첫 글과 마지막 글: %q … %q", got[:60], got[len(got)-60:])
	}
}
