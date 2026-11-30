package main

import (
	"context"
	"log/slog"
	"time"

	"k8s.io/apimachinery/pkg/api/resource"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	"k8s.io/apimachinery/pkg/runtime/schema"
	"k8s.io/client-go/dynamic"

	"github.com/world-to-code/kube-scope/internal/agent/flusher"
)

var nodeMetricsGVR = schema.GroupVersionResource{Group: "metrics.k8s.io", Version: "v1beta1", Resource: "nodes"}

// nodeUsageInterval 은 노드 사용량을 읽는 간격이다. metrics-server 의 기본 해상도(15초)보다 느슨하게 둔다.
const nodeUsageInterval = 30 * time.Second

// parseNodeUsage 는 metrics.k8s.io 의 NodeMetrics 목록에서 노드별 사용량을 뽑는다. 읽을 수 없는 항목은 건너뛴다.
func parseNodeUsage(items []unstructured.Unstructured, now time.Time) []flusher.NodeUsage {
	out := make([]flusher.NodeUsage, 0, len(items))
	for i := range items {
		it := &items[i]
		cpuStr, _, _ := unstructured.NestedString(it.Object, "usage", "cpu")
		memStr, _, _ := unstructured.NestedString(it.Object, "usage", "memory")
		cpu, err1 := resource.ParseQuantity(cpuStr)
		mem, err2 := resource.ParseQuantity(memStr)
		if it.GetName() == "" || err1 != nil || err2 != nil {
			continue
		}
		at := now
		if ts, _, _ := unstructured.NestedString(it.Object, "timestamp"); ts != "" {
			if t, err := time.Parse(time.RFC3339, ts); err == nil {
				at = t.UTC()
			}
		}
		out = append(out, flusher.NodeUsage{Node: it.GetName(), CPUMilli: cpu.MilliValue(), MemoryBytes: mem.Value(), At: at})
	}
	return out
}

// runNodeUsage 는 노드 사용량을 주기적으로 읽어 백엔드로 보낸다. metrics API 가 없거나 권한이 없으면
// 처음 한 번만 알리고 계속 시도한다 (나중에 생길 수 있다).
func runNodeUsage(ctx context.Context, client dynamic.Interface, send func(context.Context, flusher.Batch) error, log *slog.Logger) {
	tick := time.NewTicker(nodeUsageInterval)
	defer tick.Stop()
	warned := false
	for {
		lctx, cancel := context.WithTimeout(ctx, 10*time.Second)
		list, err := client.Resource(nodeMetricsGVR).List(lctx, metav1.ListOptions{})
		cancel()
		switch {
		case err != nil:
			if !warned {
				log.Warn("node usage: metrics.k8s.io 를 읽지 못했다 (metrics-server 와 ClusterRole 을 확인)", "err", err)
				warned = true
			}
		default:
			warned = false
			if usage := parseNodeUsage(list.Items, time.Now().UTC()); len(usage) > 0 {
				if err := send(ctx, flusher.Batch{NodeUsage: usage}); err != nil && ctx.Err() == nil {
					log.Warn("node usage: send failed", "err", err)
				}
			}
		}
		select {
		case <-ctx.Done():
			return
		case <-tick.C:
		}
	}
}
