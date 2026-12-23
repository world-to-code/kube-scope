package live

import (
	"errors"
	"testing"
)

func TestBlockedBy(t *testing.T) {
	for msg, want := range map[string]string{
		`pods "x" is forbidden: ValidatingAdmissionPolicy 'kubescope-terminal' with binding 'kubescope-terminal' denied request: SECRET`: "정책 kubescope-terminal",
		`admission webhook "validate.kyverno.svc" denied the request: SECRET`:                                                            "웹훅 validate.kyverno.svc",
		`pods "x" is forbidden: violates PodSecurity "restricted:latest": runAsNonRoot != true`:                                          "Pod 보안 기준(PodSecurity)",
		`users "system:serviceaccount:kubescope-terminal:opener" is forbidden: User "x" cannot impersonate resource`:                     "RBAC(대신하기 권한 없음)",
		`pods is forbidden: User "system:serviceaccount:kubescope-terminal:opener" cannot create resource "pods"`:                        "RBAC",
	} {
		if got := blockedBy(errors.New(msg)); got != want {
			t.Errorf("%q: %q, want %q", msg, got, want)
		}
	}
}
