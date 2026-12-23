package normalizer

import (
	"encoding/json"
	"fmt"
	"strings"
	"sync"
	"testing"
	"time"

	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	"k8s.io/apimachinery/pkg/runtime/schema"
	"k8s.io/apimachinery/pkg/types"
)

// ─────────────────────────── test sink ───────────────────────────────────────

// capturingSink collects emitted ResourceObservations for assertion.
// Safe for concurrent use.
type capturingSink struct {
	mu  sync.Mutex
	got []ResourceObservation
}

func (s *capturingSink) Push(obs ResourceObservation) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.got = append(s.got, obs)
}

func (s *capturingSink) drain() []ResourceObservation {
	s.mu.Lock()
	defer s.mu.Unlock()
	out := s.got
	s.got = nil
	return out
}

func (s *capturingSink) count() int {
	s.mu.Lock()
	defer s.mu.Unlock()
	return len(s.got)
}

// ─────────────────────────── test helpers ────────────────────────────────────

// makeObj creates a minimal *unstructured.Unstructured for testing.
func makeObj(apiVersion, kind, ns, name string) *unstructured.Unstructured {
	u := &unstructured.Unstructured{}
	u.SetAPIVersion(apiVersion)
	u.SetKind(kind)
	u.SetNamespace(ns)
	u.SetName(name)
	u.SetUID(types.UID("uid-" + name))
	u.SetResourceVersion("1")
	return u
}

// bumpRV creates a deep copy of u with an incremented resource version.
func bumpRV(u *unstructured.Unstructured, rv string) *unstructured.Unstructured {
	c := u.DeepCopy()
	c.SetResourceVersion(rv)
	return c
}

// withAnnotation creates a deep copy of u with an added annotation (and new RV).
// Used to simulate annotation-only changes (non-whitelisted).
func withAnnotation(u *unstructured.Unstructured) *unstructured.Unstructured {
	c := bumpRV(u, "99")
	ann := c.GetAnnotations()
	if ann == nil {
		ann = make(map[string]string)
	}
	ann["test.kubescope.io/noise"] = "ignore-me"
	c.SetAnnotations(ann)
	return c
}

// mustUnmarshalStatusJSON unmarshals obs.StatusJSON into a map; fails the test on error.
func mustUnmarshalStatusJSON(t *testing.T, obs ResourceObservation) map[string]interface{} {
	t.Helper()
	if len(obs.StatusJSON) == 0 {
		t.Fatal("StatusJSON is empty")
	}
	var m map[string]interface{}
	if err := json.Unmarshal(obs.StatusJSON, &m); err != nil {
		t.Fatalf("unmarshal StatusJSON: %v", err)
	}
	return m
}

// newNorm creates a fresh Normalizer + capturingSink pair for each sub-test.
func newNorm() (*Normalizer, *capturingSink) {
	sink := &capturingSink{}
	return NewNormalizer("test-cluster", sink), sink
}

// ─────────────────────────── core behaviour ──────────────────────────────────

func TestNormalizer_OnAdd_AlwaysEmits(t *testing.T) {
	n, sink := newNorm()
	gvr := schema.GroupVersionResource{Group: "", Version: "v1", Resource: "pods"}
	obj := makeObj("v1", "Pod", "default", "my-pod")

	n.OnAdd(gvr, obj, false)
	obs := sink.drain()

	if len(obs) != 1 {
		t.Fatalf("expected 1 observation, got %d", len(obs))
	}
	if obs[0].EventType != EventTypeCreated {
		t.Errorf("want EventType=Created, got %s", obs[0].EventType)
	}
	if obs[0].Snapshot {
		t.Error("Snapshot should be false when isInInitialList=false")
	}
}

func TestNormalizer_OnAdd_SnapshotFlagPropagated(t *testing.T) {
	n, sink := newNorm()
	gvr := schema.GroupVersionResource{Group: "", Version: "v1", Resource: "pods"}
	obj := makeObj("v1", "Pod", "default", "my-pod")

	n.OnAdd(gvr, obj, true)
	obs := sink.drain()

	if len(obs) != 1 {
		t.Fatalf("expected 1 observation, got %d", len(obs))
	}
	if !obs[0].Snapshot {
		t.Error("Snapshot should be true when isInInitialList=true")
	}
}

func TestNormalizer_OnDelete_AlwaysEmits(t *testing.T) {
	n, sink := newNorm()
	gvr := schema.GroupVersionResource{Group: "", Version: "v1", Resource: "pods"}
	obj := makeObj("v1", "Pod", "default", "my-pod")

	n.OnDelete(gvr, obj)
	obs := sink.drain()

	if len(obs) != 1 {
		t.Fatalf("expected 1 observation, got %d", len(obs))
	}
	if obs[0].EventType != EventTypeDeleted {
		t.Errorf("want EventType=Deleted, got %s", obs[0].EventType)
	}
}

func TestNormalizer_OnUpdate_ResyncSuppressed(t *testing.T) {
	n, sink := newNorm()
	gvr := schema.GroupVersionResource{Group: "", Version: "v1", Resource: "pods"}
	obj := makeObj("v1", "Pod", "default", "my-pod")

	// Same resourceVersion = informer resync; must not emit.
	n.OnUpdate(gvr, obj, obj.DeepCopy())
	if got := sink.count(); got != 0 {
		t.Errorf("resync: expected 0 observations, got %d", got)
	}
}

func TestNormalizer_IdempotencyKey(t *testing.T) {
	n, sink := newNorm()
	gvr := schema.GroupVersionResource{Group: "", Version: "v1", Resource: "pods"}
	obj := makeObj("v1", "Pod", "default", "my-pod")

	n.OnAdd(gvr, obj, false)
	obs := sink.drain()
	if len(obs) != 1 {
		t.Fatalf("expected 1 observation, got %d", len(obs))
	}
	want := string(obj.GetUID()) + "/" + obj.GetResourceVersion()
	if obs[0].IdempotencyKey != want {
		t.Errorf("IdempotencyKey: want %q, got %q", want, obs[0].IdempotencyKey)
	}
}

func TestNormalizer_CoreFields(t *testing.T) {
	n, sink := newNorm()
	gvr := schema.GroupVersionResource{Group: "", Version: "v1", Resource: "pods"}
	obj := makeObj("v1", "Pod", "mynamespace", "my-pod")

	n.OnAdd(gvr, obj, false)
	obs := sink.drain()
	if len(obs) != 1 {
		t.Fatalf("expected 1 observation, got %d", len(obs))
	}
	o := obs[0]
	if o.ClusterID != "test-cluster" {
		t.Errorf("ClusterID: want test-cluster, got %q", o.ClusterID)
	}
	if o.Namespace != "mynamespace" {
		t.Errorf("Namespace: want mynamespace, got %q", o.Namespace)
	}
	if o.Name != "my-pod" {
		t.Errorf("Name: want my-pod, got %q", o.Name)
	}
	if o.Kind != "Pod" {
		t.Errorf("Kind: want Pod, got %q", o.Kind)
	}
}

// ─────────────────────────── per-resource-type tests ─────────────────────────

// resourceTypeTest is the common structure for all 16 resource type scenarios.
type resourceTypeTest struct {
	name string
	gvr  schema.GroupVersionResource

	// makeBase returns the baseline object.
	makeBase func() *unstructured.Unstructured

	// makeWhitelisted returns a copy of base with ONLY a whitelisted field changed
	// and a bumped resourceVersion.
	makeWhitelisted func(base *unstructured.Unstructured) *unstructured.Unstructured

	// makeNonWhitelisted returns a copy of base with ONLY a non-whitelisted field
	// changed (e.g. annotation) and a bumped resourceVersion.
	makeNonWhitelisted func(base *unstructured.Unstructured) *unstructured.Unstructured

	// checkPayload optionally inspects the StatusJSON of the emitted observation
	// for the whitelisted-change scenario. May be nil to skip payload inspection.
	checkPayload func(t *testing.T, obs ResourceObservation)
}

// runResourceTypeTests runs the three standard sub-tests for a resourceTypeTest.
func runResourceTypeTests(t *testing.T, tc resourceTypeTest) {
	t.Helper()
	t.Run(tc.name, func(t *testing.T) {
		t.Parallel()

		// ── Sub-test 1: OnAdd always emits ────────────────────────────────────
		t.Run("OnAdd_Emits", func(t *testing.T) {
			n, sink := newNorm()
			base := tc.makeBase()
			n.OnAdd(tc.gvr, base, false)
			got := sink.drain()
			if len(got) != 1 {
				t.Fatalf("OnAdd: expected 1 observation, got %d", len(got))
			}
			if got[0].EventType != EventTypeCreated {
				t.Errorf("OnAdd: want EventTypeCreated, got %s", got[0].EventType)
			}
		})

		// ── Sub-test 2: OnUpdate with whitelisted change emits ────────────────
		t.Run("WhitelistedChange_Emits", func(t *testing.T) {
			n, sink := newNorm()
			base := tc.makeBase()
			updated := tc.makeWhitelisted(base)
			n.OnUpdate(tc.gvr, base, updated)
			got := sink.drain()
			if len(got) != 1 {
				t.Fatalf("OnUpdate(whitelist change): expected 1 observation, got %d", len(got))
			}
			if got[0].EventType != EventTypeUpdated {
				t.Errorf("OnUpdate(whitelist change): want EventTypeUpdated, got %s", got[0].EventType)
			}
			if tc.checkPayload != nil {
				tc.checkPayload(t, got[0])
			}
		})

		// ── Sub-test 3: OnUpdate with non-whitelisted change suppresses ───────
		t.Run("NonWhitelistedChange_Suppressed", func(t *testing.T) {
			n, sink := newNorm()
			base := tc.makeBase()
			noisy := tc.makeNonWhitelisted(base)
			n.OnUpdate(tc.gvr, base, noisy)
			got := sink.drain()
			if len(got) != 0 {
				t.Fatalf("OnUpdate(non-whitelisted change): expected 0 observations, got %d: %+v", len(got), got)
			}
		})
	})
}

// ── Deployment ────────────────────────────────────────────────────────────────

func makeDeployment(ns, name string) *unstructured.Unstructured {
	u := makeObj("apps/v1", "Deployment", ns, name)
	u.Object["spec"] = map[string]interface{}{"replicas": int64(3)}
	u.Object["status"] = map[string]interface{}{
		"replicas":          int64(3),
		"availableReplicas": int64(3),
		"readyReplicas":     int64(3),
		"updatedReplicas":   int64(3),
	}
	return u
}

// ── ReplicaSet ────────────────────────────────────────────────────────────────

func makeReplicaSet(ns, name string) *unstructured.Unstructured {
	u := makeObj("apps/v1", "ReplicaSet", ns, name)
	u.Object["spec"] = map[string]interface{}{"replicas": int64(3)}
	u.Object["status"] = map[string]interface{}{
		"replicas":          int64(3),
		"availableReplicas": int64(3),
		"readyReplicas":     int64(3),
	}
	return u
}

// ── StatefulSet ───────────────────────────────────────────────────────────────

func makeStatefulSet(ns, name string) *unstructured.Unstructured {
	u := makeObj("apps/v1", "StatefulSet", ns, name)
	u.Object["spec"] = map[string]interface{}{"replicas": int64(2)}
	u.Object["status"] = map[string]interface{}{
		"replicas":        int64(2),
		"readyReplicas":   int64(2),
		"currentReplicas": int64(2),
	}
	return u
}

// ── DaemonSet ─────────────────────────────────────────────────────────────────

func makeDaemonSet(ns, name string) *unstructured.Unstructured {
	u := makeObj("apps/v1", "DaemonSet", ns, name)
	u.Object["status"] = map[string]interface{}{
		"desiredNumberScheduled": int64(3),
		"numberReady":            int64(3),
		"numberAvailable":        int64(3),
	}
	return u
}

// ── Pod ───────────────────────────────────────────────────────────────────────

func makePod(ns, name, phase string) *unstructured.Unstructured {
	u := makeObj("v1", "Pod", ns, name)
	u.Object["spec"] = map[string]interface{}{"nodeName": "worker-1"}
	u.Object["status"] = map[string]interface{}{
		"phase": phase,
		"podIP": "10.0.0.1",
		"containerStatuses": []interface{}{
			map[string]interface{}{
				"name":         "app",
				"ready":        true,
				"restartCount": int64(0),
				"state": map[string]interface{}{
					"running": map[string]interface{}{},
				},
			},
		},
	}
	return u
}

// ── Job ───────────────────────────────────────────────────────────────────────

func makeJob(ns, name string) *unstructured.Unstructured {
	u := makeObj("batch/v1", "Job", ns, name)
	u.Object["status"] = map[string]interface{}{
		"active":    int64(1),
		"succeeded": int64(0),
		"failed":    int64(0),
	}
	return u
}

// ── CronJob ───────────────────────────────────────────────────────────────────

func makeCronJob(ns, name string) *unstructured.Unstructured {
	u := makeObj("batch/v1", "CronJob", ns, name)
	u.Object["status"] = map[string]interface{}{
		"lastScheduleTime": "2024-01-01T00:00:00Z",
	}
	return u
}

// ── Service ───────────────────────────────────────────────────────────────────

func makeService(ns, name string) *unstructured.Unstructured {
	u := makeObj("v1", "Service", ns, name)
	u.Object["spec"] = map[string]interface{}{
		"type":      "ClusterIP",
		"clusterIP": "10.96.0.1",
		"selector":  map[string]interface{}{"app": "myapp"},
		"ports": []interface{}{
			map[string]interface{}{"name": "http", "port": int64(80), "targetPort": int64(8080), "protocol": "TCP", "appProtocol": "hidden"},
		},
	}
	return u
}

// ── Endpoints ─────────────────────────────────────────────────────────────────

func makeEndpoints(ns, name string) *unstructured.Unstructured {
	u := makeObj("v1", "Endpoints", ns, name)
	u.Object["subsets"] = []interface{}{
		map[string]interface{}{
			"addresses": []interface{}{
				map[string]interface{}{"ip": "10.0.0.1"},
				map[string]interface{}{"ip": "10.0.0.2"},
			},
		},
	}
	return u
}

// ── EndpointSlice ─────────────────────────────────────────────────────────────

func makeEndpointSlice(ns, name string) *unstructured.Unstructured {
	u := makeObj("discovery.k8s.io/v1", "EndpointSlice", ns, name)
	u.Object["endpoints"] = []interface{}{
		map[string]interface{}{
			"addresses":  []interface{}{"10.0.0.1", "10.0.0.2"},
			"conditions": map[string]interface{}{"ready": true},
		},
	}
	return u
}

// ── Ingress ───────────────────────────────────────────────────────────────────

func makeIngress(ns, name string) *unstructured.Unstructured {
	u := makeObj("networking.k8s.io/v1", "Ingress", ns, name)
	u.Object["spec"] = map[string]interface{}{
		"rules": []interface{}{
			map[string]interface{}{
				"host": "example.com",
				"http": map[string]interface{}{
					"paths": []interface{}{
						map[string]interface{}{
							"path": "/",
							"backend": map[string]interface{}{
								"service": map[string]interface{}{
									"name": "my-svc",
									"port": map[string]interface{}{"number": int64(80)},
								},
							},
						},
					},
				},
			},
		},
	}
	return u
}

// ── ConfigMap ─────────────────────────────────────────────────────────────────

func makeConfigMap(ns, name string) *unstructured.Unstructured {
	u := makeObj("v1", "ConfigMap", ns, name)
	// Values MUST NOT appear in status_json; only key names should be captured.
	u.Object["data"] = map[string]interface{}{
		"key1": "SENSITIVE_VALUE_1",
		"key2": "SENSITIVE_VALUE_2",
	}
	return u
}

// ── Secret ────────────────────────────────────────────────────────────────────

func makeSecret(ns, name string) *unstructured.Unstructured {
	u := makeObj("v1", "Secret", ns, name)
	u.Object["type"] = "kubernetes.io/service-account-token"
	// .data and .stringData MUST NEVER appear in status_json.
	u.Object["data"] = map[string]interface{}{
		"token":  "dG9rZW4=", // base64("token")
		"ca.crt": "Y2VydA==", // base64("cert")
	}
	u.Object["stringData"] = map[string]interface{}{
		"password": "super-secret",
	}
	return u
}

// ── PVC ───────────────────────────────────────────────────────────────────────

func makePVC(ns, name string) *unstructured.Unstructured {
	u := makeObj("v1", "PersistentVolumeClaim", ns, name)
	u.Object["spec"] = map[string]interface{}{
		"storageClassName": "standard",
		"volumeName":       "",
	}
	u.Object["status"] = map[string]interface{}{"phase": "Pending"}
	return u
}

// ── PV ────────────────────────────────────────────────────────────────────────

func makePV(name string) *unstructured.Unstructured {
	u := makeObj("v1", "PersistentVolume", "", name)
	u.Object["spec"] = map[string]interface{}{
		"storageClassName": "standard",
		"claimRef": map[string]interface{}{
			"namespace": "default",
			"name":      "my-pvc",
			"uid":       "uid-my-pvc",
		},
	}
	u.Object["status"] = map[string]interface{}{"phase": "Available"}
	return u
}

// ── Node ──────────────────────────────────────────────────────────────────────

func makeNode(name string) *unstructured.Unstructured {
	u := makeObj("v1", "Node", "", name)
	u.Object["status"] = map[string]interface{}{
		"conditions": []interface{}{
			map[string]interface{}{"type": "Ready", "status": "True"},
			map[string]interface{}{"type": "MemoryPressure", "status": "False"},
			map[string]interface{}{"type": "DiskPressure", "status": "False"},
			map[string]interface{}{"type": "PIDPressure", "status": "False"},
			// This non-whitelisted condition must be filtered out:
			map[string]interface{}{"type": "NetworkUnavailable", "status": "False"},
		},
		"allocatable": map[string]interface{}{
			"cpu":    "4",
			"memory": "8Gi",
		},
	}
	return u
}

// ─────────────────────────── table-driven test runner ─────────────────────────

func TestNormalizer_ResourceTypes(t *testing.T) {
	deployGVR := schema.GroupVersionResource{Group: "apps", Version: "v1", Resource: "deployments"}
	rsGVR := schema.GroupVersionResource{Group: "apps", Version: "v1", Resource: "replicasets"}
	stsGVR := schema.GroupVersionResource{Group: "apps", Version: "v1", Resource: "statefulsets"}
	dsGVR := schema.GroupVersionResource{Group: "apps", Version: "v1", Resource: "daemonsets"}
	podGVRt := schema.GroupVersionResource{Group: "", Version: "v1", Resource: "pods"}
	jobGVR := schema.GroupVersionResource{Group: "batch", Version: "v1", Resource: "jobs"}
	cjGVR := schema.GroupVersionResource{Group: "batch", Version: "v1", Resource: "cronjobs"}
	svcGVR := schema.GroupVersionResource{Group: "", Version: "v1", Resource: "services"}
	epGVR := schema.GroupVersionResource{Group: "", Version: "v1", Resource: "endpoints"}
	epsGVR := schema.GroupVersionResource{Group: "discovery.k8s.io", Version: "v1", Resource: "endpointslices"}
	ingGVR := schema.GroupVersionResource{Group: "networking.k8s.io", Version: "v1", Resource: "ingresses"}
	cmGVR := schema.GroupVersionResource{Group: "", Version: "v1", Resource: "configmaps"}
	secGVR := schema.GroupVersionResource{Group: "", Version: "v1", Resource: "secrets"}
	pvcGVRt := schema.GroupVersionResource{Group: "", Version: "v1", Resource: "persistentvolumeclaims"}
	pvGVRt := schema.GroupVersionResource{Group: "", Version: "v1", Resource: "persistentvolumes"}
	nodeGVRt := schema.GroupVersionResource{Group: "", Version: "v1", Resource: "nodes"}

	cases := []resourceTypeTest{
		// ── 1. Deployment ─────────────────────────────────────────────────────
		{
			name: "Deployment",
			gvr:  deployGVR,
			makeBase: func() *unstructured.Unstructured {
				return makeDeployment("default", "my-deploy")
			},
			makeWhitelisted: func(base *unstructured.Unstructured) *unstructured.Unstructured {
				c := bumpRV(base, "2")
				c.Object["status"].(map[string]interface{})["availableReplicas"] = int64(1)
				return c
			},
			makeNonWhitelisted: withAnnotation,
			checkPayload: func(t *testing.T, obs ResourceObservation) {
				t.Helper()
				m := mustUnmarshalStatusJSON(t, obs)
				st := m["status"].(map[string]interface{})
				if got, _ := st["availableReplicas"].(float64); int64(got) != 1 {
					t.Errorf("availableReplicas: want 1, got %v", got)
				}
			},
		},
		// ── 2. ReplicaSet ─────────────────────────────────────────────────────
		{
			name: "ReplicaSet",
			gvr:  rsGVR,
			makeBase: func() *unstructured.Unstructured {
				return makeReplicaSet("default", "my-rs")
			},
			makeWhitelisted: func(base *unstructured.Unstructured) *unstructured.Unstructured {
				c := bumpRV(base, "2")
				c.Object["status"].(map[string]interface{})["availableReplicas"] = int64(1)
				return c
			},
			makeNonWhitelisted: withAnnotation,
			checkPayload: func(t *testing.T, obs ResourceObservation) {
				t.Helper()
				m := mustUnmarshalStatusJSON(t, obs)
				st := m["status"].(map[string]interface{})
				if got, _ := st["availableReplicas"].(float64); int64(got) != 1 {
					t.Errorf("availableReplicas: want 1, got %v", got)
				}
			},
		},
		// ── 3. StatefulSet ────────────────────────────────────────────────────
		{
			name: "StatefulSet",
			gvr:  stsGVR,
			makeBase: func() *unstructured.Unstructured {
				return makeStatefulSet("default", "my-sts")
			},
			makeWhitelisted: func(base *unstructured.Unstructured) *unstructured.Unstructured {
				c := bumpRV(base, "2")
				c.Object["status"].(map[string]interface{})["readyReplicas"] = int64(1)
				return c
			},
			makeNonWhitelisted: withAnnotation,
			checkPayload: func(t *testing.T, obs ResourceObservation) {
				t.Helper()
				m := mustUnmarshalStatusJSON(t, obs)
				st := m["status"].(map[string]interface{})
				if got, _ := st["readyReplicas"].(float64); int64(got) != 1 {
					t.Errorf("readyReplicas: want 1, got %v", got)
				}
			},
		},
		// ── 4. DaemonSet ──────────────────────────────────────────────────────
		{
			name: "DaemonSet",
			gvr:  dsGVR,
			makeBase: func() *unstructured.Unstructured {
				return makeDaemonSet("default", "my-ds")
			},
			makeWhitelisted: func(base *unstructured.Unstructured) *unstructured.Unstructured {
				c := bumpRV(base, "2")
				c.Object["status"].(map[string]interface{})["numberReady"] = int64(2)
				return c
			},
			makeNonWhitelisted: withAnnotation,
			checkPayload: func(t *testing.T, obs ResourceObservation) {
				t.Helper()
				m := mustUnmarshalStatusJSON(t, obs)
				st := m["status"].(map[string]interface{})
				if got, _ := st["numberReady"].(float64); int64(got) != 2 {
					t.Errorf("numberReady: want 2, got %v", got)
				}
			},
		},
		// ── 5. Pod ────────────────────────────────────────────────────────────
		{
			name: "Pod",
			gvr:  podGVRt,
			makeBase: func() *unstructured.Unstructured {
				return makePod("default", "my-pod", "Running")
			},
			makeWhitelisted: func(base *unstructured.Unstructured) *unstructured.Unstructured {
				c := bumpRV(base, "2")
				c.Object["status"].(map[string]interface{})["phase"] = "Failed"
				return c
			},
			makeNonWhitelisted: withAnnotation,
			checkPayload: func(t *testing.T, obs ResourceObservation) {
				t.Helper()
				m := mustUnmarshalStatusJSON(t, obs)
				st := m["status"].(map[string]interface{})
				if phase, _ := st["phase"].(string); phase != "Failed" {
					t.Errorf("phase: want Failed, got %q", phase)
				}
			},
		},
		// ── 6. Job ────────────────────────────────────────────────────────────
		{
			name: "Job",
			gvr:  jobGVR,
			makeBase: func() *unstructured.Unstructured {
				return makeJob("default", "my-job")
			},
			makeWhitelisted: func(base *unstructured.Unstructured) *unstructured.Unstructured {
				c := bumpRV(base, "2")
				c.Object["status"].(map[string]interface{})["succeeded"] = int64(1)
				c.Object["status"].(map[string]interface{})["active"] = int64(0)
				return c
			},
			makeNonWhitelisted: withAnnotation,
			checkPayload: func(t *testing.T, obs ResourceObservation) {
				t.Helper()
				m := mustUnmarshalStatusJSON(t, obs)
				st := m["status"].(map[string]interface{})
				if got, _ := st["succeeded"].(float64); int64(got) != 1 {
					t.Errorf("succeeded: want 1, got %v", got)
				}
			},
		},
		// ── 7. CronJob ────────────────────────────────────────────────────────
		{
			name: "CronJob",
			gvr:  cjGVR,
			makeBase: func() *unstructured.Unstructured {
				return makeCronJob("default", "my-cj")
			},
			makeWhitelisted: func(base *unstructured.Unstructured) *unstructured.Unstructured {
				c := bumpRV(base, "2")
				c.Object["status"].(map[string]interface{})["lastScheduleTime"] = "2024-01-02T00:00:00Z"
				return c
			},
			makeNonWhitelisted: withAnnotation,
			checkPayload: func(t *testing.T, obs ResourceObservation) {
				t.Helper()
				m := mustUnmarshalStatusJSON(t, obs)
				st := m["status"].(map[string]interface{})
				if ts, _ := st["lastScheduleTime"].(string); ts != "2024-01-02T00:00:00Z" {
					t.Errorf("lastScheduleTime: want 2024-01-02T00:00:00Z, got %q", ts)
				}
			},
		},
		// ── 8. Service ────────────────────────────────────────────────────────
		{
			name: "Service",
			gvr:  svcGVR,
			makeBase: func() *unstructured.Unstructured {
				return makeService("default", "my-svc")
			},
			makeWhitelisted: func(base *unstructured.Unstructured) *unstructured.Unstructured {
				c := bumpRV(base, "2")
				c.Object["spec"].(map[string]interface{})["type"] = "NodePort"
				return c
			},
			makeNonWhitelisted: withAnnotation,
			checkPayload: func(t *testing.T, obs ResourceObservation) {
				t.Helper()
				m := mustUnmarshalStatusJSON(t, obs)
				sp := m["spec"].(map[string]interface{})
				if t2, _ := sp["type"].(string); t2 != "NodePort" {
					t.Errorf("spec.type: want NodePort, got %q", t2)
				}
				ports, _ := sp["ports"].([]interface{})
				if len(ports) != 1 {
					t.Fatalf("spec.ports: want 1, got %v", sp["ports"])
				}
				p0 := ports[0].(map[string]interface{})
				if p0["port"] != float64(80) || p0["targetPort"] != float64(8080) || p0["appProtocol"] != nil {
					t.Errorf("spec.ports[0]: 포트·대상 포트만 남아야 한다, got %v", p0)
				}
			},
		},
		// ── 9. Endpoints ──────────────────────────────────────────────────────
		{
			name: "Endpoints",
			gvr:  epGVR,
			makeBase: func() *unstructured.Unstructured {
				return makeEndpoints("default", "my-ep")
			},
			makeWhitelisted: func(base *unstructured.Unstructured) *unstructured.Unstructured {
				// Change: remove one ready address (readyAddressCount: 2 → 1).
				c := bumpRV(base, "2")
				c.Object["subsets"] = []interface{}{
					map[string]interface{}{
						"addresses": []interface{}{
							map[string]interface{}{"ip": "10.0.0.1"},
						},
						"notReadyAddresses": []interface{}{
							map[string]interface{}{"ip": "10.0.0.2"},
						},
					},
				}
				return c
			},
			makeNonWhitelisted: withAnnotation,
			checkPayload: func(t *testing.T, obs ResourceObservation) {
				t.Helper()
				m := mustUnmarshalStatusJSON(t, obs)
				if got, _ := m["readyAddressCount"].(float64); int64(got) != 1 {
					t.Errorf("readyAddressCount: want 1, got %v", got)
				}
				if got, _ := m["notReadyAddressCount"].(float64); int64(got) != 1 {
					t.Errorf("notReadyAddressCount: want 1, got %v", got)
				}
			},
		},
		// ── 10. EndpointSlice ─────────────────────────────────────────────────
		{
			name: "EndpointSlice",
			gvr:  epsGVR,
			makeBase: func() *unstructured.Unstructured {
				return makeEndpointSlice("default", "my-eps")
			},
			makeWhitelisted: func(base *unstructured.Unstructured) *unstructured.Unstructured {
				// Move one endpoint to not-ready.
				c := bumpRV(base, "2")
				c.Object["endpoints"] = []interface{}{
					map[string]interface{}{
						"addresses":  []interface{}{"10.0.0.1"},
						"conditions": map[string]interface{}{"ready": true},
					},
					map[string]interface{}{
						"addresses":  []interface{}{"10.0.0.2"},
						"conditions": map[string]interface{}{"ready": false},
					},
				}
				return c
			},
			makeNonWhitelisted: withAnnotation,
			checkPayload: func(t *testing.T, obs ResourceObservation) {
				t.Helper()
				m := mustUnmarshalStatusJSON(t, obs)
				if got, _ := m["readyEndpointCount"].(float64); int64(got) != 1 {
					t.Errorf("readyEndpointCount: want 1, got %v", got)
				}
				if got, _ := m["notReadyEndpointCount"].(float64); int64(got) != 1 {
					t.Errorf("notReadyEndpointCount: want 1, got %v", got)
				}
			},
		},
		// ── 11. Ingress ───────────────────────────────────────────────────────
		{
			name: "Ingress",
			gvr:  ingGVR,
			makeBase: func() *unstructured.Unstructured {
				return makeIngress("default", "my-ing")
			},
			makeWhitelisted: func(base *unstructured.Unstructured) *unstructured.Unstructured {
				// Add a second rule.
				c := bumpRV(base, "2")
				c.Object["spec"].(map[string]interface{})["rules"] = []interface{}{
					map[string]interface{}{"host": "example.com"},
					map[string]interface{}{"host": "api.example.com"},
				}
				return c
			},
			makeNonWhitelisted: withAnnotation,
			checkPayload: func(t *testing.T, obs ResourceObservation) {
				t.Helper()
				m := mustUnmarshalStatusJSON(t, obs)
				sp := m["spec"].(map[string]interface{})
				rules, _ := sp["rules"].([]interface{})
				if len(rules) != 2 {
					t.Errorf("spec.rules: want 2 rules, got %d", len(rules))
				}
			},
		},
		// ── 12. ConfigMap ─────────────────────────────────────────────────────
		{
			name: "ConfigMap",
			gvr:  cmGVR,
			makeBase: func() *unstructured.Unstructured {
				return makeConfigMap("default", "my-cm")
			},
			// Adding a new key is a whitelisted change (key set changes).
			makeWhitelisted: func(base *unstructured.Unstructured) *unstructured.Unstructured {
				c := bumpRV(base, "2")
				c.Object["data"] = map[string]interface{}{
					"key1": "SENSITIVE_VALUE_1",
					"key2": "SENSITIVE_VALUE_2",
					"key3": "SENSITIVE_VALUE_3", // new key
				}
				return c
			},
			// Value changes are tracked too (configkeys_test.go), so only metadata churn is suppressed.
			makeNonWhitelisted: withAnnotation,
			checkPayload: func(t *testing.T, obs ResourceObservation) {
				t.Helper()
				m := mustUnmarshalStatusJSON(t, obs)
				// Should have key names only, not values.
				keys, _ := m["dataKeys"].([]interface{})
				if len(keys) != 3 {
					t.Errorf("dataKeys: want 3 keys, got %d", len(keys))
				}
				// Verify values are not present.
				raw := string(obs.StatusJSON)
				for _, sensitive := range []string{"SENSITIVE_VALUE", "CHANGED_BUT_NOT_TRACKED"} {
					if contains(raw, sensitive) {
						t.Errorf("StatusJSON contains sensitive value %q", sensitive)
					}
				}
			},
		},
		// ── 13. Secret ────────────────────────────────────────────────────────
		{
			name: "Secret",
			gvr:  secGVR,
			makeBase: func() *unstructured.Unstructured {
				return makeSecret("default", "my-secret")
			},
			// Only the type field is whitelisted for Secrets.
			makeWhitelisted: func(base *unstructured.Unstructured) *unstructured.Unstructured {
				c := bumpRV(base, "2")
				c.Object["type"] = "Opaque"
				return c
			},
			// Changing .data is non-whitelisted (always suppressed for Secrets).
			makeNonWhitelisted: func(base *unstructured.Unstructured) *unstructured.Unstructured {
				c := bumpRV(base, "2")
				c.Object["data"] = map[string]interface{}{
					"token":     "bmV3dG9rZW4=", // different base64 value
					"ca.crt":    "bmV3Y2VydA==",
					"extra-key": "ZXh0cmE=",
				}
				return c
			},
			checkPayload: func(t *testing.T, obs ResourceObservation) {
				t.Helper()
				m := mustUnmarshalStatusJSON(t, obs)
				// type field should be present.
				if typ, _ := m["type"].(string); typ != "Opaque" {
					t.Errorf("type: want Opaque, got %q", typ)
				}
				// data and stringData must NEVER appear.
				raw := string(obs.StatusJSON)
				for _, forbidden := range []string{`"data"`, `"stringData"`, "dG9rZW4", "super-secret", "bmV3dG9rZW4"} {
					if contains(raw, forbidden) {
						t.Errorf("Secret StatusJSON contains forbidden field/value %q: %s", forbidden, raw)
					}
				}
			},
		},
		// ── 14. PVC ───────────────────────────────────────────────────────────
		{
			name: "PVC",
			gvr:  pvcGVRt,
			makeBase: func() *unstructured.Unstructured {
				return makePVC("default", "my-pvc")
			},
			makeWhitelisted: func(base *unstructured.Unstructured) *unstructured.Unstructured {
				c := bumpRV(base, "2")
				c.Object["status"].(map[string]interface{})["phase"] = "Bound"
				c.Object["spec"].(map[string]interface{})["volumeName"] = "pvc-abc123"
				return c
			},
			makeNonWhitelisted: withAnnotation,
			checkPayload: func(t *testing.T, obs ResourceObservation) {
				t.Helper()
				m := mustUnmarshalStatusJSON(t, obs)
				st := m["status"].(map[string]interface{})
				if phase, _ := st["phase"].(string); phase != "Bound" {
					t.Errorf("phase: want Bound, got %q", phase)
				}
			},
		},
		// ── 15. PV ────────────────────────────────────────────────────────────
		{
			name: "PV",
			gvr:  pvGVRt,
			makeBase: func() *unstructured.Unstructured {
				return makePV("my-pv")
			},
			makeWhitelisted: func(base *unstructured.Unstructured) *unstructured.Unstructured {
				c := bumpRV(base, "2")
				c.Object["status"].(map[string]interface{})["phase"] = "Bound"
				return c
			},
			makeNonWhitelisted: withAnnotation,
			checkPayload: func(t *testing.T, obs ResourceObservation) {
				t.Helper()
				m := mustUnmarshalStatusJSON(t, obs)
				st := m["status"].(map[string]interface{})
				if phase, _ := st["phase"].(string); phase != "Bound" {
					t.Errorf("phase: want Bound, got %q", phase)
				}
			},
		},
		// ── 16. Node ──────────────────────────────────────────────────────────
		{
			name: "Node",
			gvr:  nodeGVRt,
			makeBase: func() *unstructured.Unstructured {
				return makeNode("worker-1")
			},
			makeWhitelisted: func(base *unstructured.Unstructured) *unstructured.Unstructured {
				// Flip Ready condition to False (node becomes NotReady).
				c := bumpRV(base, "2")
				c.Object["status"].(map[string]interface{})["conditions"] = []interface{}{
					map[string]interface{}{"type": "Ready", "status": "False", "reason": "KubeletNotReady"},
					map[string]interface{}{"type": "MemoryPressure", "status": "False"},
					map[string]interface{}{"type": "DiskPressure", "status": "False"},
					map[string]interface{}{"type": "PIDPressure", "status": "False"},
					// NetworkUnavailable is still non-whitelisted and should remain filtered.
					map[string]interface{}{"type": "NetworkUnavailable", "status": "False"},
				}
				return c
			},
			makeNonWhitelisted: withAnnotation, // 라벨 변경은 이제 기록한다 (TestMetaAndSchedulingFields)
			checkPayload: func(t *testing.T, obs ResourceObservation) {
				t.Helper()
				m := mustUnmarshalStatusJSON(t, obs)
				st := m["status"].(map[string]interface{})
				conds, _ := st["conditions"].([]interface{})

				// NetworkUnavailable must NOT appear in the extracted conditions.
				for _, raw := range conds {
					c := raw.(map[string]interface{})
					if typ, _ := c["type"].(string); typ == "NetworkUnavailable" {
						t.Error("NetworkUnavailable condition leaked into Node whitelist")
					}
				}

				// Ready condition with new status must be present.
				foundReady := false
				for _, raw := range conds {
					c := raw.(map[string]interface{})
					if typ, _ := c["type"].(string); typ == "Ready" {
						foundReady = true
						if s, _ := c["status"].(string); s != "False" {
							t.Errorf("Ready condition status: want False, got %q", s)
						}
					}
				}
				if !foundReady {
					t.Error("Ready condition not found in Node whitelist output")
				}
			},
		},
	}

	for _, tc := range cases {
		tc := tc
		runResourceTypeTests(t, tc)
	}
}

// ─────────────────────── derived status tests ─────────────────────────────────

func TestNormalizer_DerivedStatus_Pod(t *testing.T) {
	gvr := schema.GroupVersionResource{Group: "", Version: "v1", Resource: "pods"}

	tests := []struct {
		name       string
		obj        *unstructured.Unstructured
		wantStatus DerivedStatus
		wantReason string
	}{
		{
			name: "Quarantined",
			obj: func() *unstructured.Unstructured {
				u := makeObj("v1", "Pod", "default", "pod-1")
				u.SetLabels(map[string]string{"kubescope.io/quarantine": "true"})
				u.Object["status"] = map[string]interface{}{"phase": "Running"}
				return u
			}(),
			wantStatus: DerivedStatusError,
			wantReason: "Quarantined",
		},
		{
			name: "Running_AllReady_Healthy",
			obj: func() *unstructured.Unstructured {
				u := makeObj("v1", "Pod", "default", "pod-1")
				u.Object["status"] = map[string]interface{}{
					"phase": "Running",
					"containerStatuses": []interface{}{
						map[string]interface{}{"name": "app", "ready": true},
					},
				}
				return u
			}(),
			wantStatus: DerivedStatusHealthy,
			wantReason: "",
		},
		{
			name: "CrashLoopBackOff_Error",
			obj: func() *unstructured.Unstructured {
				u := makeObj("v1", "Pod", "default", "pod-2")
				u.Object["status"] = map[string]interface{}{
					"phase": "Running",
					"containerStatuses": []interface{}{
						map[string]interface{}{
							"name":  "app",
							"ready": false,
							"state": map[string]interface{}{
								"waiting": map[string]interface{}{
									"reason": "CrashLoopBackOff",
								},
							},
						},
					},
				}
				return u
			}(),
			wantStatus: DerivedStatusError,
			wantReason: "CrashLoopBackOff",
		},
		{
			name: "ImagePullBackOff_Error",
			obj: func() *unstructured.Unstructured {
				u := makeObj("v1", "Pod", "default", "pod-3")
				u.Object["status"] = map[string]interface{}{
					"phase": "Pending",
					"containerStatuses": []interface{}{
						map[string]interface{}{
							"name":  "app",
							"ready": false,
							"state": map[string]interface{}{
								"waiting": map[string]interface{}{
									"reason": "ImagePullBackOff",
								},
							},
						},
					},
				}
				return u
			}(),
			wantStatus: DerivedStatusError,
			wantReason: "ImagePullBackOff",
		},
		{
			name: "OOMKilled_lastState_Degraded",
			obj: func() *unstructured.Unstructured {
				u := makeObj("v1", "Pod", "default", "pod-4")
				u.Object["status"] = map[string]interface{}{
					"phase": "Running",
					"containerStatuses": []interface{}{
						map[string]interface{}{
							"name":  "app",
							"ready": true,
							"lastState": map[string]interface{}{
								"terminated": map[string]interface{}{
									"reason":   "OOMKilled",
									"exitCode": int64(137),
								},
							},
						},
					},
				}
				return u
			}(),
			wantStatus: DerivedStatusDegraded,
			wantReason: "OOMKilled",
		},
		{
			name: "Pending_FailedScheduling",
			obj: func() *unstructured.Unstructured {
				u := makeObj("v1", "Pod", "default", "pod-5")
				u.Object["status"] = map[string]interface{}{
					"phase": "Pending",
					"conditions": []interface{}{
						map[string]interface{}{
							"type":   "PodScheduled",
							"status": "False",
							"reason": "Unschedulable",
						},
					},
				}
				return u
			}(),
			wantStatus: DerivedStatusPending,
			wantReason: "FailedScheduling",
		},
		{
			name: "Succeeded_Healthy",
			obj: func() *unstructured.Unstructured {
				u := makeObj("v1", "Pod", "default", "pod-6")
				u.Object["status"] = map[string]interface{}{"phase": "Succeeded"}
				return u
			}(),
			wantStatus: DerivedStatusHealthy,
			wantReason: "",
		},
		{
			name: "Failed_Error",
			obj: func() *unstructured.Unstructured {
				u := makeObj("v1", "Pod", "default", "pod-7")
				u.Object["status"] = map[string]interface{}{"phase": "Failed"}
				return u
			}(),
			wantStatus: DerivedStatusError,
			wantReason: "PodFailed",
		},
	}

	for _, tc := range tests {
		tc := tc
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			n, sink := newNorm()
			n.OnAdd(gvr, tc.obj, false)
			got := sink.drain()
			if len(got) != 1 {
				t.Fatalf("expected 1 observation, got %d", len(got))
			}
			o := got[0]
			if o.DerivedStatus != tc.wantStatus {
				t.Errorf("DerivedStatus: want %s, got %s", tc.wantStatus, o.DerivedStatus)
			}
			if o.StatusReason != tc.wantReason {
				t.Errorf("StatusReason: want %q, got %q", tc.wantReason, o.StatusReason)
			}
		})
	}
}

func TestNormalizer_DerivedStatus_Deployment(t *testing.T) {
	gvr := schema.GroupVersionResource{Group: "apps", Version: "v1", Resource: "deployments"}

	tests := []struct {
		name       string
		desired    int64
		available  int64
		wantStatus DerivedStatus
	}{
		{"Healthy", 3, 3, DerivedStatusHealthy},
		{"Degraded", 3, 1, DerivedStatusDegraded},
		{"Error_Zero", 3, 0, DerivedStatusError},
	}

	for _, tc := range tests {
		tc := tc
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			u := makeObj("apps/v1", "Deployment", "default", "my-deploy")
			u.Object["spec"] = map[string]interface{}{"replicas": tc.desired}
			u.Object["status"] = map[string]interface{}{
				"replicas":          tc.desired,
				"updatedReplicas":   tc.desired, // 롤아웃이 끝난 상태
				"availableReplicas": tc.available,
			}

			n, sink := newNorm()
			n.OnAdd(gvr, u, false)
			got := sink.drain()
			if len(got) != 1 {
				t.Fatalf("expected 1 observation, got %d", len(got))
			}
			if got[0].DerivedStatus != tc.wantStatus {
				t.Errorf("DerivedStatus: want %s, got %s", tc.wantStatus, got[0].DerivedStatus)
			}
		})
	}
}

func TestNormalizer_DerivedStatus_Node(t *testing.T) {
	gvr := schema.GroupVersionResource{Group: "", Version: "v1", Resource: "nodes"}

	tests := []struct {
		name        string
		readyStatus string
		pressure    string
		wantStatus  DerivedStatus
		wantReason  string
	}{
		{"Ready_True_Healthy", "True", "", DerivedStatusHealthy, ""},
		{"Ready_False_Error", "False", "", DerivedStatusError, "NodeNotReady"},
		{"Ready_Unknown_Error", "Unknown", "", DerivedStatusError, "NodeStatusUnknown"},
		{"DiskPressure_Degraded", "True", "DiskPressure", DerivedStatusDegraded, "DiskPressure"},
		{"Down_Beats_Pressure", "Unknown", "MemoryPressure", DerivedStatusError, "NodeStatusUnknown"},
	}

	for _, tc := range tests {
		tc := tc
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			u := makeNode("node-1")
			u.Object["status"].(map[string]interface{})["conditions"] = []interface{}{
				map[string]interface{}{"type": tc.pressure, "status": "True"},
				map[string]interface{}{"type": "Ready", "status": tc.readyStatus},
			}

			n, sink := newNorm()
			n.OnAdd(gvr, u, false)
			got := sink.drain()
			if len(got) != 1 {
				t.Fatalf("expected 1 observation, got %d", len(got))
			}
			if got[0].DerivedStatus != tc.wantStatus || got[0].StatusReason != tc.wantReason {
				t.Errorf("want %s %q, got %s %q", tc.wantStatus, tc.wantReason, got[0].DerivedStatus, got[0].StatusReason)
			}
		})
	}
}

// ──────────────────────────── security tests ─────────────────────────────────

// TestNormalizer_SecretDataNeverInStatusJSON verifies the OSS trust boundary:
// Secret .data and .stringData values must never appear in the emitted StatusJSON.
func TestNormalizer_SecretDataNeverInStatusJSON(t *testing.T) {
	gvr := schema.GroupVersionResource{Group: "", Version: "v1", Resource: "secrets"}
	sec := makeSecret("default", "my-secret")

	n, sink := newNorm()
	n.OnAdd(gvr, sec, false)
	got := sink.drain()
	if len(got) != 1 {
		t.Fatalf("expected 1 observation, got %d", len(got))
	}

	raw := string(got[0].StatusJSON)
	for _, forbidden := range []string{
		"dG9rZW4=",     // base64("token")
		"Y2VydA==",     // base64("cert")
		"super-secret", // stringData value
		`"data"`,
		`"stringData"`,
	} {
		if contains(raw, forbidden) {
			t.Errorf("Secret StatusJSON contains forbidden token %q\nStatusJSON: %s", forbidden, raw)
		}
	}

	// Only the 'type' field should appear.
	var m map[string]interface{}
	if err := json.Unmarshal(got[0].StatusJSON, &m); err != nil {
		t.Fatalf("unmarshal: %v", err)
	}
	if typ, _ := m["type"].(string); typ != "kubernetes.io/service-account-token" {
		t.Errorf("type: want kubernetes.io/service-account-token, got %q", typ)
	}
}

// TestNormalizer_ConfigMapValuesNeverInStatusJSON verifies that ConfigMap .data
// values are suppressed and only key names are stored.
func TestNormalizer_ConfigMapValuesNeverInStatusJSON(t *testing.T) {
	gvr := schema.GroupVersionResource{Group: "", Version: "v1", Resource: "configmaps"}
	cm := makeConfigMap("default", "my-cm")

	n, sink := newNorm()
	n.OnAdd(gvr, cm, false)
	got := sink.drain()
	if len(got) != 1 {
		t.Fatalf("expected 1 observation, got %d", len(got))
	}

	raw := string(got[0].StatusJSON)
	for _, forbidden := range []string{"SENSITIVE_VALUE_1", "SENSITIVE_VALUE_2"} {
		if contains(raw, forbidden) {
			t.Errorf("ConfigMap StatusJSON contains forbidden value %q\nStatusJSON: %s", forbidden, raw)
		}
	}

	// Key names should be present.
	var m map[string]interface{}
	if err := json.Unmarshal(got[0].StatusJSON, &m); err != nil {
		t.Fatalf("unmarshal: %v", err)
	}
	keys, _ := m["dataKeys"].([]interface{})
	if len(keys) != 2 {
		t.Errorf("dataKeys: want 2, got %d: %v", len(keys), keys)
	}
}

// ──────────────────── container status whitelist test ────────────────────────

// TestNormalizer_PodContainerStatus_CrashLoopExtracted verifies that the
// container waiting reason appears in the Pod's StatusJSON.
func TestNormalizer_PodContainerStatus_CrashLoopExtracted(t *testing.T) {
	gvr := schema.GroupVersionResource{Group: "", Version: "v1", Resource: "pods"}

	base := makeObj("v1", "Pod", "default", "crashy")
	base.Object["status"] = map[string]interface{}{
		"phase": "Running",
		"containerStatuses": []interface{}{
			map[string]interface{}{
				"name":         "app",
				"ready":        false,
				"restartCount": int64(5),
				"state": map[string]interface{}{
					"waiting": map[string]interface{}{
						"reason":  "CrashLoopBackOff",
						"message": "back-off 5m0s restarting failed container",
					},
				},
				"lastState": map[string]interface{}{
					"terminated": map[string]interface{}{
						"reason":   "Error",
						"exitCode": int64(1),
					},
				},
			},
		},
	}

	n, sink := newNorm()
	n.OnAdd(gvr, base, false)
	got := sink.drain()
	if len(got) != 1 {
		t.Fatalf("expected 1 observation, got %d", len(got))
	}

	m := mustUnmarshalStatusJSON(t, got[0])
	st := m["status"].(map[string]interface{})
	css, _ := st["containerStatuses"].([]interface{})
	if len(css) != 1 {
		t.Fatalf("containerStatuses: want 1, got %d", len(css))
	}
	cs := css[0].(map[string]interface{})

	// waiting.reason must be extracted.
	stateMap := cs["state"].(map[string]interface{})
	waitMap := stateMap["waiting"].(map[string]interface{})
	if reason, _ := waitMap["reason"].(string); reason != "CrashLoopBackOff" {
		t.Errorf("waiting.reason: want CrashLoopBackOff, got %q", reason)
	}

	// message must NOT be extracted (not in whitelist).
	if _, hasMsg := waitMap["message"]; hasMsg {
		t.Error("waiting.message leaked into Pod whitelist output (not whitelisted)")
	}

	// lastState.terminated.exitCode must be extracted.
	lastState := cs["lastState"].(map[string]interface{})
	term := lastState["terminated"].(map[string]interface{})
	if ec, _ := term["exitCode"].(float64); int64(ec) != 1 {
		t.Errorf("lastState.terminated.exitCode: want 1, got %v", ec)
	}
}

// ─────────────────── node condition filtering test ───────────────────────────

// TestNormalizer_NodeConditionFiltering verifies that non-whitelisted Node
// conditions (e.g. NetworkUnavailable) are excluded from the extracted fields.
func TestNormalizer_NodeConditionFiltering(t *testing.T) {
	gvr := schema.GroupVersionResource{Group: "", Version: "v1", Resource: "nodes"}
	node := makeNode("worker-1")

	n, sink := newNorm()
	n.OnAdd(gvr, node, false)
	got := sink.drain()
	if len(got) != 1 {
		t.Fatalf("expected 1 observation, got %d", len(got))
	}

	m := mustUnmarshalStatusJSON(t, got[0])
	st := m["status"].(map[string]interface{})
	conds, _ := st["conditions"].([]interface{})

	for _, raw := range conds {
		c := raw.(map[string]interface{})
		if typ, _ := c["type"].(string); typ == "NetworkUnavailable" {
			t.Error("NetworkUnavailable condition leaked into Node whitelist")
		}
	}

	// The 4 whitelisted condition types must all be present.
	found := make(map[string]bool)
	for _, raw := range conds {
		c := raw.(map[string]interface{})
		if typ, _ := c["type"].(string); nodeConditionTypes[typ] {
			found[typ] = true
		}
	}
	for _, want := range []string{"Ready", "MemoryPressure", "DiskPressure", "PIDPressure"} {
		if !found[want] {
			t.Errorf("Node condition %q not found in whitelist output", want)
		}
	}
}

// ─────────────────────────── OwnerRef test ───────────────────────────────────

func TestNormalizer_OwnerReferences_Extracted(t *testing.T) {
	gvr := schema.GroupVersionResource{Group: "", Version: "v1", Resource: "pods"}
	pod := makeObj("v1", "Pod", "default", "my-pod")

	// Use the typed metav1.OwnerReference so SetOwnerReferences is satisfied.
	isController := true
	pod.SetOwnerReferences([]metav1.OwnerReference{
		{
			APIVersion: "apps/v1",
			Kind:       "ReplicaSet",
			Name:       "my-rs",
			UID:        "uid-rs",
			Controller: &isController,
		},
	})

	n, sink := newNorm()
	n.OnAdd(gvr, pod, false)
	got := sink.drain()
	if len(got) != 1 {
		t.Fatalf("expected 1 observation, got %d", len(got))
	}

	refs := got[0].OwnerReferences
	if len(refs) != 1 {
		t.Fatalf("OwnerReferences: want 1, got %d", len(refs))
	}
	if refs[0].Kind != "ReplicaSet" {
		t.Errorf("OwnerRef.Kind: want ReplicaSet, got %q", refs[0].Kind)
	}
	if refs[0].UID != "uid-rs" {
		t.Errorf("OwnerRef.UID: want uid-rs, got %q", refs[0].UID)
	}
	if !refs[0].Controller {
		t.Error("OwnerRef.Controller: want true, got false")
	}
}

// ─────────────────────── unknown GVR conservative emit ───────────────────────

func TestNormalizer_UnknownGVR_ConservativeEmit(t *testing.T) {
	n, sink := newNorm()
	unknownGVR := schema.GroupVersionResource{Group: "custom.io", Version: "v1", Resource: "widgets"}
	old := makeObj("custom.io/v1", "Widget", "default", "w1")
	new_ := bumpRV(old, "2")
	// Even with no extractor registered, OnUpdate must emit (conservative).
	n.OnUpdate(unknownGVR, old, new_)
	got := sink.drain()
	if len(got) != 1 {
		t.Fatalf("unknown GVR: expected 1 (conservative) observation, got %d: %+v", len(got), got)
	}
}

// ─────────────────────────── helper ──────────────────────────────────────────

// contains checks if s contains substr (simple string scan).
func contains(s, substr string) bool {
	return len(s) >= len(substr) && func() bool {
		for i := 0; i <= len(s)-len(substr); i++ {
			if s[i:i+len(substr)] == substr {
				return true
			}
		}
		return false
	}()
}

// EndpointSlice 가 가리키는 Pod 의 UID 를 정렬해 싣는다 (Service → Pod 관계용). Pod 가 아닌 대상은 뺀다.
func TestExtractEndpointSlice_PodTargets(t *testing.T) {
	u := makeObj("discovery.k8s.io/v1", "EndpointSlice", "default", "eps")
	ep := func(kind, uid string) map[string]interface{} {
		return map[string]interface{}{"addresses": []interface{}{"10.0.0.1"},
			"targetRef": map[string]interface{}{"kind": kind, "uid": uid}}
	}
	u.Object["endpoints"] = []interface{}{ep("Pod", "b"), ep("Node", "n"), ep("Pod", "a"),
		map[string]interface{}{"addresses": []interface{}{"10.0.0.9"}}}
	got := extractEndpointSlice(u)
	targets, _ := got["targets"].([]interface{})
	if len(targets) != 2 || targets[0] != "a" || targets[1] != "b" {
		t.Fatalf("targets = %v", got["targets"])
	}
	if _, ok := extractEndpointSlice(makeEndpointSlice("default", "x"))["targets"]; ok {
		t.Fatal("대상이 없으면 targets 를 넣지 않는다")
	}
}

func deployObj(gen, observed, desired, total, updated, available int64, progressing string) *unstructured.Unstructured {
	u := makeObj("apps/v1", "Deployment", "default", "web")
	u.SetGeneration(gen)
	u.Object["spec"] = map[string]interface{}{"replicas": desired}
	st := map[string]interface{}{"observedGeneration": observed, "replicas": total, "updatedReplicas": updated, "availableReplicas": available}
	if progressing != "" {
		reason := "ProgressDeadlineExceeded"
		if progressing == "True" {
			reason = "NewReplicaSetAvailable" // 배포가 끝난 뒤 컨트롤러가 남기는 값
		}
		st["conditions"] = []interface{}{map[string]interface{}{"type": "Progressing", "status": progressing, "reason": reason}}
	}
	u.Object["status"] = st
	return u
}

// 롤아웃 중인 Deployment 는 고장이 아니다. 기한을 넘기거나 롤아웃이 끝났는데 파드가 없을 때만 오류다.
func TestDeploymentDerivedStatus(t *testing.T) {
	for name, c := range map[string]struct {
		obj    *unstructured.Unstructured
		status DerivedStatus
		reason string
	}{
		"안정":           {deployObj(2, 2, 3, 3, 3, 3, "True"), DerivedStatusHealthy, ""},
		"롤아웃 중, 일부 가용": {deployObj(3, 3, 3, 4, 1, 3, "True"), DerivedStatusHealthy, "RollingUpdate"},
		"롤아웃 끝, 가용 없음": {deployObj(1, 1, 1, 1, 1, 0, "True"), DerivedStatusError, "NoAvailableReplicas"},
		"새 세대를 아직 못 봄": {deployObj(3, 2, 1, 1, 1, 0, "True"), DerivedStatusPending, "Progressing"},
		"새 파드 뜨는 중":    {deployObj(2, 2, 1, 1, 0, 0, "True"), DerivedStatusPending, "Progressing"},
		"기한 초과":        {deployObj(2, 2, 1, 2, 1, 1, "False"), DerivedStatusError, "ProgressDeadlineExceeded"},
		"안정인데 파드가 죽음":  {deployObj(2, 2, 3, 3, 3, 1, "True"), DerivedStatusDegraded, "InsufficientReplicas"},
		"0 개로 줄임":      {deployObj(2, 2, 0, 0, 0, 0, "True"), DerivedStatusHealthy, ""},
	} {
		if s, r := computeDerivedStatus(deploymentGVR, c.obj); s != c.status || r != c.reason {
			t.Errorf("%s: %s/%s (기대 %s/%s)", name, s, r, c.status, c.reason)
		}
	}
}

// 지워지는 중인 Pod 는 phase 가 Failed 여도 종료 중이다. 수집 필드가 같아도 판정이 바뀌면 관측을 내보낸다.
func TestTerminatingPodIsNotAnError(t *testing.T) {
	pod := func(rv string, deleting bool) *unstructured.Unstructured {
		u := makeObj("v1", "Pod", "default", "p")
		u.SetResourceVersion(rv)
		u.Object["status"] = map[string]interface{}{"phase": "Failed"}
		if deleting {
			now := metav1.Now()
			u.SetDeletionTimestamp(&now)
		}
		return u
	}
	if s, r := computeDerivedStatus(podGVR, pod("1", true)); s != DerivedStatusTerminating || r != "Terminating" {
		t.Fatalf("%s/%s", s, r)
	}
	if s, _ := computeDerivedStatus(podGVR, pod("1", false)); s != DerivedStatusError {
		t.Fatalf("지워지는 중이 아니면 오류다: %s", s)
	}
	n := NewNormalizer("c", nil)
	if !n.hasWhitelistedChange(podGVR, pod("1", false), pod("2", true)) {
		t.Fatal("판정이 바뀌었는데 내보내지 않았다")
	}
	if n.hasWhitelistedChange(podGVR, pod("2", true), pod("3", true)) {
		t.Fatal("바뀐 것이 없는데 내보냈다")
	}
}

// 가용 파드가 없는 ReplicaSet 은 오류가 아니라 대기다 (만들어진 직후에도 그렇다). 일부만 가용이면 저하.
func TestReplicaSetWithoutPodsIsPending(t *testing.T) {
	rs := func(desired, available int64) *unstructured.Unstructured {
		u := makeObj("apps/v1", "ReplicaSet", "default", "rs")
		u.Object["spec"] = map[string]interface{}{"replicas": desired}
		u.Object["status"] = map[string]interface{}{"availableReplicas": available}
		return u
	}
	if s, r := computeDerivedStatus(replicaSetGVR, rs(2, 0)); s != DerivedStatusPending || r != "NoAvailableReplicas" {
		t.Fatalf("%s/%s", s, r)
	}
	if s, _ := computeDerivedStatus(replicaSetGVR, rs(2, 1)); s != DerivedStatusDegraded {
		t.Fatalf("%s", s)
	}
	if s, _ := computeDerivedStatus(replicaSetGVR, rs(0, 0)); s != DerivedStatusHealthy {
		t.Fatalf("%s", s)
	}
}

// Pod 는 컨테이너 이름·이미지를, 모든 종류는 만들어진 시각을 싣는다. 환경 변수 같은 것은 싣지 않는다.
func TestObservationCarriesImagesAndCreatedAt(t *testing.T) {
	u := makeObj("v1", "Pod", "default", "p")
	u.SetCreationTimestamp(metav1.NewTime(time.Date(2026, 11, 30, 1, 2, 3, 0, time.UTC)))
	u.Object["spec"] = map[string]interface{}{"nodeName": "n1", "containers": []interface{}{
		map[string]interface{}{"name": "app", "image": "repo/app:1", "env": []interface{}{map[string]interface{}{"name": "TOKEN", "value": "s3cret"}}},
	}}
	n, sink := newNorm()
	n.OnAdd(podGVR, u, false)
	got := string(sink.drain()[0].StatusJSON)
	for _, want := range []string{`"createdAt":"2026-11-30T01:02:03Z"`, `"image":"repo/app:1"`, `"name":"app"`} {
		if !strings.Contains(got, want) {
			t.Errorf("%s 가 없다: %s", want, got)
		}
	}
	if strings.Contains(got, "s3cret") || strings.Contains(got, "TOKEN") {
		t.Fatalf("환경 변수가 들어갔다: %s", got)
	}
}

// 소스가 여럿이면 Git 소스(매니페스트 경로가 있는 것을 앞세워)와 그 자리의 revision 을 고른다.
func TestApplicationMultiSourcePicksGit(t *testing.T) {
	chart := map[string]interface{}{"repoURL": "https://charts.example/x", "chart": "postgresql", "targetRevision": "16.7.26"}
	values := map[string]interface{}{"repoURL": "https://github.com/me/homelab.git", "ref": "values", "targetRevision": "main"}
	manifests := map[string]interface{}{"repoURL": "https://github.com/me/homelab.git", "path": "apps/keycloak", "targetRevision": "main"}
	for name, c := range map[string]struct {
		sources []interface{}
		revs    []interface{}
		repo    string
		rev     string
	}{
		"차트 + 값 파일":       {[]interface{}{chart, values}, []interface{}{"16.7.26", "aaa111"}, "https://github.com/me/homelab.git", "aaa111"},
		"차트 + 값 + 매니페스트": {[]interface{}{chart, values, manifests}, []interface{}{"16.7.26", "aaa111", "bbb222"}, "https://github.com/me/homelab.git", "bbb222"},
		"차트뿐":             {[]interface{}{chart}, []interface{}{"16.7.26"}, "https://charts.example/x", "16.7.26"},
	} {
		u := makeObj("argoproj.io/v1alpha1", "Application", "cicd", "kc")
		u.Object["spec"] = map[string]interface{}{"sources": c.sources}
		u.Object["status"] = map[string]interface{}{
			"sync":           map[string]interface{}{"status": "Synced", "revisions": c.revs},
			"operationState": map[string]interface{}{"phase": "Succeeded", "syncResult": map[string]interface{}{"revisions": c.revs}},
			"history":        []interface{}{map[string]interface{}{"revisions": c.revs, "deployedAt": "2026-11-30T10:00:00Z"}},
		}
		got := extractApplication(u)
		spec, _ := got["spec"].(map[string]interface{})
		src, _ := spec["source"].(map[string]interface{})
		status, _ := got["status"].(map[string]interface{})
		hist, _ := status["history"].([]interface{})
		op, _ := status["operation"].(map[string]interface{})
		if src["repoURL"] != c.repo || status["revision"] != c.rev || op["revision"] != c.rev || len(hist) != 1 || hist[0].(map[string]interface{})["revision"] != c.rev {
			t.Errorf("%s: source=%v status=%v", name, src, status)
		}
	}
}

func TestApplicationExtractAndStatus(t *testing.T) {
	u := makeObj("argoproj.io/v1alpha1", "Application", "cicd", "shop")
	u.Object["spec"] = map[string]interface{}{
		"project": "tenant", "destination": map[string]interface{}{"namespace": "shop"},
		"source": map[string]interface{}{"repoURL": "https://git/x.git", "path": "deploy", "targetRevision": "main",
			"helm": map[string]interface{}{"values": "password: hunter2"}},
	}
	u.Object["status"] = map[string]interface{}{
		"sync": map[string]interface{}{"status": "OutOfSync", "revision": "abc"}, "health": map[string]interface{}{"status": "Healthy"},
		"operationState": map[string]interface{}{"phase": "Succeeded", "finishedAt": "2026-11-30T10:00:00Z",
			"syncResult": map[string]interface{}{"revision": "abc"},
			"operation":  map[string]interface{}{"initiatedBy": map[string]interface{}{"automated": true}}},
		"history":   []interface{}{map[string]interface{}{"revision": "abc", "deployedAt": "2026-11-30T10:00:00Z", "id": int64(3)}},
		"resources": []interface{}{map[string]interface{}{"kind": "Deployment", "namespace": "shop", "name": "web", "status": "Synced"}},
	}
	b, _ := json.Marshal(extractApplication(u))
	got := string(b)
	for _, want := range []string{`"repoURL":"https://git/x.git"`, `"automated":true`, `"deployedAt":"2026-11-30T10:00:00Z"`,
		`{"kind":"Deployment","name":"web","namespace":"shop"}`, `"destinationNamespace":"shop"`} {
		if !strings.Contains(got, want) {
			t.Errorf("%s 가 없다: %s", want, got)
		}
	}
	if strings.Contains(got, "hunter2") {
		t.Fatalf("Helm 값이 들어갔다: %s", got)
	}
	if s, r := computeDerivedStatus(applicationGVR, u); s != DerivedStatusDegraded || r != "OutOfSync" {
		t.Fatalf("%s/%s", s, r)
	}
}

// 내용을 바꾼 도구만 최근 순으로 싣는다 (status 같은 하위 리소스 갱신은 뺀다). 큰 상태는 깨진 JSON 이 아니라 표시만 남긴다.
func TestManagersAndTruncation(t *testing.T) {
	u := makeObj("v1", "ConfigMap", "default", "big")
	at := func(m int) *metav1.Time {
		x := metav1.NewTime(time.Date(2026, 11, 30, 10, m, 0, 0, time.UTC))
		return &x
	}
	u.SetManagedFields([]metav1.ManagedFieldsEntry{
		{Manager: "argocd-controller", Operation: "Apply", Time: at(1)},
		{Manager: "kube-controller-manager", Operation: "Update", Time: at(9), Subresource: "status"},
		{Manager: "kubectl-rollout", Operation: "Update", Time: at(5)},
	})
	n, sink := newNorm()
	n.OnAdd(schema.GroupVersionResource{Version: "v1", Resource: "configmaps"}, u, false)
	got := string(sink.drain()[0].StatusJSON)
	if i, j := strings.Index(got, "kubectl-rollout"), strings.Index(got, "argocd-controller"); i < 0 || j < 0 || i > j || strings.Contains(got, "kube-controller-manager") {
		t.Fatalf("managers: %s", got)
	}

	keys := map[string]interface{}{}
	for i := 0; i < 2000; i++ {
		keys[fmt.Sprintf("a-rather-long-configuration-key-number-%04d", i)] = "v"
	}
	u.Object["data"] = keys
	u.SetCreationTimestamp(metav1.NewTime(time.Date(2026, 11, 30, 1, 0, 0, 0, time.UTC)))
	n.OnAdd(schema.GroupVersionResource{Version: "v1", Resource: "configmaps"}, u, false)
	o := sink.drain()[0]
	if !o.Truncated || !json.Valid(o.StatusJSON) || !strings.Contains(string(o.StatusJSON), "createdAt") || len(o.StatusJSON) > 200 {
		t.Fatalf("잘린 상태: truncated=%v %d바이트", o.Truncated, len(o.StatusJSON))
	}
}

// 복제본 1개짜리 배포: 새 Pod 가 떴지만 아직 준비 전인 순간은 오류가 아니라 진행 중이다. 배포가 끝난 뒤의 0 은 오류다.
func TestDeploymentSingleReplicaRolloutIsNotError(t *testing.T) {
	mk := func(progressReason string) *unstructured.Unstructured {
		u := makeObj("apps/v1", "Deployment", "default", "one")
		u.SetGeneration(2)
		u.Object["spec"] = map[string]interface{}{"replicas": int64(1)}
		u.Object["status"] = map[string]interface{}{"observedGeneration": int64(2), "replicas": int64(1), "updatedReplicas": int64(1),
			"conditions": []interface{}{map[string]interface{}{"type": "Progressing", "status": "True", "reason": progressReason}}}
		return u
	}
	gvr := schema.GroupVersionResource{Group: "apps", Version: "v1", Resource: "deployments"}
	if s, r := computeDerivedStatus(gvr, mk("ReplicaSetUpdated")); s != DerivedStatusPending || r != "Progressing" {
		t.Fatalf("진행 중: %s/%s", s, r)
	}
	if s, r := computeDerivedStatus(gvr, mk("NewReplicaSetAvailable")); s != DerivedStatusError || r != "NoAvailableReplicas" {
		t.Fatalf("끝난 뒤: %s/%s", s, r)
	}
}

// 라벨·어노테이션·스케줄링 조건을 싣는다. 객체 사본 어노테이션은 빼고, 긴 값은 자른다. 라벨이 바뀌면 관측을 내보낸다.
func TestMetaAndSchedulingFields(t *testing.T) {
	u := makeObj("v1", "Pod", "default", "p")
	u.SetLabels(map[string]string{"app": "web"})
	u.SetAnnotations(map[string]string{"kubectl.kubernetes.io/last-applied-configuration": `{"data":{"password":"hunter2"}}`,
		"note": strings.Repeat("가", 400), "prometheus.io/scrape": "true"})
	u.Object["spec"] = map[string]interface{}{
		"nodeName": "w1", "serviceAccountName": "sa", "nodeSelector": map[string]interface{}{"disk": "ssd"},
		"tolerations": []interface{}{map[string]interface{}{"key": "gpu", "operator": "Exists", "effect": "NoSchedule"}},
		"affinity":    map[string]interface{}{"podAntiAffinity": map[string]interface{}{"x": "y"}},
		"containers": []interface{}{map[string]interface{}{"name": "c", "image": "i", "env": []interface{}{map[string]interface{}{"name": "K", "value": "secret-env"}},
			"resources": map[string]interface{}{"requests": map[string]interface{}{"cpu": "100m"}, "limits": map[string]interface{}{"memory": "1Gi"}}}},
	}
	u.Object["status"] = map[string]interface{}{"phase": "Running", "qosClass": "Burstable"}
	n, sink := newNorm()
	gvr := schema.GroupVersionResource{Version: "v1", Resource: "pods"}
	n.OnAdd(gvr, u, false)
	got := string(sink.drain()[0].StatusJSON)
	for _, want := range []string{`"labels":{"app":"web"}`, `"prometheus.io/scrape":"true"`, `"nodeSelector":{"disk":"ssd"}`, `"effect":"NoSchedule"`,
		`"podAntiAffinity"`, `"requests":{"cpu":"100m"}`, `"qosClass":"Burstable"`, `"serviceAccountName":"sa"`} {
		if !strings.Contains(got, want) {
			t.Errorf("%s 가 없다", want)
		}
	}
	if strings.Contains(got, "hunter2") || strings.Contains(got, "secret-env") || strings.Count(got, "가") != 300 {
		t.Fatalf("실으면 안 되는 값이 있거나 긴 값이 잘리지 않았다: %d", strings.Count(got, "가"))
	}

	relabeled := u.DeepCopy()
	relabeled.SetResourceVersion("2")
	relabeled.SetLabels(map[string]string{"app": "web", "tier": "front"})
	n.OnUpdate(gvr, u, relabeled)
	if len(sink.drain()) != 1 {
		t.Fatal("라벨이 바뀌면 관측을 내보내야 한다")
	}
	annotated := relabeled.DeepCopy()
	annotated.SetResourceVersion("3")
	annotated.SetAnnotations(map[string]string{"x": "y"})
	n.OnUpdate(gvr, relabeled, annotated)
	if len(sink.drain()) != 0 {
		t.Fatal("어노테이션만 바뀐 것은 내보내지 않는다")
	}
}

func TestNodeTaintsAndInfo(t *testing.T) {
	u := makeObj("v1", "Node", "", "w1")
	u.Object["spec"] = map[string]interface{}{"taints": []interface{}{map[string]interface{}{"key": "node-role.kubernetes.io/control-plane", "effect": "NoSchedule"}}}
	u.Object["status"] = map[string]interface{}{"nodeInfo": map[string]interface{}{"kubeletVersion": "v1.33.1", "machineID": "abc"},
		"addresses": []interface{}{map[string]interface{}{"type": "InternalIP", "address": "10.0.0.1"}}}
	b, _ := json.Marshal(extractNode(u))
	got := string(b)
	for _, want := range []string{`"effect":"NoSchedule"`, `"kubeletVersion":"v1.33.1"`, `"address":"10.0.0.1"`} {
		if !strings.Contains(got, want) {
			t.Errorf("%s 가 없다: %s", want, got)
		}
	}
	if strings.Contains(got, "machineID") {
		t.Fatal("machineID 는 싣지 않는다")
	}
}

// Pod 가 쓰는 PVC·ConfigMap 은 이름만 싣는다. Secret 이름, env 값, 마운트 경로는 싣지 않는다.
func TestExtractPodUses(t *testing.T) {
	type m = map[string]interface{}
	type l = []interface{}
	u := makeObj("v1", "Pod", "default", "web-0")
	u.Object["spec"] = m{
		"volumes": l{
			m{"name": "data", "persistentVolumeClaim": m{"claimName": "data-web-0"}},
			m{"name": "scratch", "ephemeral": m{"volumeClaimTemplate": m{}}},
			m{"name": "conf", "configMap": m{"name": "conf"}},
			m{"name": "token", "projected": m{"sources": l{m{"configMap": m{"name": "kube-root-ca.crt"}}, m{"configMap": m{"name": "extra"}}, m{"secret": m{"name": "hidden-a"}}}}},
			m{"name": "s", "secret": m{"secretName": "hidden-b"}},
			"잘못된 값",
		},
		"containers": l{m{"name": "c", "image": "i",
			"envFrom":      l{m{"configMapRef": m{"name": "env"}}, m{"secretRef": m{"name": "hidden-c"}}},
			"env":          l{m{"name": "A", "value": "hidden-d"}, m{"name": "B", "valueFrom": m{"configMapKeyRef": m{"name": "conf", "key": "hidden-e"}}}},
			"volumeMounts": l{m{"name": "data", "mountPath": "/hidden-f"}}}},
		"initContainers": l{m{"name": "i", "envFrom": l{m{"configMapRef": m{"name": "init"}}}}},
	}
	b, err := json.Marshal(extractPod(u))
	if err != nil {
		t.Fatal(err)
	}
	want := `"uses":{"configMaps":["conf","env","extra","init"],"persistentVolumeClaims":["data-web-0","web-0-scratch"]}`
	if !strings.Contains(string(b), want) {
		t.Errorf("%s 가 없다: %s", want, b)
	}
	if strings.Contains(string(b), "hidden") || strings.Contains(string(b), rootCAConfigMap) {
		t.Errorf("싣지 말아야 할 것이 있다: %s", b)
	}
}

// LimitRanger 가 채운 칸은 어노테이션 하나만 싣는다. 다른 어노테이션은 싣지 않는다.
func TestExtractPodLimitRanger(t *testing.T) {
	u := makeObj("v1", "Pod", "default", "web-0")
	u.SetAnnotations(map[string]string{limitRangerAnnotation: "LimitRanger plugin set: cpu, memory request for container app", "secret-note": "hidden"})
	b, err := json.Marshal(extractPod(u))
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(b), `"limitRanger":"LimitRanger plugin set: cpu, memory request for container app"`) || strings.Contains(string(b), "hidden") {
		t.Errorf("%s", b)
	}
	u.SetAnnotations(map[string]string{limitRangerAnnotation: strings.Repeat("x", 2000)})
	spec := extractPod(u)["spec"].(map[string]interface{})
	if got := len(spec["limitRanger"].(string)); got != maxLimitRanger {
		t.Errorf("길이 %d", got)
	}
}

// 비용 화면이 쓰는 저장소 크기: PVC 는 요청 크기와 실제 크기, PV 는 크기만 싣는다.
func TestExtractStorageSize(t *testing.T) {
	type m = map[string]interface{}
	pvc := makeObj("v1", "PersistentVolumeClaim", "shop", "data")
	pvc.Object["spec"] = m{"volumeName": "pv-1", "resources": m{"requests": m{"storage": "10Gi"}, "limits": m{"storage": "20Gi"}}}
	pvc.Object["status"] = m{"phase": "Bound", "capacity": m{"storage": "16Gi"}, "accessModes": []interface{}{"ReadWriteOnce"}}
	b, _ := json.Marshal(extractPVC(pvc))
	if want := `{"spec":{"request":"10Gi","volumeName":"pv-1"},"status":{"capacity":"16Gi","phase":"Bound"}}`; string(b) != want {
		t.Errorf("PVC: %s", b)
	}
	pv := makeObj("v1", "PersistentVolume", "", "pv-1")
	pv.Object["spec"] = m{"capacity": m{"storage": "16Gi"}, "hostPath": m{"path": "/hidden"}}
	pv.Object["status"] = m{"phase": "Released"}
	b, _ = json.Marshal(extractPV(pv))
	if want := `{"spec":{"capacity":"16Gi"},"status":{"phase":"Released"}}`; string(b) != want {
		t.Errorf("PV: %s", b)
	}
}
