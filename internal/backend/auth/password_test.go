package auth

import (
	"strings"
	"testing"
)

func TestPassword(t *testing.T) {
	const good = "맑은 날에는 산책을 오래 한다"
	a, b := hashPassword(good), hashPassword(good)
	if a == b || strings.Contains(a, good) || !strings.HasPrefix(a, "$argon2id$v=19$m=19456,t=2,p=1$") {
		t.Fatalf("해시가 다르다: %s", a)
	}
	if !verifyPassword(a, good) || verifyPassword(a, good+" ") {
		t.Fatal("비밀번호 확인이 틀렸다")
	}
	for _, v := range []string{"", "x", "$argon2id$v=19$m=19456,t=2,p=1$$", "$argon2i$" + a[10:], strings.Replace(a, "m=19456", "m=99999999", 1), strings.Replace(a, "t=2", "t=0", 1)} {
		if verifyPassword(v, good) || verifyPassword(v, "") {
			t.Errorf("잘못된 해시를 받았다: %q", v)
		}
	}
	for name, v := range map[string]string{
		"짧음": "short-password", "김": strings.Repeat("abcdefgh", 17), "반복": strings.Repeat("ab", 10), "아이디 포함": "my-KIM.dev-password", "깨진 글자": "abcdefghijklmnop\xff",
	} {
		if _, err := newPassword("kim.dev", v); err == nil {
			t.Errorf("%s: 받았다", name)
		}
	}
	// 같은 글자를 다르게 조합해 입력해도 같은 비밀번호다.
	x, err1 := newPassword("kim", "한글로 쓴 아주 긴 비밀번호입니다")
	y, err2 := newPassword("kim", "한글로 쓴 아주 긴 비밀번호입니다")
	if err1 != nil || err2 != nil || x != y {
		t.Errorf("%q %q %v %v", x, y, err1, err2)
	}
	for v, ok := range map[string]bool{" Kim ": true, "a@b.co": true, "ab": false, "-kim": false, "김철수": false, "a b c": false} {
		if _, got := cleanLogin(v); got != ok {
			t.Errorf("아이디 %q: %v", v, got)
		}
	}
}
