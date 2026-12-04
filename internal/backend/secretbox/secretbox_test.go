package secretbox

import (
	"bytes"
	"encoding/base64"
	"errors"
	"testing"
)

func key(b byte) string { return base64.StdEncoding.EncodeToString(bytes.Repeat([]byte{b}, 32)) }

func TestSealOpen(t *testing.T) {
	box, err := New(key(1))
	if err != nil {
		t.Fatal(err)
	}
	a, _ := box.Seal([]byte("pem"), "github_app.private_key")
	b, _ := box.Seal([]byte("pem"), "github_app.private_key")
	if bytes.Equal(a, b) || bytes.Contains(a, []byte("pem")) {
		t.Fatal("같은 값도 매번 다르게 잠겨야 하고 원문이 보이면 안 된다")
	}
	if got, err := box.Open(a, "github_app.private_key"); err != nil || string(got) != "pem" {
		t.Fatalf("%q %v", got, err)
	}
	// 다른 자리의 값으로 옮겨 넣으면 풀리지 않는다
	if _, err := box.Open(a, "github_app.webhook_secret"); !errors.Is(err, ErrOpen) {
		t.Errorf("다른 용도: %v", err)
	}
	a[len(a)-1] ^= 1
	if _, err := box.Open(a, "github_app.private_key"); !errors.Is(err, ErrOpen) {
		t.Errorf("바뀐 값: %v", err)
	}
	other, _ := New(key(2))
	if _, err := other.Open(b, "github_app.private_key"); !errors.Is(err, ErrOpen) {
		t.Errorf("다른 열쇠: %v", err)
	}
	if _, err := box.Open([]byte{1, 2}, "x"); !errors.Is(err, ErrOpen) {
		t.Errorf("짧은 값: %v", err)
	}
}

func TestNewRejectsBadKeys(t *testing.T) {
	for _, k := range []string{"", "not base64!", base64.StdEncoding.EncodeToString([]byte("short"))} {
		if _, err := New(k); err == nil {
			t.Errorf("%q 를 받았다", k)
		}
	}
}
