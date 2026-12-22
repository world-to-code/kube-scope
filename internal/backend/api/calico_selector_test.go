package api

import "testing"

// Calico 문서의 선택자 예제.
func TestCalicoSelector(t *testing.T) {
	labels := map[string]string{"app": "web", "role": "frontend", "env": "prod-eu"}
	lookup := func(k string) (string, bool, bool) {
		if k == "unknown" {
			return "", false, false
		}
		v, ok := labels[k]
		return v, ok, true
	}
	for sel, want := range map[string]match{
		"":                                      matchYes,
		"all()":                                 matchYes,
		"global()":                              matchNo,
		"app == 'web'":                          matchYes,
		`app == "db"`:                           matchNo,
		"app != 'db'":                           matchYes,
		"missing != 'x'":                        matchYes,
		"has(role)":                             matchYes,
		"!has(role)":                            matchNo,
		"app in {'web', 'api'}":                 matchYes,
		"app not in {'web'}":                    matchNo,
		"env starts with 'prod'":                matchYes,
		"env ends with '-us'":                   matchNo,
		"env contains 'od-e'":                   matchYes,
		"app == 'web' && role == 'backend'":     matchNo,
		"app == 'db' || role == 'frontend'":     matchYes,
		"!(app == 'db') && (has(env))":          matchYes,
		"unknown == 'x'":                        matchMaybe,
		"unknown == 'x' && app == 'db'":         matchNo,
		"unknown == 'x' || app == 'web'":        matchYes,
		"projectcalico.org/namespace == 'shop'": matchNo,
		"inner == 'x'":                          matchNo,
	} {
		s, err := parseCalicoSelector(sel)
		if err != nil {
			t.Errorf("%q: %v", sel, err)
			continue
		}
		if got := s.eval(lookup); got != want {
			t.Errorf("%q: %v, 기대 %v", sel, got, want)
		}
	}
	for _, bad := range []string{"app ==", "app = 'x'", "(app == 'x'", "app in {'a'", "has(app"} {
		if _, err := parseCalicoSelector(bad); err == nil {
			t.Errorf("%q: 오류가 나야 한다", bad)
		}
	}
}
