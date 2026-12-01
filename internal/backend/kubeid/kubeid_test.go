package kubeid

import "testing"

func TestUsername(t *testing.T) {
	const id = "11111111-1111-4111-8111-111111111111"
	if got, err := Username("kubescope-users", id); err != nil || got != "system:serviceaccount:kubescope-users:u-"+id {
		t.Errorf("%q %v", got, err)
	}
	for _, v := range [][2]string{{"", id}, {"a:b", id}, {"kubescope-users", ""}, {"kubescope-users", "admin"}, {"kubescope-users", id + ":x"}, {"kubescope-users", "\n" + id}} {
		if got, err := Username(v[0], v[1]); err == nil {
			t.Errorf("%q: %q", v, got)
		}
	}
}
