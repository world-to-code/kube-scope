package live

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"maps"
	"net/http"
	"reflect"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"

	apierrors "k8s.io/apimachinery/pkg/api/errors"
	"k8s.io/apimachinery/pkg/runtime"
	kjson "k8s.io/apimachinery/pkg/util/json"
	"k8s.io/apimachinery/pkg/util/validation"

	"github.com/world-to-code/kube-scope/internal/backend/access"
	"github.com/world-to-code/kube-scope/internal/backend/auth"
	"github.com/world-to-code/kube-scope/internal/backend/kubeid"
	"github.com/world-to-code/kube-scope/internal/backend/store"
)

// editable 은 YAML 로 고칠 수 있는 종류다. Pod, ReplicaSet, Job 은 만든 뒤에 거의 바꿀 수 없고, PVC 는 데이터라서 뺐다.
// 정책(changes-policy.yaml)과 화면(web/src/lib/changeKinds.ts)의 목록과 같다.
var editable = map[string]bool{
	"Deployment": true, "StatefulSet": true, "DaemonSet": true, "CronJob": true,
	"Service": true, "NetworkPolicy": true, "PodDisruptionBudget": true,
}

const (
	maxEdit        = 1 << 20
	maxEditChanges = 200
)

type editInput struct {
	Kind      string         `json:"kind"`
	Namespace string         `json:"namespace"`
	Name      string         `json:"name"`
	UID       string         `json:"uid"`
	Base      map[string]any `json:"base"`   // 화면이 받은, 가린 객체
	Object    map[string]any `json:"object"` // 고친 것
	Preview   bool           `json:"preview"`
}

// fieldChange 는 화면이 보낸 것끼리 비교한 것이다. 가린 값의 원래 값은 들어가지 않는다.
type fieldChange struct {
	Path   string `json:"path"`
	Before any    `json:"before,omitempty"`
	After  any    `json:"after,omitempty"`
}

type editOutput struct {
	Changes []fieldChange `json:"changes"`
	More    int           `json:"more"`  // 너무 많아서 싣지 않은 변경
	Rolls   bool          `json:"rolls"` // Pod 템플릿이 바뀐다
	ArgoCD  bool          `json:"argocd"`
	Impact  *Impact       `json:"impact,omitempty"` // 미리보기에서만
	Applied bool          `json:"applied"`
	At      time.Time     `json:"at"`
}

var (
	errMasked = errors.New("가린 값을 되돌릴 수 없다")
	errHidden = errors.New("숨긴 값을 덮어쓴다")
)

func (s *Server) editResource(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	ctx, cancel := context.WithTimeout(r.Context(), requestTimeout)
	defer cancel()

	session, ok := auth.UserFrom(ctx)
	if !ok {
		fail(w, http.StatusUnauthorized, "unauthenticated", "로그인이 필요합니다")
		return
	}
	who, err := s.store.ActorFor(ctx, session.Issuer, session.Subject)
	if errors.Is(err, store.ErrNotFound) {
		fail(w, http.StatusForbidden, "not_registered", "KubeScope 사용자로 등록되지 않은 계정입니다")
		return
	}
	if err != nil {
		s.internal(w, "사용자 확인", err)
		return
	}
	in, err := decodeEdit(http.MaxBytesReader(w, r.Body, maxEdit))
	if err != nil {
		fail(w, http.StatusBadRequest, "bad_request", "입력값이 올바르지 않거나 고칠 수 없는 종류입니다")
		return
	}
	gvr := readable[in.Kind]
	entry := store.WorkloadChange{Action: "edit", Kind: in.Kind, Namespace: in.Namespace, Name: in.Name, UID: in.UID, Preview: in.Preview}
	record := func(ctx context.Context, phase, reason string) error {
		e := entry
		e.Phase, e.Reason = phase, reason
		return s.store.AuditChange(ctx, who, e)
	}
	deny := func(reason string, status int, code, msg string) {
		if err := record(ctx, store.ChangeDenied, reason); err != nil {
			s.internal(w, "감사 기록", err)
			return
		}
		fail(w, status, code, msg)
	}

	// 1. KubeScope 권한
	can, err := s.checker(ctx, who.ID, access.Scope{Namespace: in.Namespace, Group: gvr.Group, Resource: gvr.Resource, Name: in.Name}, in.UID)
	if err != nil {
		s.internal(w, "권한 조회", err)
		return
	}
	if !can(access.ResourcePatch) {
		if can(access.ResourceView) {
			deny("forbidden", http.StatusForbidden, "forbidden", "이 리소스를 고칠 KubeScope 권한이 없습니다")
		} else {
			deny("not_found", http.StatusNotFound, "not_found", "대상을 찾을 수 없습니다")
		}
		return
	}

	// 2. 쿠버네티스 RBAC 과 정책
	username, err := kubeid.Username(s.identities, who.ID)
	if err != nil {
		s.internal(w, "신원", err)
		return
	}
	answer := func(err error) {
		status, code, msg := editError(err)
		switch code {
		case "kubernetes_forbidden", "policy_denied":
			deny(code, status, code, msg)
			return
		case "kubernetes_unavailable":
			s.log.Error("YAML 수정 준비 실패", "reason", string(apierrors.ReasonForError(err)), "type", fmt.Sprintf("%T", err))
		}
		fail(w, status, code, msg)
	}
	obj, err := s.object(ctx, username, gvr, in.Namespace, in.Name)
	if err == nil && string(obj.GetUID()) != in.UID {
		err = apierrors.NewNotFound(gvr.GroupResource(), in.Name)
	}
	if err != nil {
		answer(err)
		return
	}
	if !same(frozen(in.Base), frozen(in.Object)) {
		fail(w, http.StatusUnprocessableEntity, "not_editable", "spec, 라벨, 어노테이션만 고칠 수 있습니다")
		return
	}
	raw := part(obj.Object)
	shown := runtime.DeepCopyJSON(obj.Object)
	redact(shown)
	base, edited := part(in.Base), part(in.Object)
	// 상태만 바뀐 것은 괜찮다. 고칠 수 있는 곳이 화면이 받은 것과 다르면 다시 읽어야 한다.
	if !same(part(shown), base) {
		answer(errStale)
		return
	}
	if same(base, edited) {
		fail(w, http.StatusConflict, "unchanged", "바뀐 내용이 없습니다")
		return
	}
	next, err := restore(base, edited, raw)
	if err != nil {
		answer(err)
		return
	}
	patch, _ := mergeDiff(raw, next).(map[string]any)
	if len(patch) == 0 {
		fail(w, http.StatusConflict, "unchanged", "바뀐 내용이 없습니다")
		return
	}
	// 확인한 바로 그 객체가 아니면 API 서버가 거부한다.
	meta, _ := patch["metadata"].(map[string]any)
	if meta == nil {
		meta = map[string]any{}
		patch["metadata"] = meta
	}
	meta["uid"], meta["resourceVersion"] = in.UID, obj.GetResourceVersion()
	body, err := json.Marshal(patch)
	if err != nil {
		s.internal(w, "변경 만들기", err)
		return
	}
	apply := func(ctx context.Context, dryRun bool) error {
		return s.patch(ctx, username, gvr, in.Namespace, in.Name, "", body, dryRun)
	}
	if err := apply(ctx, true); err != nil {
		answer(err)
		return
	}
	out := editOutput{Changes: []fieldChange{}, At: s.now().UTC(), ArgoCD: describeChange(obj, in.Kind).ArgoCD}
	out.Rolls = gvr.Group == "apps" && !same(child(raw, "spec")["template"], child(next, "spec")["template"])
	compare("", base, edited, func(c fieldChange) {
		if len(out.Changes) == maxEditChanges {
			out.More++
			return
		}
		out.Changes = append(out.Changes, c)
	})
	if in.Preview {
		out.Impact = s.impact(ctx, username, in.Kind, in.Namespace, raw, next, obj.Object, out.Rolls, s.seer(ctx, who.ID, in.Namespace))
		reply(w, http.StatusOK, out)
		return
	}
	if s.execute(ctx, w, "edit", func(ctx context.Context) error { return apply(ctx, false) }, record) {
		out.Applied = true
		reply(w, http.StatusOK, out)
	}
}

// decodeEdit 은 숫자를 쿠버네티스와 같은 형으로 읽는다. 형이 다르면 같은 숫자도 바뀐 것으로 보인다.
func decodeEdit(r io.Reader) (editInput, error) {
	var in editInput
	raw, err := io.ReadAll(r)
	if err != nil {
		return in, err
	}
	var fields map[string]json.RawMessage
	if err := json.Unmarshal(raw, &fields); err != nil {
		return in, err
	}
	for k, to := range map[string]*map[string]any{"base": &in.Base, "object": &in.Object} {
		if err := kjson.Unmarshal(fields[k], to); err != nil {
			return in, err
		}
		delete(fields, k)
		if *to == nil {
			return in, errors.New("객체가 없다")
		}
		prune(*to)
	}
	if raw, err = json.Marshal(fields); err != nil {
		return in, err
	}
	dec := json.NewDecoder(strings.NewReader(string(raw)))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&in); err != nil {
		return in, err
	}
	if !editable[in.Kind] || len(validation.IsDNS1123Label(in.Namespace)) > 0 || len(validation.IsDNS1123Subdomain(in.Name)) > 0 ||
		len(validation.IsDNS1123Label(strings.ToLower(in.UID))) > 0 {
		return in, errors.New("대상이 올바르지 않다")
	}
	return in, nil
}

// prune 은 null 을 없앤다. 쿠버네티스에서 null 은 없는 것과 같고, merge patch 에서는 지우라는 뜻이다.
func prune(v any) {
	switch v := v.(type) {
	case map[string]any:
		for k, x := range v {
			if x == nil {
				delete(v, k)
				continue
			}
			prune(x)
		}
	case []any:
		for _, x := range v {
			prune(x)
		}
	}
}

// part 는 고칠 수 있는 부분의 사본이다.
func part(obj map[string]any) map[string]any {
	meta := map[string]any{}
	for _, k := range []string{"labels", "annotations"} {
		// 없는 것과 빈 것을 같게 본다.
		if m, isMap := child(obj, "metadata")[k].(map[string]any); !isMap || len(m) > 0 {
			if v := child(obj, "metadata")[k]; v != nil {
				meta[k] = v
			}
		}
	}
	out := map[string]any{"metadata": meta}
	if v := obj["spec"]; v != nil {
		out["spec"] = v
	}
	out = runtime.DeepCopyJSON(out)
	prune(out)
	return out
}

// frozen 은 고칠 수 없는 부분의 사본이다.
func frozen(obj map[string]any) map[string]any {
	out := maps.Clone(obj)
	delete(out, "spec")
	if m, ok := out["metadata"].(map[string]any); ok {
		meta := maps.Clone(m)
		delete(meta, "labels")
		delete(meta, "annotations")
		out["metadata"] = meta
	}
	return out
}

func same(a, b any) bool { return reflect.DeepEqual(a, b) }

func hasMask(v any) bool {
	switch v := v.(type) {
	case string:
		return strings.Contains(v, Masked)
	case []any:
		return slices.ContainsFunc(v, hasMask)
	case map[string]any:
		for k, x := range v {
			if strings.Contains(k, Masked) || hasMask(x) {
				return true
			}
		}
	}
	return false
}

// restore 는 base 에서 edited 로 바꾼 것을 가리기 전의 raw 에 적용한다. raw 에만 있는 것은 그대로 둔다.
// 가린 값은 바꾸지 않은 자리에서만 되돌린다: 다른 자리로 옮기면 값을 볼 수 있게 될 수 있다.
func restore(base, edited, raw any) (map[string]any, error) {
	v, err := restoreValue(base, edited, raw)
	if err != nil {
		return nil, err
	}
	out, ok := v.(map[string]any)
	if !ok {
		return nil, errMasked
	}
	return out, nil
}

func restoreValue(base, edited, raw any) (any, error) {
	if same(base, edited) {
		return raw, nil
	}
	switch e := edited.(type) {
	case map[string]any:
		b, ok1 := base.(map[string]any)
		r, ok2 := raw.(map[string]any)
		if ok1 && ok2 {
			return restoreMap(b, e, r)
		}
	case []any:
		b, ok1 := base.([]any)
		r, ok2 := raw.([]any)
		// 가린 목록(명령)은 개수도 숨기므로 전체를 새로 적어야 한다.
		if ok1 && ok2 && len(b) == len(r) && !same(b, []any{Masked}) {
			return restoreList(b, e, r)
		}
	}
	if hasMask(edited) {
		return nil, errMasked
	}
	return edited, nil
}

func restoreMap(base, edited, raw map[string]any) (any, error) {
	out := maps.Clone(raw)
	for k := range base {
		if _, ok := edited[k]; !ok {
			delete(out, k)
		}
	}
	for k, e := range edited {
		b, shown := base[k]
		if _, hidden := raw[k]; !shown && hidden {
			return nil, errHidden
		}
		if !shown && strings.Contains(k, Masked) {
			return nil, errMasked
		}
		v, err := restoreValue(b, e, raw[k])
		if err != nil {
			return nil, err
		}
		out[k] = v
	}
	return out, nil
}

// restoreList 는 그대로인 항목과 이름이 같은 항목을 짝짓는다. base 와 raw 는 순서가 같다.
func restoreList(base, edited, raw []any) (any, error) {
	used := make([]bool, len(base))
	out := make([]any, len(edited))
	done := make([]bool, len(edited))
	for i, e := range edited {
		for j, b := range base {
			if !used[j] && same(b, e) {
				used[j], done[i], out[i] = true, true, raw[j]
				break
			}
		}
	}
	names, named := index(base)
	_, unique := index(edited)
	for i, e := range edited {
		if done[i] {
			continue
		}
		var b, r any
		if named && unique {
			if j, ok := names[nameOf(e)]; ok && !used[j] {
				used[j], b, r = true, base[j], raw[j]
			}
		}
		v, err := restoreValue(b, e, r)
		if err != nil {
			return nil, err
		}
		out[i] = v
	}
	return out, nil
}

func nameOf(v any) string {
	m, _ := v.(map[string]any)
	name, _ := m["name"].(string)
	return name
}

// index 는 모든 항목에 서로 다른 이름이 있을 때만 이름으로 찾는 표를 준다.
func index(list []any) (map[string]int, bool) {
	out := map[string]int{}
	for i, v := range list {
		name := nameOf(v)
		if _, dup := out[name]; dup || name == "" {
			return nil, false
		}
		out[name] = i
	}
	return out, true
}

// mergeDiff 는 from 을 to 로 바꾸는 merge patch 다. 목록은 통째로 바꾼다.
func mergeDiff(from, to any) any {
	a, ok1 := from.(map[string]any)
	b, ok2 := to.(map[string]any)
	if !ok1 || !ok2 {
		return to
	}
	out := map[string]any{}
	for k := range a {
		if _, ok := b[k]; !ok {
			out[k] = nil
		}
	}
	for k, v := range b {
		old, ok := a[k]
		if !ok {
			out[k] = v
		} else if !same(old, v) {
			out[k] = mergeDiff(old, v)
		}
	}
	return out
}

// compare 는 바뀐 곳을 경로 순서로 알린다.
func compare(path string, before, after any, found func(fieldChange)) {
	if same(before, after) {
		return
	}
	a, ok1 := before.(map[string]any)
	b, ok2 := after.(map[string]any)
	if ok1 && ok2 {
		keys := maps.Clone(a)
		maps.Copy(keys, b)
		for _, k := range slices.Sorted(maps.Keys(keys)) {
			at := k
			if strings.ContainsAny(k, "./[") {
				at = "[" + strconv.Quote(k) + "]"
			} else if path != "" {
				at = "." + k
			}
			compare(path+at, a[k], b[k], found)
		}
		return
	}
	x, ok1 := before.([]any)
	y, ok2 := after.([]any)
	if ok1 && ok2 && len(x) > 0 && len(y) > 0 {
		old, named := index(x)
		now, unique := index(y)
		if named && unique && sameOrder(x, y, old, now) {
			for _, v := range x {
				if n := nameOf(v); n != "" {
					if j, ok := now[n]; ok {
						compare(path+"["+n+"]", v, y[j], found)
					} else {
						compare(path+"["+n+"]", v, nil, found)
					}
				}
			}
			for _, v := range y {
				if _, ok := old[nameOf(v)]; !ok {
					compare(path+"["+nameOf(v)+"]", nil, v, found)
				}
			}
			return
		}
	}
	found(fieldChange{Path: path, Before: before, After: after})
}

// sameOrder 는 양쪽에 다 있는 항목의 순서가 같은지다. 순서가 바뀌면 동작도 달라질 수 있어 목록을 통째로 보여 준다.
func sameOrder(x, y []any, old, now map[string]int) bool {
	common := func(list []any, other map[string]int) (out []string) {
		for _, v := range list {
			if _, ok := other[nameOf(v)]; ok {
				out = append(out, nameOf(v))
			}
		}
		return out
	}
	// 가운데에 넣은 것도 순서의 변경이다 (initContainers).
	inserted := false
	for i, v := range y {
		if _, ok := old[nameOf(v)]; !ok && i < len(y)-1 {
			if _, ok := old[nameOf(y[i+1])]; ok {
				inserted = true
			}
		}
	}
	return !inserted && slices.Equal(common(x, now), common(y, old))
}

func editError(err error) (status int, code, msg string) {
	switch {
	case errors.Is(err, errMasked):
		return http.StatusUnprocessableEntity, "masked", Masked + "은 원래 자리에 그대로 두거나 새 값으로 모두 바꿔야 합니다. 이름을 바꾼 항목과 일부만 고친 명령에도 쓸 수 없습니다"
	case errors.Is(err, errHidden):
		return http.StatusUnprocessableEntity, "hidden", "YAML에 보이지 않게 숨긴 어노테이션은 고칠 수 없습니다"
	}
	status, code, msg = changeError(err)
	switch code {
	case "changed":
		msg = "읽은 뒤에 대상이 바뀌었습니다. YAML을 새로 읽고 다시 고치세요"
	case "policy_denied":
		msg = "클러스터의 정책이 막았습니다. 호스트 권한 추가, ServiceAccount 변경, PVC가 지워질 수 있는 변경 등은 할 수 없습니다"
	case "rejected":
		// 오류 문장에는 값이 들어갈 수 있어서 어느 필드인지만 알린다.
		if fields := badFields(err); len(fields) > 0 {
			msg = "API 서버가 받지 않았습니다. 확인할 곳: " + strings.Join(fields, ", ")
		} else {
			msg = "API 서버가 받지 않았습니다. 모르는 필드가 있거나 값의 형식이 맞지 않습니다"
		}
	}
	return status, code, msg
}

// strictError 뒤에만 API 서버가 적은 필드 이름이 있다. 그 앞에는 객체 전체(가린 값까지)가 들어 있다.
const strictError = "strict decoding error: "

var unknownField = regexp.MustCompile(`(?:unknown|duplicate) field "([A-Za-z0-9_.\[\]-]{1,200})"`)

func badFields(err error) []string {
	if i := strings.LastIndex(err.Error(), strictError); i >= 0 {
		var out []string
		for _, m := range unknownField.FindAllStringSubmatch(err.Error()[i:], 5) {
			out = append(out, m[1])
		}
		return out
	}
	var status apierrors.APIStatus
	if !errors.As(err, &status) || status.Status().Details == nil {
		return nil
	}
	var out []string
	for _, c := range status.Status().Details.Causes {
		if c.Field != "" && c.Field != "patch" && len(c.Field) <= 200 && !slices.Contains(out, c.Field) && len(out) < 5 {
			out = append(out, c.Field)
		}
	}
	return out
}
