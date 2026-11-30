package main

import (
	"testing"
	"time"

	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
)

func TestParseNodeUsage(t *testing.T) {
	item := func(name, cpu, mem string) unstructured.Unstructured {
		return unstructured.Unstructured{Object: map[string]interface{}{
			"metadata": map[string]interface{}{"name": name}, "timestamp": "2026-11-30T10:00:00Z",
			"usage": map[string]interface{}{"cpu": cpu, "memory": mem}}}
	}
	got := parseNodeUsage([]unstructured.Unstructured{item("w1", "253182839n", "5213Mi"), item("w2", "garbage", "1Gi"), item("w3", "2", "1024Ki")}, time.Now())
	if len(got) != 2 || got[0].Node != "w1" || got[0].CPUMilli != 254 || got[0].MemoryBytes != 5213<<20 ||
		got[1].CPUMilli != 2000 || got[1].MemoryBytes != 1<<20 || got[0].At.Format(time.RFC3339) != "2026-11-30T10:00:00Z" {
		t.Fatalf("%+v", got)
	}
}
