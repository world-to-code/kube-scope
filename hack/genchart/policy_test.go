package main

import (
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"testing"
)

// 허용 정책(VAP)의 CEL 에서 비어 있을 수 있는 요청 칸을 바로 읽으면 "no such key" 로 평가가 실패하고,
// failurePolicy Fail 이라 요청이 거절된다. Pod 만들기에는 subResource 가 없다. 이런 칸은 ?칸.orValue() 로 읽는다.
var bareOptional = regexp.MustCompile(`request\.subResource\b`)

func TestPolicyOptionalFields(t *testing.T) {
	err := filepath.WalkDir("../../deploy", func(path string, d os.DirEntry, err error) error {
		if err != nil || d.IsDir() || !strings.HasSuffix(path, ".yaml") {
			return err
		}
		b, err := os.ReadFile(path)
		if err != nil {
			return err
		}
		for i, line := range strings.Split(string(b), "\n") {
			if strings.HasPrefix(strings.TrimSpace(line), "#") {
				continue
			}
			if bareOptional.MatchString(line) {
				t.Errorf("%s:%d: 비어 있을 수 있는 칸을 바로 읽는다 (request.?칸.orValue('') 로): %s", path, i+1, strings.TrimSpace(line))
			}
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
}
