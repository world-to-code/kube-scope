package main

import "testing"

func TestLoadConfig(t *testing.T) {
	good := map[string]string{"BINDER_ENABLED": "true", "DATABASE_URL": "postgres://x", "KUBE_IDENTITY_NAMESPACE": "kubescope-users"}
	if c, err := loadConfig(func(k string) string { return good[k] }); err != nil || c.httpAddr != ":8080" || c.identities != "kubescope-users" {
		t.Errorf("%+v %v", c, err)
	}
	for missing := range good {
		if _, err := loadConfig(func(k string) string {
			if k == missing {
				return ""
			}
			return good[k]
		}); err == nil {
			t.Errorf("%s 없이 시작했다", missing)
		}
	}
}
