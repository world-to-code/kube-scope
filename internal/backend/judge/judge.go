// Package judge 는 터미널에서 친 명령으로 그 세션이 평소와 다르거나 위험한지 판단한다.
//
// 규칙에 걸려 막힌 것만 문제로 보던 것을 넓힌다: 막지 않은 명령도 다른 프로세스를 죽이거나, 기록을 지우거나, 권한·시스템을 바꾸거나,
// 비밀을 읽거나, 명령을 감싸 숨기면 점수가 오른다. 세션 점수가 0.5 를 넘으면 이상, 0.8 을 넘으면 심각이다.
// 셸 내장 명령(kill, history)은 새 프로그램 실행으로 잡히지 않아 Tetragon 에는 안 남지만, 친 글자로는 보인다.
// 설계: langGraph docs/runtime-anomaly-judgement-design.md 3-3. 점수 표는 kube-chatops ml/policy-learn 의 risk.py 분류와 맞춘다.
package judge

import (
	"regexp"
	"sort"
	"strings"
)

// 판단 단계
const (
	LevelAnomalous = "anomalous" // 0.5 이상
	LevelCritical  = "critical"  // 0.8 이상
)

const (
	anomalous = 0.5
	critical  = 0.8
)

// Signal 은 명령에서 찾은 위험 신호 하나다.
type Signal struct {
	Code  string  `json:"code"`
	Score float64 `json:"score"`
	Text  string  `json:"text"`  // 사람이 읽는 이유
	Match string  `json:"match"` // 걸린 명령 조각
}

type rule struct {
	code  string
	score float64
	text  string
	re    *regexp.Regexp
}

// 명령 이름 (경로를 떼고 본다)
var commandRules = map[string]rule{}

func cmds(code string, score float64, text string, names ...string) {
	for _, n := range names {
		commandRules[n] = rule{code: code, score: score, text: text}
	}
}

func init() {
	cmds("signal", 0.5, "다른 프로세스에 시그널을 보냄 (kill)", "kill", "pkill", "killall", "skill")
	cmds("privesc", 0.5, "권한 상승·격리 우회 도구", "su", "sudo", "doas", "pkexec", "nsenter", "unshare", "chroot", "capsh", "setcap")
	cmds("tamper", 0.5, "소유자·속성 변경", "chown", "chattr", "chgrp")
	cmds("tool", 0.3, "내려받기·원격 접속·스캔 도구", "curl", "wget", "nc", "ncat", "netcat", "socat", "nmap", "ssh", "scp", "sftp", "telnet", "ftp", "tftp", "rsync")
	cmds("package", 0.3, "패키지 설치 도구", "apt", "apt-get", "apk", "yum", "dnf", "microdnf", "zypper", "pip", "pip3", "npm", "gem")
	cmds("debug", 0.3, "프로세스 들여다보기 도구", "gdb", "strace", "ltrace")
	cmds("discovery", 0.05, "둘러보기", "id", "whoami", "uname", "hostname", "ps", "ls", "find", "netstat", "ss", "ip", "ifconfig", "mount", "df", "lsof", "top", "w", "who", "last")
}

// 줄 전체에서 찾는 것
var lineRules = []rule{
	{"reverse-shell", 0.6, "역방향 셸 시도", regexp.MustCompile(`/dev/(tcp|udp)/|bash\s+-i\s*[>&]|mkfifo\s|\bnc\b[^|;]*\s-e\s|\bsocat\b[^|;]*exec:`)},
	{"history", 0.5, "명령 기록 지우기", regexp.MustCompile(`\bhistory\s+-c\b|\bunset\s+HISTFILE\b|HISTFILE=/dev/null|HISTSIZE=0|>\s*~?/?[\w/.]*\.(bash|zsh|sh|ash)_history|\brm\b[^;|]*_history`)},
	{"tamper", 0.5, "권한·시스템 변조 (setuid, 시스템 경로 쓰기)", regexp.MustCompile(`\bchmod\s+(-\w+\s+)*([ugoa]*\+[rwxX]*s|0?[2-7][0-7]{3}\b)|(>|\btee\s+(-a\s+)?)\s*/(etc|usr|bin|sbin|lib|boot)/`)},
	{"delete", 0.5, "시스템 경로 지우기", regexp.MustCompile(`\brm\s+(-\w+\s+)*(/|/\*|/(etc|usr|bin|sbin|lib|lib64|var|app|opt|boot|root|home)(/\S*)?)(\s|$)`)},
	{"secret", 0.4, "비밀 읽기 (토큰, 비밀번호 파일, 환경 변수)", regexp.MustCompile(`/var/run/secrets|/run/secrets|serviceaccount/token|/etc/shadow|/etc/gshadow|\.kube/config|id_(rsa|ed25519)|\.aws/credentials|(^|[;&|]\s*)(env|printenv)\s*($|[;&|])|\bcat\s+\S*\.env\b`)},
	{"encoded", 0.4, "감싼 명령 실행 (base64 풀어 실행, eval)", regexp.MustCompile(`base64\s+(-d|--decode)\b[^;]*\|\s*(ba|da|z)?sh\b|\beval\s|\|\s*(ba|da|z)?sh\s*($|[;&|])|python3?\s+-c\s+\S*(exec|b64decode)`)},
}

var split = regexp.MustCompile(`\|\||&&|[;|&\n]|\$\(|` + "`")

// wrappers 는 실제 명령 앞에 붙는 것이다 (sudo 는 그 자체로 신호라 여기 없다).
// env 는 뒤에 명령이 올 때만 (혼자 쓰면 환경 변수 보기, lineRules 의 secret).
var wrappers = map[string]bool{"exec": true, "nohup": true, "time": true, "timeout": true, "command": true, "builtin": true, "nice": true, "xargs": true}

// Line 은 한 줄에서 찾은 신호다. 같은 줄의 같은 신호는 한 번.
func Line(line string) []Signal {
	out := []Signal{}
	seen := map[string]bool{}
	add := func(r rule, match string) {
		if seen[r.code+"\x00"+match] {
			return
		}
		seen[r.code+"\x00"+match] = true
		out = append(out, Signal{Code: r.code, Score: r.score, Text: r.text, Match: strings.TrimSpace(match)})
	}
	for _, seg := range split.Split(line, -1) {
		fields := strings.Fields(seg)
		for len(fields) > 0 {
			name := fields[0]
			if i := strings.LastIndexByte(name, '/'); i >= 0 {
				name = name[i+1:]
			}
			if strings.Contains(name, "=") { // VAR=값 명령
				fields = fields[1:]
				continue
			}
			if wrappers[name] || (name == "env" && len(fields) > 1) {
				fields = fields[1:]
				for len(fields) > 0 && strings.HasPrefix(fields[0], "-") { // timeout -s 9, nice -n 19 의 옵션
					fields = fields[1:]
				}
				for len(fields) > 0 && isNumberish(fields[0]) {
					fields = fields[1:]
				}
				continue
			}
			if r, ok := commandRules[name]; ok {
				add(r, name)
			}
			break
		}
	}
	for _, r := range lineRules {
		if m := r.re.FindString(line); m != "" {
			add(r, m)
		}
	}
	return out
}

func isNumberish(s string) bool {
	return strings.TrimLeft(s, "0123456789.smhd") == ""
}

// Session 은 터미널 한 세션의 판단이다. 같은 신호는 세션에서 한 번만 센다 (같은 명령을 여러 번 쳐도 점수가 늘지 않게).
// 둘러보기는 다른 명령마다 조금씩, 모두 합쳐 0.2 까지.
type Session struct {
	signals   []Signal
	codes     map[string]float64
	discovery map[string]bool
	level     string
}

func NewSession() *Session {
	return &Session{codes: map[string]float64{}, discovery: map[string]bool{}}
}

// Result 는 한 줄을 더한 뒤의 판단이다.
type Result struct {
	Score   float64
	Level   string   // 지금 단계 ("" 이면 이상 아님)
	Raised  bool     // 이 줄로 단계가 올라갔다 (그때만 알린다)
	New     []Signal // 이 줄에서 처음 나온 신호
	Signals []Signal // 지금까지의 신호 (점수 큰 것부터)
}

// Add 는 친 한 줄을 더한다.
func (s *Session) Add(line string) Result {
	var fresh []Signal
	for _, sig := range Line(line) {
		if sig.Code == "discovery" {
			if !s.discovery[sig.Match] {
				s.discovery[sig.Match] = true
				fresh = append(fresh, sig)
			}
			continue
		}
		if _, ok := s.codes[sig.Code]; ok {
			continue
		}
		s.codes[sig.Code] = sig.Score
		s.signals = append(s.signals, sig)
		fresh = append(fresh, sig)
	}
	score := s.Score()
	level := ""
	switch {
	case score >= critical:
		level = LevelCritical
	case score >= anomalous:
		level = LevelAnomalous
	}
	raised := level != "" && level != s.level
	if raised {
		s.level = level
	}
	all := append([]Signal(nil), s.signals...)
	if n := len(s.discovery); n > 0 {
		names := make([]string, 0, n)
		for k := range s.discovery {
			names = append(names, k)
		}
		sort.Strings(names)
		all = append(all, Signal{Code: "discovery", Score: discoveryScore(n), Text: "둘러보기", Match: strings.Join(names, ", ")})
	}
	sort.SliceStable(all, func(i, j int) bool { return all[i].Score > all[j].Score })
	return Result{Score: score, Level: s.level, Raised: raised, New: fresh, Signals: all}
}

// Score 는 지금까지의 세션 점수다 (0~1).
func (s *Session) Score() float64 {
	total := discoveryScore(len(s.discovery))
	for _, v := range s.codes {
		total += v
	}
	if total > 1 {
		return 1
	}
	return float64(int(total*100+0.5)) / 100
}

func discoveryScore(n int) float64 {
	v := 0.05 * float64(n)
	if v > 0.2 {
		return 0.2
	}
	return v
}
