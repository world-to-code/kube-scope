// Package kubeid 는 KubeScope 사용자의 쿠버네티스 신원을 정한다. 기록의 범위를 묻는 쪽(authz)과 지금 값을 읽는 쪽(live)이
// 같은 신원을 써야, 바인딩 하나가 두 곳에 똑같이 적용된다.
package kubeid

import (
	"errors"
	"fmt"
	"regexp"
	"strings"

	"k8s.io/apimachinery/pkg/util/validation"
)

// Env 는 사용자의 신원을 두는 네임스페이스를 정하는 환경 변수다.
const Env = "KUBE_IDENTITY_NAMESPACE"

var userID = regexp.MustCompile(`^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$`)

// Namespace 는 신원 네임스페이스의 이름을 확인한다.
// 기본값을 두지 않는다. 다른 ServiceAccount 가 있는 네임스페이스를 잘못 쓰면 그 권한을 빌리게 된다.
func Namespace(v string) (string, error) {
	if errs := validation.IsDNS1123Label(v); len(errs) > 0 {
		return "", fmt.Errorf("%s 가 올바르지 않다: %s", Env, strings.Join(errs, ", "))
	}
	return v, nil
}

// Username 은 사용자의 이름이다. ServiceAccount 객체와 토큰은 만들지 않는다.
// id 는 바뀌지 않는 사용자 ID 다. 로그인 ID 는 다른 사람이 다시 쓸 수 있어 쓰지 않는다.
func Username(namespace, id string) (string, error) {
	if _, err := Namespace(namespace); err != nil {
		return "", err
	}
	if !userID.MatchString(id) {
		return "", errors.New("쿠버네티스 신원을 만들 수 없는 ID 다")
	}
	return "system:serviceaccount:" + namespace + ":u-" + id, nil
}

// Groups 는 API 서버가 이 신원을 대신하는 요청에 스스로 붙이는 그룹이다.
// 권한만 묻는 요청(SubjectAccessReview)에는 붙지 않으므로 같은 것을 넣어야 답이 같다. IdP 의 그룹은 넣지 않는다.
func Groups(namespace string) []string {
	return []string{"system:serviceaccounts", "system:serviceaccounts:" + namespace, "system:authenticated"}
}
