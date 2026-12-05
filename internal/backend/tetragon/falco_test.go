package tetragon

import "testing"

func TestParseFalco(t *testing.T) {
	lines := []string{
		`{"hostname":"n1","output":"Shell spawned","priority":"Notice","rule":"Terminal shell in container","source":"syscall","time":"2026-12-05T13:00:02.5Z","output_fields":{"container.name":"php","k8s.ns.name":"demo","k8s.pod.name":"web-1","proc.cmdline":"sh -c id","proc.pcmdline":"apache2 -DFOREGROUND","user.uid":33,"evt.type":"execve"}}`,
		`{"priority":"Warning","rule":"Read sensitive file untrusted","time":"2026-12-05T13:00:01Z","output_fields":{"k8s.ns.name":"demo","k8s.pod.name":"web-1","proc.cmdline":"cat /etc/shadow","fd.name":"/etc/shadow"}}`,
		`{"priority":"Notice","rule":"x","time":"2026-12-05T13:00:00Z","output_fields":{"k8s.ns.name":"demo","k8s.pod.name":"web-10"}}`,
		`{"msg":"falco started"}`,
	}
	got := ParseFalco(lines, "demo", "web-1")
	if len(got) != 2 {
		t.Fatalf("%d개: %+v", len(got), got)
	}
	if got[0].Process != "cat /etc/shadow" || got[0].Target != "/etc/shadow" || got[0].Policies[0] != "Read sensitive file untrusted" || got[0].Source != "falco" || got[0].Action != "FALCO" {
		t.Fatalf("첫째: %+v", got[0])
	}
	if e := got[1]; e.Parent != "apache2 -DFOREGROUND" || e.Container != "php" || e.UID == nil || *e.UID != 33 || e.Hook != "execve" || e.User != "Notice" {
		t.Fatalf("둘째: %+v", e)
	}
}
