package api

import (
	"testing"

	"github.com/world-to-code/kube-scope/internal/backend/cost"
	"github.com/world-to-code/kube-scope/internal/backend/prom"
)

func TestWorkloadPeaks(t *testing.T) {
	pods := []cost.Pod{
		{Namespace: "shop", Name: "web-6d4f9-abcde", Workload: cost.Ref{Kind: "Deployment", Name: "web"}},
		{Namespace: "shop", Name: "web-api-7c8d-fghij", Workload: cost.Ref{Kind: "Deployment", Name: "web-api"}},
		{Namespace: "db", Name: "pg-0", Workload: cost.Ref{Kind: "StatefulSet", Name: "pg"}},
		{Namespace: "batch", Name: "run-x", Workload: cost.Ref{Kind: "Job", Name: "run"}},
	}
	got := workloadPeaks(pods, map[string]prom.Peak{
		"shop/web-6d4f9-abcde":    {CPU: 0.2, Memory: 100},
		"shop/web-5b1a2-zzzzz":    {CPU: 0.5, Memory: 50}, // 지난 판의 Pod
		"shop/web-api-7c8d-fghij": {CPU: 3, Memory: 900},  // web 이 아니라 web-api
		"db/pg-1":                 {CPU: 1, Memory: 2000},
		"other/web-6d4f9-abcde":   {CPU: 9, Memory: 9}, // 볼 수 없는 네임스페이스
		"batch/run-x":             {CPU: 9, Memory: 9}, // 이름 모양을 모르는 종류
	})
	want := map[string]cost.Usage{
		"shop/Deployment/web":     {CPU: 0.5, Memory: 100},
		"shop/Deployment/web-api": {CPU: 3, Memory: 900},
		"db/StatefulSet/pg":       {CPU: 1, Memory: 2000},
	}
	if len(got) != len(want) {
		t.Fatalf("got %+v", got)
	}
	for k, v := range want {
		if got[k] != v {
			t.Errorf("%s: %+v, 기대 %+v", k, got[k], v)
		}
	}
}
