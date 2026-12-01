package auth

import (
	"crypto/rand"
	"crypto/subtle"
	"encoding/base64"
	"errors"
	"fmt"
	"regexp"
	"strings"
	"unicode/utf8"

	"golang.org/x/crypto/argon2"
	"golang.org/x/text/unicode/norm"
)

// Argon2id 설정 (OWASP 권장: 19MiB, 2회, 병렬 1). 바꿔도 예전 해시는 거기 적힌 값으로 확인한다.
const (
	argonMemory = 19 * 1024
	argonTime   = 2
	argonLanes  = 1
	argonKey    = 32

	// 비밀번호만으로 로그인하므로 길게 받는다 (NIST SP 800-63B). 글자 종류는 강제하지 않는다.
	minPassword = 15
	maxPassword = 128
)

var loginID = regexp.MustCompile(`^[a-z0-9][a-z0-9._@-]{2,63}$`)

func cleanLogin(v string) (string, bool) {
	v = strings.ToLower(strings.TrimSpace(v))
	return v, loginID.MatchString(v)
}

// cleanPassword 는 입력기나 운영체제에 따라 다르게 조합된 같은 글자를 맞춘다.
func cleanPassword(v string) (string, bool) {
	if len(v) > 4*maxPassword || !utf8.ValidString(v) {
		return "", false
	}
	v = norm.NFC.String(v)
	return v, v != "" && utf8.RuneCountInString(v) <= maxPassword
}

// newPassword 는 새로 정할 비밀번호를 확인한다.
func newPassword(login, v string) (string, error) {
	v, ok := cleanPassword(v)
	distinct := map[rune]bool{}
	for _, r := range v {
		distinct[r] = true
	}
	switch {
	case !ok || utf8.RuneCountInString(v) < minPassword:
		return "", fmt.Errorf("비밀번호는 %d~%d자여야 합니다", minPassword, maxPassword)
	case len(distinct) < 5:
		return "", errors.New("같은 글자가 너무 많이 반복됩니다")
	case strings.Contains(strings.ToLower(v), login):
		return "", errors.New("비밀번호에 아이디를 넣을 수 없습니다")
	}
	return v, nil
}

func hashPassword(password string) string {
	salt := make([]byte, 16)
	if _, err := rand.Read(salt); err != nil {
		panic(err) // 난수를 못 만들면 안전하게 저장할 수 없다
	}
	key := argon2.IDKey([]byte(password), salt, argonTime, argonMemory, argonLanes, argonKey)
	enc := base64.RawStdEncoding
	return fmt.Sprintf("$argon2id$v=%d$m=%d,t=%d,p=%d$%s$%s", argon2.Version, argonMemory, argonTime, argonLanes, enc.EncodeToString(salt), enc.EncodeToString(key))
}

func verifyPassword(encoded, password string) bool {
	p := strings.Split(encoded, "$")
	if len(p) != 6 || p[1] != "argon2id" || p[2] != fmt.Sprintf("v=%d", argon2.Version) {
		return false
	}
	var m, t uint32
	var lanes uint8
	if _, err := fmt.Sscanf(p[3], "m=%d,t=%d,p=%d", &m, &t, &lanes); err != nil || t == 0 || lanes == 0 || m > 256*1024 || t > 10 {
		return false
	}
	salt, err1 := base64.RawStdEncoding.DecodeString(p[4])
	want, err2 := base64.RawStdEncoding.DecodeString(p[5])
	if err1 != nil || err2 != nil || len(want) < 16 {
		return false
	}
	got := argon2.IDKey([]byte(password), salt, t, m, lanes, uint32(len(want)))
	return subtle.ConstantTimeCompare(got, want) == 1
}
