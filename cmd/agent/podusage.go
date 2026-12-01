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

var (
	podGVR        = schema.GroupVersionResource{Version: "v1", Resource: "pods"}
	podMetricsGVR = schema.GroupVersionResource{Group: "metrics.k8s.io", Version: "v1beta1", Resource: "pods"}
)

const (
	podUsageInterval = 30 * time.Second
	// podUsageBatch 는 메시지 하나에 담는 수다 (gRPC 메시지 크기 제한).
	podUsageBatch = 5000
)

// parsePodUsage 는 PodMetrics 목록을 지금 있는 Pod 의 UID 와 맞춘다. PodMetrics 에는 이름만 있어서, 측정 구간이
// 지금 Pod 가 생기기 전에 시작됐으면 같은 이름의 예전 Pod 를 쟀을 수 있으므로 버린다.
// 시각이나 컨테이너 하나의 값이라도 읽을 수 없으면 그 Pod 를 건너뛴다: 일부만 더하면 실제보다 작아진다.
func parsePodUsage(items []unstructured.Unstructured, pods []*unstructured.Unstructured) []flusher.PodUsage {
	type key struct{ namespace, name string }
	live := make(map[key]*unstructured.Unstructured, len(pods))
	for _, p := range pods {
		live[key{p.GetNamespace(), p.GetName()}] = p
	}
	out := make([]flusher.PodUsage, 0, len(items))
	for i := range items {
		it := &items[i]
		pod := live[key{it.GetNamespace(), it.GetName()}]
		ts, _, _ := unstructured.NestedString(it.Object, "timestamp")
		win, _, _ := unstructured.NestedString(it.Object, "window")
		at, err1 := time.Parse(time.RFC3339, ts)
		window, err2 := time.ParseDuration(win)
		if pod == nil || err1 != nil || err2 != nil || pod.GetCreationTimestamp().After(at.Add(-window)) {
			continue
		}
		if cpu, mem, ok := sumContainers(it); ok {
			out = append(out, flusher.PodUsage{UID: string(pod.GetUID()), CPUMicro: cpu, MemoryBytes: mem, At: at.UTC()})
		}
	}
	return out
}

func sumContainers(it *unstructured.Unstructured) (cpuMicro, memory int64, ok bool) {
	cs, _, _ := unstructured.NestedSlice(it.Object, "containers")
	for _, c := range cs {
		m, _ := c.(map[string]interface{})
		cpuStr, _, _ := unstructured.NestedString(m, "usage", "cpu")
		memStr, _, _ := unstructured.NestedString(m, "usage", "memory")
		cpu, err1 := resource.ParseQuantity(cpuStr)
		mem, err2 := resource.ParseQuantity(memStr)
		if err1 != nil || err2 != nil {
			return 0, 0, false
		}
		cpuMicro += cpu.ScaledValue(resource.Micro)
		memory += mem.Value()
	}
	return cpuMicro, memory, len(cs) > 0
}

// runPodUsage 는 Pod 사용량을 주기적으로 읽어 백엔드로 보낸다. 읽지 못하면 처음 한 번만 알리고 계속 시도한다.
func runPodUsage(ctx context.Context, client dynamic.Interface, cluster string, pods func() ([]*unstructured.Unstructured, error),
	send func(context.Context, flusher.Batch) error, log *slog.Logger) {
	tick := time.NewTicker(podUsageInterval)
	defer tick.Stop()
	warned := false
	for {
		lctx, cancel := context.WithTimeout(ctx, 10*time.Second)
		list, err := client.Resource(podMetricsGVR).List(lctx, metav1.ListOptions{})
		cancel()
		var live []*unstructured.Unstructured
		if err == nil {
			live, err = pods()
		}
		if err != nil {
			if !warned && ctx.Err() == nil {
				log.Warn("pod usage: metrics.k8s.io 를 읽지 못했다 (metrics-server 와 ClusterRole 을 확인)", "err", err)
				warned = true
			}
		} else {
			warned = false
			usage := parsePodUsage(list.Items, live)
			for len(usage) > 0 {
				n := min(len(usage), podUsageBatch)
				if err := send(ctx, flusher.Batch{ClusterID: cluster, PodUsage: usage[:n]}); err != nil {
					if ctx.Err() == nil {
						log.Warn("pod usage: send failed", "err", err)
					}
					break
				}
				usage = usage[n:]
			}
		}
		select {
		case <-ctx.Done():
			return
		case <-tick.C:
		}
	}
}
