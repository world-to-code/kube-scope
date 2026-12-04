package manage

import (
	"strings"
	"testing"
)

func TestRolesAPI(t *testing.T) {
	c := setup(t)
	top := c.want(200, "root", "GET", "/directory", "")["units"].([]any)[0].(map[string]any)["id"].(string)
	dev := c.want(200, "root", "POST", "/users", `{"unit":"`+top+`","name":"김개발"}`)["id"].(string)

	role := `{"unit":"` + top + `","name":"개발자","description":"파드 보기와 로그","statements":[{"actions":["resource.view","pod.logs"],"resources":[{"namespace":"{namespace}","resource":"pods","name":"*"}],"delegable":false}]}`
	items := c.want(200, "root", "POST", "/roles/check", role)["items"].([]any)
	if len(items) != 2 || items[0].(map[string]any)["result"] != "ok" {
		t.Fatalf("역할 확인: %v", items)
	}
	id := c.want(200, "root", "POST", "/roles", role)["id"].(string)
	c.want(400, "root", "POST", "/roles", strings.Replace(role, `"pod.logs"`, `"pod.logs","no.such"`, 1))

	assign := func(dry bool, namespaces string) string {
		return `{"role":"` + id + `","user":"` + dev + `","namespaces":` + namespaces + `,"dryRun":` + map[bool]string{true: "true", false: "false"}[dry] + `}`
	}
	if items := c.want(200, "root", "POST", "/assignments", assign(true, `["demo","shop"]`))["items"].([]any); len(items) != 4 {
		t.Fatalf("할당 미리 확인: %v", items)
	}
	c.want(400, "root", "POST", "/assignments", assign(false, `[]`)) // 자리가 있는 역할에는 네임스페이스가 있어야 한다
	a := c.want(200, "root", "POST", "/assignments", assign(false, `["demo"]`))["id"].(string)

	d := c.want(200, "root", "GET", "/directory", "")
	roles, assignments := d["roles"].([]any), d["assignments"].([]any)
	if len(roles) != 1 || roles[0].(map[string]any)["assigned"] != 1.0 || roles[0].(map[string]any)["placeholder"] != true {
		t.Errorf("역할 목록: %v", roles)
	}
	if len(assignments) != 1 || assignments[0].(map[string]any)["id"] != a || assignments[0].(map[string]any)["user"] != dev {
		t.Errorf("할당 목록: %v", assignments)
	}
	n := 0
	for _, g := range d["grants"].([]any) {
		if g.(map[string]any)["assignment"] == a {
			n++
			c.want(400, "root", "DELETE", "/grants/"+g.(map[string]any)["id"].(string), "")
		}
	}
	if n != 2 {
		t.Errorf("할당으로 생긴 권한 %d", n)
	}

	// 고치면 미리 확인에서 받은 사람에게 생길 변화를 알려 준다
	edited := strings.Replace(role, `"resource.view","pod.logs"`, `"resource.view"`, 1)
	check := c.want(200, "root", "POST", "/roles/check", strings.Replace(edited, `{"unit"`, `{"id":"`+id+`","unit"`, 1))
	if sync := check["sync"].(map[string]any); sync["remove"] != 1.0 || sync["add"] != 0.0 {
		t.Errorf("고칠 때 바뀌는 것: %v", sync)
	}
	c.want(204, "root", "PUT", "/roles/"+id, edited)
	c.want(403, "root", "DELETE", "/roles/"+id, "")
	c.want(204, "root", "DELETE", "/assignments/"+a, "")
	c.want(204, "root", "DELETE", "/roles/"+id, "")
	if d := c.want(200, "root", "GET", "/directory", ""); len(d["roles"].([]any)) != 0 || len(d["grants"].([]any)) != 0 {
		t.Errorf("지운 뒤: %v", d)
	}
}
