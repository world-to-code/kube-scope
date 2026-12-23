package auth

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"sync"
	"time"

	"github.com/world-to-code/kube-scope/internal/backend/store"
)

const (
	localPath = "/api/v1/auth/local/"
	// 해시 하나에 19MiB 를 쓴다. 로그인 요청이 몰려도 메모리가 넘치지 않게 한다.
	maxHashing  = 2
	hashingWait = 3 * time.Second
)

// Accounts 는 자체 로그인의 저장소다.
type Accounts interface {
	// LocalAccount 는 사용 중지되지 않은 계정이다. 없으면 store.ErrNotFound.
	LocalAccount(ctx context.Context, login string) (store.LocalAccount, error)
	LocalAccountOf(ctx context.Context, user string) (store.LocalAccount, error)
	// ReserveLogin 은 비밀번호를 확인하기 전에 시도를 센다. 잠시 막혔으면 false.
	ReserveLogin(ctx context.Context, login string) (bool, error)
	// StartLocalSession 은 비밀번호가 그대로일 때만 세션을 만들고 로그인을 기록한다.
	StartLocalSession(ctx context.Context, idHash []byte, v store.Session, passwordHash string) error
	InviteUsable(ctx context.Context, token string) (bool, error)
	SetupLocal(ctx context.Context, token, login, passwordHash string) (store.LocalAccount, error)
	ChangePassword(ctx context.Context, a store.LocalAccount, newHash string) error
	// AuditLoginFailure 는 실패한 로그인을 감사 기록에 남긴다. user 는 있는 계정일 때만 채운다.
	AuditLoginFailure(ctx context.Context, user, login, reason string) error
}

type local struct {
	accounts Accounts
	hashing  chan struct{}
	dummy    func() string
}

// UseLocal 은 자체 로그인의 저장소를 정한다. 자체 로그인을 쓸 때는 Routes 보다 먼저 불러야 한다.
func (a *Auth) UseLocal(accounts Accounts) {
	a.local = &local{accounts: accounts, hashing: make(chan struct{}, maxHashing),
		// 없는 아이디도 똑같이 계산해, 걸리는 시간으로 아이디가 있는지 알 수 없게 한다.
		dummy: sync.OnceValue(func() string { return hashPassword(random()) })}
}

var errBusy = errors.New("로그인 요청이 많다")

// compute 는 동시에 계산하는 해시의 수를 제한한다.
func (l *local) compute(ctx context.Context, f func()) error {
	t := time.NewTimer(hashingWait)
	defer t.Stop()
	select {
	case l.hashing <- struct{}{}:
		defer func() { <-l.hashing }()
		f()
		return nil
	case <-ctx.Done():
		return errBusy
	case <-t.C:
		return errBusy
	}
}

type localInput struct {
	Login, Password, Token, Current string
}

// localHandler 는 자체 로그인 요청의 공통 부분이다. 로그인 전에도 다른 사이트의 요청은 받지 않는다:
// 공격자의 계정으로 몰래 로그인시키는 것을 막는다.
func (a *Auth) localHandler(f func(http.ResponseWriter, *http.Request, localInput) error) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Origin") != a.cfg.PublicURL {
			writeJSON(w, http.StatusForbidden, errorBody("bad_origin", "다른 사이트에서 온 요청입니다"))
			return
		}
		ctx, cancel := context.WithTimeout(r.Context(), 15*time.Second)
		defer cancel()
		var in localInput
		d := json.NewDecoder(http.MaxBytesReader(w, r.Body, 4<<10))
		d.DisallowUnknownFields()
		if d.Decode(&in) != nil || d.More() {
			writeJSON(w, http.StatusBadRequest, errorBody("bad_request", "입력값이 올바르지 않습니다"))
			return
		}
		err := f(w, r.WithContext(ctx), in)
		switch {
		case err == nil:
			w.Header().Set("Cache-Control", "no-store")
			w.WriteHeader(http.StatusNoContent)
		case errors.Is(err, errBadLogin):
			writeJSON(w, http.StatusUnauthorized, errorBody("bad_login", "아이디나 비밀번호가 맞지 않습니다"))
		case errors.Is(err, errBlocked):
			writeJSON(w, http.StatusTooManyRequests, errorBody("too_many_attempts", "시도가 너무 많아 잠시 막혔습니다. 최대 15분 뒤 다시 시도하세요"))
		case errors.Is(err, errBusy):
			writeJSON(w, http.StatusServiceUnavailable, errorBody("busy", "로그인 요청이 많습니다. 잠시 뒤 다시 시도하세요"))
		case errors.Is(err, errInvite):
			writeJSON(w, http.StatusNotFound, errorBody("not_found", "쓸 수 없는 초대입니다"))
		case errors.Is(err, store.ErrLoginTaken):
			writeJSON(w, http.StatusConflict, errorBody("login_taken", "쓸 수 없는 아이디입니다. 다른 아이디를 정하세요"))
		default:
			var bad invalid
			if errors.As(err, &bad) {
				writeJSON(w, http.StatusBadRequest, errorBody("bad_request", string(bad)))
				return
			}
			a.log.Error("자체 로그인 오류", "path", r.URL.Path, "error", err)
			writeJSON(w, http.StatusServiceUnavailable, errorBody("auth_unavailable", "처리하지 못했습니다. 잠시 뒤 다시 시도하세요"))
		}
	}
}

var (
	errBadLogin = errors.New("아이디나 비밀번호가 다르다")
	errBlocked  = errors.New("시도가 너무 많다")
	errInvite   = errors.New("쓸 수 없는 초대")
)

// invalid 는 사용자에게 그대로 보여 줄 입력 오류다.
type invalid string

func (e invalid) Error() string { return string(e) }

// check 는 시도를 먼저 센 뒤 비밀번호를 확인한다. 나중에 세면 동시에 여러 번 보내 제한을 피할 수 있다.
func (a *Auth) check(ctx context.Context, login, password string, acc store.LocalAccount, found bool) error {
	encoded := acc.Hash
	if !found {
		encoded = a.local.dummy()
	}
	match := false
	var reserveErr error
	err := a.local.compute(ctx, func() {
		ok, err := a.local.accounts.ReserveLogin(ctx, login)
		if err != nil || !ok {
			reserveErr = err
			if err == nil {
				reserveErr = errBlocked
			}
			return
		}
		match = verifyPassword(encoded, password)
	})
	if err = errors.Join(err, reserveErr); err != nil {
		return err
	}
	if !found || !match {
		return errBadLogin
	}
	return nil
}

func (a *Auth) localLogin(w http.ResponseWriter, r *http.Request, in localInput) error {
	login, ok1 := cleanLogin(in.Login)
	password, ok2 := cleanPassword(in.Password)
	if !ok1 || !ok2 {
		return errBadLogin
	}
	acc, err := a.local.accounts.LocalAccount(r.Context(), login)
	if err != nil && !errors.Is(err, store.ErrNotFound) {
		return err
	}
	found := err == nil
	if err := a.check(r.Context(), login, password, acc, found); err != nil {
		if errors.Is(err, errBadLogin) || errors.Is(err, errBlocked) {
			// 아이디 칸에 비밀번호를 잘못 넣는 일이 있어 입력값은 남기지 않는다. 있는 계정이면 그 계정으로 남긴다.
			a.log.Warn("자체 로그인 실패", "reason", err.Error())
			user, name, reason := "", "", "bad_login"
			if found {
				user, name = acc.User, acc.Login
			}
			if errors.Is(err, errBlocked) {
				reason = "blocked"
			}
			if aerr := a.local.accounts.AuditLoginFailure(r.Context(), user, name, reason); aerr != nil {
				a.log.Error("로그인 실패 기록", "error", aerr)
			}
		}
		return err
	}
	return a.startLocal(w, r, acc)
}

func (a *Auth) startLocal(w http.ResponseWriter, r *http.Request, acc store.LocalAccount) error {
	token := random()
	v := store.Session{Issuer: store.LocalIssuer, Subject: acc.User, Username: acc.Login, ExpiresAt: a.now().Add(sessionTTL)}
	err := a.local.accounts.StartLocalSession(r.Context(), hash(token), v, acc.Hash)
	if errors.Is(err, store.ErrNotFound) { // 확인하는 사이에 비밀번호가 바뀌었거나 사용 중지됐다
		return errBadLogin
	}
	if err != nil {
		return err
	}
	a.endPrevious(r)
	setCookie(w, sessionCookie, token, sessionTTL)
	return nil
}

// localSetup 은 초대받은 사람이 아이디와 비밀번호를 정하고 바로 로그인하게 한다.
func (a *Auth) localSetup(w http.ResponseWriter, r *http.Request, in localInput) error {
	// 로그인하지 않은 사람도 부를 수 있으므로, 비싼 계산과 잠금 전에 초대부터 확인한다.
	usable, err := a.local.accounts.InviteUsable(r.Context(), in.Token)
	if err != nil {
		return err
	}
	if !usable {
		return errInvite
	}
	login, ok := cleanLogin(in.Login)
	if !ok {
		return invalid("아이디는 영문 소문자나 숫자로 시작하는 3~64자여야 합니다. 영문 소문자, 숫자, . _ - @ 를 쓸 수 있습니다")
	}
	encoded, err := a.encode(r.Context(), login, in.Password)
	if err != nil {
		return err
	}
	acc, err := a.local.accounts.SetupLocal(r.Context(), in.Token, login, encoded)
	if errors.Is(err, store.ErrNotFound) {
		return errInvite
	}
	if err != nil {
		return err
	}
	return a.startLocal(w, r, acc)
}

func (a *Auth) encode(ctx context.Context, login, password string) (string, error) {
	password, err := newPassword(login, password)
	if err != nil {
		return "", invalid(err.Error())
	}
	var encoded string
	err = a.local.compute(ctx, func() { encoded = hashPassword(password) })
	return encoded, err
}

// localPassword 는 자기 비밀번호를 바꾼다. 모든 세션이 끝나고, 요청한 브라우저만 다시 로그인된다.
func (a *Auth) localPassword(w http.ResponseWriter, r *http.Request, in localInput) error {
	u, ok := UserFrom(r.Context())
	if !ok {
		return errBadLogin
	}
	acc, err := a.local.accounts.LocalAccountOf(r.Context(), u.Subject)
	if errors.Is(err, store.ErrNotFound) {
		return errBadLogin
	}
	if err != nil {
		return err
	}
	current, ok := cleanPassword(in.Current)
	if !ok {
		return errWrongCurrent
	}
	// 로그인과 같은 횟수 제한을 쓴다. 훔친 세션으로 비밀번호를 알아낼 수 없게 한다.
	if err := a.check(r.Context(), acc.Login, current, acc, true); err != nil {
		if errors.Is(err, errBadLogin) {
			return errWrongCurrent
		}
		return err
	}
	encoded, err := a.encode(r.Context(), acc.Login, in.Password)
	if err != nil {
		return err
	}
	if err := a.local.accounts.ChangePassword(r.Context(), acc, encoded); errors.Is(err, store.ErrNotFound) {
		return errWrongCurrent
	} else if err != nil {
		return err
	}
	acc.Hash = encoded
	return a.startLocal(w, r, acc)
}

// errWrongCurrent 는 401 이 아니다. 401 이면 화면이 로그인이 끝난 것으로 안다.
const errWrongCurrent = invalid("현재 비밀번호가 맞지 않습니다")
