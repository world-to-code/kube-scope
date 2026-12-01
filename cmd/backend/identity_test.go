package main

import "testing"

// RBAC 을 함께 볼 때는 신원을 둘 네임스페이스를 꼭 정해야 한다.
func TestIdentityNamespace(t *testing.T) {
	for ns, ok := range map[string]bool{"kubescope-users": true, "": false, "a:b": false} {
		env := map[string]string{"DATABASE_URL": "postgres://x", "INGEST_API_KEY": "k", "AUTH_LOCAL": "true", "PUBLIC_URL": "https://scope.example.com",
			"AUTHZ_KUBERNETES": "true", "KUBE_IDENTITY_NAMESPACE": ns}
		if _, err := loadConfig(func(k string) string { return env[k] }); (err == nil) != ok {
			t.Errorf("%q: %v", ns, err)
		}
	}
}
