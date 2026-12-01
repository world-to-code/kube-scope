package main

import (
	"maps"
	"testing"
)

// 하나라도 빠지면 시작하지 않는다.
func TestLoadConfig(t *testing.T) {
	ok := map[string]string{"LIVE_ENABLED": "true", "DATABASE_URL": "postgres://x", "LIVE_IDENTITY_NAMESPACE": "kubescope-users",
		"AUTH_LOCAL": "true", "PUBLIC_URL": "https://scope.example.com"}
	if c, err := loadConfig(func(k string) string { return ok[k] }); err != nil || c.httpAddr != ":8080" {
		t.Fatalf("%+v %v", c, err)
	}
	for name, change := range map[string][2]string{
		"꺼져 있음":       {"LIVE_ENABLED", ""},
		"켜는 값의 오타":    {"LIVE_ENABLED", "TRUE"},
		"DB 없음":       {"DATABASE_URL", ""},
		"네임스페이스 없음":   {"LIVE_IDENTITY_NAMESPACE", ""},
		"네임스페이스에 구분자": {"LIVE_IDENTITY_NAMESPACE", "a:b"},
		"로그인을 쓰지 않음":  {"AUTH_LOCAL", "false"},
	} {
		env := maps.Clone(ok)
		env[change[0]] = change[1]
		if name == "로그인을 쓰지 않음" {
			delete(env, "PUBLIC_URL")
		}
		if _, err := loadConfig(func(k string) string { return env[k] }); err == nil {
			t.Errorf("%s: 시작했다", name)
		}
	}
}
