package main

import (
	"testing"
	"time"

	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	"k8s.io/apimachinery/pkg/types"
)

func TestParsePodUsage(t *testing.T) {
	end := time.Date(2026, 12, 1, 10, 0, 0, 0, time.UTC)
	pod := func(name string, created time.Time) *unstructured.Unstructured {
		p := &unstructured.Unstructured{Object: map[string]interface{}{}}
		p.SetNamespace("a")
		p.SetName(name)
		p.SetUID(types.UID("uid-" + name))
		p.SetCreationTimestamp(metav1.NewTime(created))
		return p
	}
	item := func(ns, name, window string, usage ...string) unstructured.Unstructured {
		var cs []interface{}
		for i := 0; i < len(usage); i += 2 {
			cs = append(cs, map[string]interface{}{"usage": map[string]interface{}{"cpu": usage[i], "memory": usage[i+1]}})
		}
		return unstructured.Unstructured{Object: map[string]interface{}{"metadata": map[string]interface{}{"namespace": ns, "name": name},
			"timestamp": end.Format(time.RFC3339), "window": window, "containers": cs}}
	}
	old := end.Add(-time.Hour)
	got := parsePodUsage([]unstructured.Unstructured{
		item("a", "web", "30.3s", "2192042n", "100Ki", "1m", "1Mi"),
		item("a", "reused", "30s", "1m", "1Mi"),          // 구간이 지금 Pod 보다 먼저 시작됐다
		item("a", "edge", "30s", "1m", "1Mi"),            // 구간과 함께 시작됐다
		item("b", "web", "30s", "1m", "1Mi"),             // 다른 네임스페이스의 같은 이름
		item("a", "bad", "30s", "1m", "1Mi", "x", "1Mi"), // 일부만 더하지 않는다
		item("a", "empty", "30s"),
		item("a", "nowindow", "", "1m", "1Mi"),
	}, []*unstructured.Unstructured{pod("web", old), pod("reused", end.Add(-10*time.Second)), pod("edge", end.Add(-30*time.Second)),
		pod("bad", old), pod("empty", old), pod("nowindow", old)})
	if len(got) != 2 || got[0].UID != "uid-web" || got[0].CPUMicro != 3193 || got[0].MemoryBytes != 100<<10+1<<20 || !got[0].At.Equal(end) || got[1].UID != "uid-edge" {
		t.Fatalf("%+v", got)
	}
}
