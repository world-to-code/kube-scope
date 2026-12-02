package main

import (
	"bytes"
	"strings"
	"testing"
)

func TestRBACCommandArgs(t *testing.T) {
	var out bytes.Buffer
	if err := rbacCommand([]string{"--exclude", "a/b/c", "--kubeconfig", "/없는/파일"}, &out); err == nil {
		t.Error("잘못된 설정인데 성공했다")
	}
	if err := rbacCommand([]string{"--없는-옵션"}, &out); err == nil || !strings.Contains(err.Error(), "flag") {
		t.Errorf("모르는 옵션: %v", err)
	}
}
