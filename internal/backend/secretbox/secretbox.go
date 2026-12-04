// Package secretbox 는 다시 꺼내 써야 하는 비밀(GitHub App 의 개인 키 등)을 DB 에 두기 전에 암호화한다.
//
// 비밀번호나 토큰처럼 맞는지만 확인하면 되는 값은 해시로 둔다 (store 의 key_hash). 여기는 그럴 수 없는 값만 온다:
// 서명하려면 원문이 필요하다. 그래서 되돌릴 수 있게 암호화하되 열쇠(SECRET_KEY)는 DB 밖(환경 변수)에 둔다.
// DB 덤프만으로는 풀 수 없고, 열쇠만으로도 풀 것이 없다.
//
// AES-256-GCM. 값마다 nonce 를 새로 뽑고, 용도(aad)를 함께 묶어 다른 칸에 옮겨 넣은 값은 풀리지 않는다.
package secretbox

import (
	"crypto/aes"
	"crypto/cipher"
	"crypto/rand"
	"encoding/base64"
	"errors"
	"fmt"
)

// ErrOpen 은 풀지 못했다는 뜻이다: 열쇠가 바뀌었거나 값이 바뀌었거나 다른 용도의 값이다.
var ErrOpen = errors.New("암호화된 값을 풀 수 없다 (SECRET_KEY 가 바뀌었거나 값이 손상됐다)")

const version = 1

// Box 는 열쇠 하나로 값을 잠그고 푼다.
type Box struct{ aead cipher.AEAD }

// New 는 base64 로 적은 32바이트 열쇠로 Box 를 만든다 (openssl rand -base64 32).
func New(key string) (*Box, error) {
	raw, err := base64.StdEncoding.DecodeString(key)
	if err != nil {
		if raw, err = base64.RawURLEncoding.DecodeString(key); err != nil {
			return nil, errors.New("SECRET_KEY 는 base64 여야 한다 (openssl rand -base64 32)")
		}
	}
	if len(raw) != 32 {
		return nil, fmt.Errorf("SECRET_KEY 는 32바이트여야 한다 (지금 %d바이트. openssl rand -base64 32)", len(raw))
	}
	block, err := aes.NewCipher(raw)
	if err != nil {
		return nil, err
	}
	aead, err := cipher.NewGCM(block)
	if err != nil {
		return nil, err
	}
	return &Box{aead: aead}, nil
}

// Seal 은 값을 잠근다. purpose 는 이 값이 놓일 자리다 (예: "github_app.private_key").
func (b *Box) Seal(plain []byte, purpose string) ([]byte, error) {
	nonce := make([]byte, b.aead.NonceSize())
	if _, err := rand.Read(nonce); err != nil {
		return nil, err
	}
	out := append([]byte{version}, nonce...)
	return b.aead.Seal(out, nonce, plain, []byte(purpose)), nil
}

// Open 은 Seal 한 값을 푼다. purpose 가 다르면 ErrOpen.
func (b *Box) Open(sealed []byte, purpose string) ([]byte, error) {
	n := b.aead.NonceSize()
	if len(sealed) < 1+n+b.aead.Overhead() || sealed[0] != version {
		return nil, ErrOpen
	}
	plain, err := b.aead.Open(nil, sealed[1:1+n], sealed[1+n:], []byte(purpose))
	if err != nil {
		return nil, ErrOpen
	}
	return plain, nil
}
