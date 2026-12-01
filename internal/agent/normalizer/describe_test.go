package normalizer

import (
	"fmt"
	"strings"
	"testing"

	"k8s.io/apimachinery/pkg/runtime/schema"
)

var (
	sliceGVR     = schema.GroupVersionResource{Group: "discovery.k8s.io", Version: "v1", Resource: "endpointslices"}
	endpointsGVR = schema.GroupVersionResource{Version: "v1", Resource: "endpoints"}
)

func TestDescribe(t *testing.T) {
	const meta = `"metadata":{"name":"x","namespace":"demo","uid":"u","resourceVersion":"1"},`
	// 비밀이 들어갈 수 있는 자리에는 모두 hidden 을 넣었다.
	const podSpec = `{"restartPolicy":"Always",
	 "volumes":[{"name":"hidden-vol","secret":{"secretName":"hidden"}},{"name":"hidden-p","projected":{"sources":[{"secret":{"name":"hidden"}}]}},
	  {"name":"hidden-csi","csi":{"driver":"d","volumeAttributes":{"a":"hidden"},"nodePublishSecretRef":{"name":"hidden"}}},
	  {"name":"c","configMap":{"name":"conf","items":[{"key":"hidden"}]}}],
	 "containers":[{"name":"app","image":"i","command":["hidden"],"args":["hidden"],"env":[{"name":"A","value":"hidden"}],
	  "envFrom":[{"secretRef":{"name":"hidden"}}],"volumeMounts":[{"name":"hidden-vol","mountPath":"/hidden"}],
	  "ports":[{"name":"http","containerPort":8080}],
	  "readinessProbe":{"httpGet":{"path":"/ready?token=hidden","port":"http","httpHeaders":[{"name":"Authorization","value":"hidden"}]},"periodSeconds":5},
	  "livenessProbe":{"exec":{"command":["hidden"]}}}]}`
	for name, tc := range map[string]struct {
		gvr  schema.GroupVersionResource
		body string
		want []string
	}{
		"EndpointSlice": {sliceGVR, `"addressType":"IPv4","ports":[{"name":"http","port":8080,"protocol":"TCP"}],"endpoints":[
			{"addresses":["10.0.0.2"],"conditions":{"ready":false,"terminating":true},"nodeName":"w","targetRef":{"kind":"Pod","name":"b","namespace":"demo","uid":"ub"}},
			{"addresses":["10.0.0.1"],"conditions":{"ready":true}}]`,
			[]string{`"endpoints":[{"addresses":["10.0.0.1"],"ready":true},`, `"port":8080`, `"terminating":true`, `"target":{"kind":"Pod","name":"b","namespace":"demo","uid":"ub"}`}},
		"Endpoints": {endpointsGVR, `"subsets":[{"addresses":[{"ip":"10.0.0.1","nodeName":"m"}],"notReadyAddresses":[{"ip":"10.0.0.3"}],"ports":[{"port":80}]}]`,
			[]string{`"nodeName":"m"`, `"addresses":["10.0.0.3"],"ready":false`, `"ports":[{"port":80}]`}},
		"Deployment": {deploymentGVR, `"spec":{"replicas":2,"strategy":{"type":"RollingUpdate","rollingUpdate":{"maxSurge":"25%","maxUnavailable":0}},"template":{"spec":` + podSpec + `}}`,
			[]string{`"maxSurge":"25%"`, `"maxUnavailable":0`, `"containerPort":8080`, `"path":"/ready"`, `"source":"conf"`, `"otherVolumes":3`, `"type":"exec"`, `"replicas":2`}},
		"Pod":     {podGVR, `"spec":` + podSpec, []string{`"containerPort":8080`, `"image":"i"`, `"otherVolumes":3`}},
		"CronJob": {schema.GroupVersionResource{Group: "batch", Version: "v1", Resource: "cronjobs"}, `"spec":{"schedule":"0 1 * * *","jobTemplate":{"spec":{"template":{"spec":` + podSpec + `}}}}`, []string{`"schedule":"0 1 * * *"`}},
		"Service": {schema.GroupVersionResource{Version: "v1", Resource: "services"}, `"spec":{"type":"ClusterIP","ports":[{"port":80,"targetPort":"http"}]}`, []string{`"targetPort":"http"`, `"type":"ClusterIP"`}},
		"PV": {schema.GroupVersionResource{Version: "v1", Resource: "persistentvolumes"}, `"spec":{"capacity":{"storage":"5Gi"},"csi":{"driver":"longhorn","volumeAttributes":{"k":"hidden"},"nodeStageSecretRef":{"name":"hidden"}}}`,
			[]string{`"storage":"5Gi"`, `"driver":"longhorn"`}},
	} {
		t.Run(name, func(t *testing.T) {
			n, sink := newNorm()
			n.OnAdd(tc.gvr, fromJSON(t, `{"apiVersion":"v1","kind":"X",`+meta+tc.body+`}`), false)
			got := string(sink.drain()[0].StatusJSON)
			for _, w := range tc.want {
				if !strings.Contains(got, w) {
					t.Errorf("%s 가 없다: %s", w, got)
				}
			}
			if strings.Contains(got, "hidden") {
				t.Errorf("싣지 말아야 할 것이 있다: %s", got)
			}
		})
	}
}

// 순서만 바뀐 것은 내보내지 않고, 준비 상태나 포트가 바뀌면 내보낸다.
func TestDescribeChanges(t *testing.T) {
	slice := func(rv, ready string, flip bool) string {
		a, b := `{"addresses":["10.0.0.1"],"conditions":{"ready":true}}`, `{"addresses":["10.0.0.2"],"conditions":{"ready":true,"serving":`+ready+`}}`
		if flip {
			a, b = b, a
		}
		return `{"kind":"EndpointSlice","metadata":{"name":"x","uid":"u","resourceVersion":"` + rv + `"},"endpoints":[` + a + `,` + b + `]}`
	}
	n, _ := newNorm()
	if n.hasWhitelistedChange(sliceGVR, fromJSON(t, slice("1", "true", false)), fromJSON(t, slice("2", "true", true))) {
		t.Error("순서만 바뀌었다")
	}
	if !n.hasWhitelistedChange(sliceGVR, fromJSON(t, slice("1", "true", false)), fromJSON(t, slice("2", "false", false))) {
		t.Error("상태가 바뀌었다")
	}
}

// 상세 때문에 한도를 넘으면 상세만 빠지고 상태는 남는다.
func TestDescribeTooLarge(t *testing.T) {
	var cs []string
	for i := range maxPodContainers {
		cs = append(cs, fmt.Sprintf(`{"name":"c%d","image":"%s"}`, i, strings.Repeat("x", 3000)))
	}
	n, sink := newNorm()
	n.OnAdd(deploymentGVR, fromJSON(t, `{"kind":"Deployment","metadata":{"name":"x","uid":"u","labels":{"app":"web"}},"spec":{"replicas":1,"template":{"spec":{"containers":[`+strings.Join(cs, ",")+`]}}},"status":{"readyReplicas":1}}`), false)
	obs := sink.drain()[0]
	got := string(obs.StatusJSON)
	if obs.Truncated || !strings.Contains(got, `"readyReplicas":1`) || !strings.Contains(got, `"detailOmitted":true`) || !strings.Contains(got, `"app":"web"`) || len(got) > maxStatusJSONBytes {
		t.Fatalf("상태가 남아 있어야 한다 (%d바이트, 잘림 %v)", len(got), obs.Truncated)
	}
}
