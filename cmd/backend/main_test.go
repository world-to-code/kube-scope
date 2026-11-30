package main

import "testing"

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
		"DB 없음":    {"INGEST_API_KEY": "k"},
		"키 없음":     {"DATABASE_URL": "postgres://x"},
		"보존 일수 음수": {"DATABASE_URL": "postgres://x", "INGEST_API_KEY": "k", "RETENTION_DAYS": "-1"},
		"보존 일수 글자": {"DATABASE_URL": "postgres://x", "INGEST_API_KEY": "k", "RETENTION_DAYS": "a"},
	} {
		if _, err := loadConfig(env(m)); err == nil {
			t.Errorf("%s: 오류가 나야 한다", name)
		}
	}
}
