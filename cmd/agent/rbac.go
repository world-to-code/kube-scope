package main

import (
	"errors"
	"flag"
	"fmt"
	"io"
	"strings"

	"k8s.io/client-go/discovery"
	"k8s.io/client-go/tools/clientcmd"
	"sigs.k8s.io/yaml"

	"github.com/world-to-code/kube-scope/internal/agent/catalog"
)

// rbacCommand 는 종류 목록이 읽을 종류의 ClusterRole 을 출력한다. 사람이 자기 kubeconfig 로 실행하고, 결과를 보고 적용한다.
//
//	kubescope-agent rbac [--context 이름] [--exclude 그룹,그룹/리소스] > agent-catalog-role.yaml
func rbacCommand(args []string, out io.Writer) error {
	fs := flag.NewFlagSet("rbac", flag.ContinueOnError)
	kubeconfig := fs.String("kubeconfig", "", "kubeconfig 경로 (비우면 KUBECONFIG 나 ~/.kube/config)")
	context := fs.String("context", "", "쓸 컨텍스트 (비우면 지금 것)")
	name := fs.String("name", "kubescope-agent-catalog", "ClusterRole 이름")
	exclude := fs.String("exclude", "", "더 뺄 종류. 에이전트의 KUBESCOPE_CATALOG_EXCLUDE 와 같게 쓴다")
	if err := fs.Parse(args); err != nil {
		return err
	}
	rules := clientcmd.NewDefaultClientConfigLoadingRules()
	if *kubeconfig != "" {
		rules.ExplicitPath = *kubeconfig
	}
	cfg, err := clientcmd.NewNonInteractiveDeferredLoadingClientConfig(rules, &clientcmd.ConfigOverrides{CurrentContext: *context}).ClientConfig()
	if err != nil {
		return fmt.Errorf("kubeconfig: %w", err)
	}
	ex, bad := catalog.NewExcluder(strings.Split(*exclude, ","))
	if len(bad) > 0 {
		return fmt.Errorf("--exclude 의 잘못된 값: %v", bad)
	}
	disc, err := discovery.NewDiscoveryClientForConfig(cfg)
	if err != nil {
		return err
	}
	lists, err := disc.ServerPreferredResources()
	if err != nil && len(lists) == 0 {
		return fmt.Errorf("API 종류를 읽지 못했다: %w", err)
	}
	role := catalog.Role(lists, ex, *name)
	raw, merr := yaml.Marshal(role)
	if merr != nil {
		return merr
	}
	fmt.Fprintf(out, "# kubescope-agent rbac 로 만들었다. 다시 만들면 새로 설치한 종류도 들어간다.\n# Secret, RBAC, 사용량, Event 와 lease 는 넣지 않는다. 동작은 list 뿐이다.\n")
	if err != nil {
		fmt.Fprintf(out, "# 일부 API 그룹을 읽지 못해 빠졌다: %s\n", strings.ReplaceAll(err.Error(), "\n", " "))
	}
	_, werr := out.Write([]byte(strings.Replace(string(raw), "  creationTimestamp: null\n", "", 1)))
	return errors.Join(werr)
}
