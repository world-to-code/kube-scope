package live

import (
	"strings"
	"unicode/utf8"
)

// 터미널에 입력한 것을 줄 단위로 모은다. 감사 기록에 남기려는 것이며 셸이 실제로 실행한 명령과 똑같지는 않다:
// 탭 완성, 방향키로 고친 것, 기록에서 꺼낸 명령(Ctrl-R)은 화면에만 보이고 입력에는 없다. 그런 줄은 Approx 로 표시한다.
// 출력은 보지 않는다 (Secret 값 같은 것이 섞인다).

const maxCommandRunes = 2000

// CommandLine 은 Enter 로 끝낸 한 줄이다.
type CommandLine struct {
	Text      string
	Approx    bool // 탭, 방향키, 제어 키를 써서 실제 명령과 다를 수 있다
	Cancelled bool // Ctrl-C 로 버렸다
}

type cmdRecorder struct {
	emit    func(CommandLine)
	buf     []rune
	approx  bool
	pending []byte // 아직 끝나지 않은 UTF-8 글자
	esc     int    // 0: 보통, 1: ESC 다음, 2: CSI 안, 3: SS3 다음 한 글자
	csi     []byte
	lastCR  bool
	pasting bool
}

func newCmdRecorder(emit func(CommandLine)) *cmdRecorder { return &cmdRecorder{emit: emit} }

func (r *cmdRecorder) flush(cancelled bool) {
	text := strings.TrimSpace(string(r.buf))
	if text != "" {
		r.emit(CommandLine{Text: text, Approx: r.approx, Cancelled: cancelled})
	}
	r.buf, r.approx = r.buf[:0], false
}

func (r *cmdRecorder) add(c rune) {
	if len(r.buf) >= maxCommandRunes {
		r.approx = true
		return
	}
	r.buf = append(r.buf, c)
}

// Write 는 화면에서 온 입력을 받는다. 오류는 없다.
func (r *cmdRecorder) Write(p []byte) (int, error) {
	data := append(r.pending, p...)
	r.pending = nil
	for len(data) > 0 {
		b := data[0]
		switch r.esc {
		case 1:
			data = data[1:]
			switch b {
			case '[':
				r.esc, r.csi = 2, r.csi[:0]
			case 'O':
				r.esc = 3
			default: // Alt 와 함께 누른 키
				r.esc, r.approx = 0, true
			}
			continue
		case 2:
			data = data[1:]
			if b >= 0x40 && b <= 0x7e { // CSI 의 끝
				r.esc = 0
				switch string(r.csi) + string(b) {
				case "200~":
					r.pasting = true
				case "201~":
					r.pasting = false
				default: // 방향키 등
					r.approx = true
				}
			} else if len(r.csi) < 16 {
				r.csi = append(r.csi, b)
			}
			continue
		case 3:
			data = data[1:]
			r.esc, r.approx = 0, true
			continue
		}
		if b < 0x20 || b == 0x7f {
			data = data[1:]
			cr := r.lastCR
			r.lastCR = b == '\r'
			switch b {
			case '\r':
				r.flush(false)
			case '\n':
				if !cr {
					r.flush(false)
				}
			case 0x7f, 0x08: // 지우기
				if len(r.buf) > 0 {
					r.buf = r.buf[:len(r.buf)-1]
				}
			case 0x03: // Ctrl-C
				r.flush(true)
			case 0x15: // Ctrl-U
				r.buf = r.buf[:0]
			case 0x17: // Ctrl-W: 앞 단어 지우기
				t := strings.TrimRight(string(r.buf), " ")
				if i := strings.LastIndex(t, " "); i >= 0 {
					r.buf = []rune(t[:i+1])
				} else {
					r.buf = r.buf[:0]
				}
			case 0x1b:
				r.esc = 1
			case '\t':
				if r.pasting {
					r.add('\t')
				} else {
					r.approx = true // 완성된 글자는 출력에만 있다
				}
			default:
				r.approx = true
			}
			continue
		}
		r.lastCR = false
		if !utf8.FullRune(data) {
			r.pending = append([]byte(nil), data...)
			break
		}
		c, n := utf8.DecodeRune(data)
		data = data[n:]
		r.add(c)
	}
	return len(p), nil
}
