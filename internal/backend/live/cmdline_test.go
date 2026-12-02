package live

import (
	"reflect"
	"testing"
)

func TestCmdRecorder(t *testing.T) {
	for _, c := range []struct {
		name string
		in   []string
		want []CommandLine
	}{
		{"한 줄", []string{"ls -al\r"}, []CommandLine{{Text: "ls -al"}}},
		{"나눠서 와도", []string{"ec", "ho hi", "\r"}, []CommandLine{{Text: "echo hi"}}},
		{"지우기", []string{"lss\x7f -l\r"}, []CommandLine{{Text: "ls -l"}}},
		{"빈 줄은 남기지 않는다", []string{"\r\r  \r"}, nil},
		{"CRLF 는 한 번", []string{"a\r\nb\n"}, []CommandLine{{Text: "a"}, {Text: "b"}}},
		{"Ctrl-C", []string{"rm -rf /tmp/x\x03"}, []CommandLine{{Text: "rm -rf /tmp/x", Cancelled: true}}},
		{"Ctrl-U", []string{"secret\x15ls\r"}, []CommandLine{{Text: "ls"}}},
		{"Ctrl-W", []string{"cat foo bar\x17baz\r"}, []CommandLine{{Text: "cat foo baz"}}},
		{"방향키는 정확하지 않다고 표시", []string{"ls\x1b[D\x1b[Ca\r", "pwd\r"}, []CommandLine{{Text: "lsa", Approx: true}, {Text: "pwd"}}},
		{"탭 완성", []string{"cat /et\t\r"}, []CommandLine{{Text: "cat /et", Approx: true}}},
		{"붙여 넣기 표시는 빼고, 안의 줄은 각각", []string{"\x1b[200~a\rb\x1b[201~\r"}, []CommandLine{{Text: "a"}, {Text: "b"}}},
		{"한글이 나뉘어 와도", []string{"echo \xec\x95", "\x88\xeb\x85\x95\r"}, []CommandLine{{Text: "echo 안녕"}}},
		{"Enter 없이 끝난 것은 남기지 않는다", []string{"half"}, nil},
	} {
		var got []CommandLine
		r := newCmdRecorder(func(l CommandLine) { got = append(got, l) })
		for _, p := range c.in {
			_, _ = r.Write([]byte(p))
		}
		if !reflect.DeepEqual(got, c.want) {
			t.Errorf("%s: %+v, 기대 %+v", c.name, got, c.want)
		}
	}
	var got []CommandLine
	r := newCmdRecorder(func(l CommandLine) { got = append(got, l) })
	long := make([]byte, maxCommandRunes+10)
	for i := range long {
		long[i] = 'x'
	}
	_, _ = r.Write(append(long, '\r'))
	if len(got) != 1 || len([]rune(got[0].Text)) != maxCommandRunes || !got[0].Approx {
		t.Errorf("너무 긴 줄: %d", len(got))
	}
}
