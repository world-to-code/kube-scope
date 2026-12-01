package main

import (
	"maps"
	"testing"
)

func env(m map[string]string) func(string) string { return func(k string) string { return m[k] } }

func TestLoadConfig(t *testing.T) {
	c, err := loadConfig(env(map[string]string{"DATABASE_URL": "postgres://x", "INGEST_API_KEY": "k"}))
	if err != nil {
		t.Fatal(err)
	}
	if c.ingestAddr != ":9090" || c.httpAddr != ":8080" || c.retentionDays != 7 {
		t.Fatalf("기본값이 다르다: %+v", c)
	}
	for name, m := range map[string]map[string]string{
		"DB 없음":             {"INGEST_API_KEY": "k"},
		"키 없음":              {"DATABASE_URL": "postgres://x"},
		"보존 일수 음수":          {"DATABASE_URL": "postgres://x", "INGEST_API_KEY": "k", "RETENTION_DAYS": "-1"},
		"자체 로그인에 주소 없음":     {"DATABASE_URL": "x", "INGEST_API_KEY": "k", "AUTH_LOCAL": "true"},
		"자체 로그인 오타":         {"DATABASE_URL": "x", "INGEST_API_KEY": "k", "AUTH_LOCAL": "ture", "PUBLIC_URL": "https://s"},
		"자체 로그인에 OIDC 일부":   {"DATABASE_URL": "x", "INGEST_API_KEY": "k", "AUTH_LOCAL": "true", "PUBLIC_URL": "https://s", "OIDC_ISSUER": "https://i"},
		"자체 로그인에 OIDC root": {"DATABASE_URL": "x", "INGEST_API_KEY": "k", "AUTH_LOCAL": "true", "PUBLIC_URL": "https://s", "ACCESS_ROOT_SUBJECT": "x"},
		"보존 일수 글자":          {"DATABASE_URL": "postgres://x", "INGEST_API_KEY": "k", "RETENTION_DAYS": "a"},
	} {
		if _, err := loadConfig(env(m)); err == nil {
			t.Errorf("%s: 오류가 나야 한다", name)
		}
	}
}

func TestLoginMethod(t *testing.T) {
	base := map[string]string{"DATABASE_URL": "x", "INGEST_API_KEY": "k"}
	local := map[string]string{"AUTH_LOCAL": "true", "PUBLIC_URL": "https://s"}
	oidc := map[string]string{"PUBLIC_URL": "https://s", "OIDC_ISSUER": "https://i", "OIDC_CLIENT_ID": "c", "OIDC_CLIENT_SECRET": "s", "OIDC_ALLOWED_GROUP": "g"}
	for _, c := range []struct {
		name, want string
		env        []map[string]string
	}{
		{"없음", "", nil}, {"자체 로그인", "local", []map[string]string{local}}, {"OIDC", "oidc", []map[string]string{oidc}},
		{"둘 다 있으면 OIDC 만", "oidc", []map[string]string{local, oidc}},
	} {
		m := maps.Clone(base)
		for _, e := range c.env {
			maps.Copy(m, e)
		}
		got, err := loadConfig(env(m))
		if err != nil || got.auth.Method() != c.want {
			t.Errorf("%s: %q %v", c.name, got.auth.Method(), err)
		}
	}
	m := maps.Clone(base)
	maps.Copy(m, oidc)
	m["OIDC_ISSUER"] = "local"
	if _, err := loadConfig(env(m)); err == nil {
		t.Error("OIDC 발급자가 자체 로그인과 겹치는데 받았다")
	}
}
