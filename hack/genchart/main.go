// genchart 는 deploy/ 의 kustomize 묶음으로 charts/kubescope/templates/zz-*.yaml 과
// 다른 클러스터에 까는 charts/kubescope-agent/templates/zz-*.yaml 을 만든다.
// 배포의 원본은 deploy/ 하나다. Helm 차트가 따로 고쳐져 어긋나지 않도록, CI 가 이것을 다시 돌려 차이가 없는지 본다.
//
//	go run ./hack/genchart          # 다시 만든다
//	go run ./hack/genchart -check   # 다르면 실패한다 (CI)
//
// kubectl 이 있어야 한다 (kubectl kustomize).
package main

import (
	"bytes"
	"errors"
	"flag"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"sort"
	"strings"

	"gopkg.in/yaml.v3"
)

const (
	header = "# 생성된 파일이다. 고치지 말고 deploy/ 를 고친 뒤 go run ./hack/genchart 를 돌린다.\n"
	ours   = "ghcr.io/world-to-code/kube-scope/"
)

// part 는 템플릿 파일 하나다. cond 가 있으면 그 조건일 때만 만든다.
type part struct {
	file  string
	cond  string
	build func() ([]byte, error)
}

// opts 는 문서를 템플릿으로 바꿀 때의 선택이다.
type opts struct {
	tags map[string]string
	drop func(*yaml.Node) bool
	// agent 차트: 수집 주소, TLS, 키 Secret 을 값으로 바꾸고, 네임스페이스를 릴리스 네임스페이스로 둔다.
	agent bool
}

func main() {
	check := flag.Bool("check", false, "만들지 않고, 지금 파일과 다르면 실패한다")
	flag.Parse()
	out := map[string][]byte{}
	main := opts{tags: map[string]string{}}
	cluster := main
	cluster.drop = dropReleaseNamespace
	build(out, "charts/kubescope", main.tags, []part{
		{"zz-cluster.yaml", ".Values.clusterResources", func() ([]byte, error) { return kustomize("deploy/cluster", cluster) }},
		{"zz-core.yaml", "", func() ([]byte, error) { return kustomize("deploy/base", main) }},
		{"zz-network-portable.yaml", `eq .Values.networkPolicy "portable"`, func() ([]byte, error) { return files(main, "deploy/components/portable-network/policies.yaml") }},
		{"zz-network-cilium.yaml", `eq .Values.networkPolicy "cilium"`, func() ([]byte, error) { return files(main, "deploy/components/cilium/policies.yaml") }},
		{"zz-servicemonitors.yaml", ".Values.prometheus.serviceMonitors", func() ([]byte, error) { return files(main, "deploy/components/prometheus/servicemonitors.yaml") }},
		{"zz-prometheus-read.yaml", ".Values.prometheus.url", func() ([]byte, error) { return files(main, "deploy/components/prometheus/prometheus-read.yaml") }},
		{"zz-loki-read.yaml", ".Values.loki.url", func() ([]byte, error) { return files(main, "deploy/components/loki/loki-read.yaml") }},
		{"zz-hubble-read.yaml", "and .Values.integrations.hubble.enabled .Values.integrations.hubble.relay", func() ([]byte, error) { return files(main, "deploy/components/hubble/hubble-read.yaml") }},
		{"zz-node-shell.yaml", "and .Values.nodeShell.enabled .Values.clusterResources", func() ([]byte, error) { return files(main, "deploy/components/node-shell/node-shell.yaml") }},
		{"zz-terminal.yaml", "and .Values.terminal.enabled .Values.clusterResources", func() ([]byte, error) { return files(main, "deploy/components/terminal/terminal.yaml") }},
		{"zz-mcp-clients.yaml", ".Values.mcp.clients", func() ([]byte, error) { return files(main, "deploy/components/mcp-clients/policies.yaml") }},
		{"zz-github-portable.yaml", `eq .Values.github.egress "portable"`, func() ([]byte, error) { return files(main, "deploy/components/github/github-egress.yaml") }},
		{"zz-github-cilium.yaml", `eq .Values.github.egress "cilium"`, func() ([]byte, error) { return files(main, "deploy/components/github-cilium/github-egress.yaml") }},
	})
	// 다른 클러스터의 agent: 운영과 같은 권한(deploy/kubescope-agent)과 같은 Deployment(deploy/base 의 agent 부분).
	agent := opts{tags: map[string]string{}, agent: true}
	agentOnly := agent
	agentOnly.drop = func(n *yaml.Node) bool { return !isAgent(n) }
	build(out, "charts/kubescope-agent", agent.tags, []part{
		{"zz-rbac.yaml", "", func() ([]byte, error) { return kustomize("deploy/kubescope-agent", agent) }},
		{"zz-agent.yaml", "", func() ([]byte, error) { return kustomize("deploy/base", agentOnly) }},
	})

	var stale []string
	for path, body := range out {
		old, err := os.ReadFile(path)
		if *check {
			if err != nil || !bytes.Equal(old, body) {
				stale = append(stale, path)
			}
			continue
		}
		if err := os.WriteFile(path, body, 0o644); err != nil {
			fail(err)
		}
	}
	if len(stale) > 0 {
		sort.Strings(stale)
		fail(fmt.Errorf("차트가 deploy/ 와 다르다. go run ./hack/genchart 를 돌려 함께 올린다: %s", strings.Join(stale, ", ")))
	}
}

func build(out map[string][]byte, chart string, tags map[string]string, parts []part) {
	for _, p := range parts {
		body, err := p.build()
		if err != nil {
			fail(fmt.Errorf("%s/%s: %w", chart, p.file, err))
		}
		text := header + string(body)
		if p.cond != "" {
			text = header + "{{- if " + p.cond + " }}\n" + string(body) + "{{- end }}\n"
		}
		out[filepath.Join(chart, "templates", p.file)] = []byte(text)
	}
	out[filepath.Join(chart, "zz-image-tags.yaml")] = imageTags(tags)
}

// isAgent 는 agent 의 ServiceAccount, Deployment, Service 다.
func isAgent(doc *yaml.Node) bool {
	kind, name := get(doc, "kind"), get(get2(doc, "metadata"), "name")
	switch kind {
	case "ServiceAccount":
		return name == "kubescope-agent"
	case "Deployment", "Service":
		return name == "agent"
	}
	return false
}

func fail(err error) {
	fmt.Fprintln(os.Stderr, "genchart:", err)
	os.Exit(1)
}

// dropReleaseNamespace 는 kubescope 네임스페이스를 뺀다. Helm 은 릴리스 네임스페이스(kubescope)를 직접 만들지 않는다 (--create-namespace).
func dropReleaseNamespace(doc *yaml.Node) bool {
	return get(doc, "kind") == "Namespace" && get(get2(doc, "metadata"), "name") == "kubescope"
}

func kustomize(dir string, o opts) ([]byte, error) {
	var stderr bytes.Buffer
	cmd := exec.Command("kubectl", "kustomize", dir)
	cmd.Stderr = &stderr
	raw, err := cmd.Output()
	if err != nil {
		return nil, fmt.Errorf("kubectl kustomize %s: %v %s", dir, err, stderr.String())
	}
	return convert(raw, o)
}

func files(o opts, paths ...string) ([]byte, error) {
	var all []byte
	for _, p := range paths {
		raw, err := os.ReadFile(p)
		if err != nil {
			return nil, err
		}
		all = append(all, raw...)
		all = append(all, "\n---\n"...)
	}
	return convert(all, o)
}

// convert 는 YAML 문서들을 읽어 바꿀 자리에 표시를 넣고, 다시 써서 표시를 템플릿 식으로 바꾼다.
func convert(raw []byte, o opts) ([]byte, error) {
	if bytes.Contains(raw, []byte("{{")) {
		return nil, errors.New("템플릿 문법({{)이 들어 있어 Helm 이 잘못 읽는다")
	}
	dec := yaml.NewDecoder(bytes.NewReader(raw))
	var buf bytes.Buffer
	for {
		var doc yaml.Node
		if err := dec.Decode(&doc); err != nil {
			if err.Error() == "EOF" {
				break
			}
			return nil, err
		}
		if len(doc.Content) == 0 || doc.Content[0].Kind != yaml.MappingNode {
			continue
		}
		root := doc.Content[0]
		if o.drop != nil && o.drop(root) {
			continue
		}
		if o.agent {
			markAgent(root)
		}
		if err := mark(root, o.tags); err != nil {
			return nil, err
		}
		strip(&doc)
		var one bytes.Buffer
		enc := yaml.NewEncoder(&one)
		enc.SetIndent(2)
		if err := enc.Encode(&doc); err != nil {
			return nil, err
		}
		buf.WriteString("---\n")
		buf.Write(one.Bytes())
	}
	return render(buf.Bytes()), nil
}

// mark 는 이미지, 주소, 덧붙일 환경 변수 자리에 표시를 넣는다.
func mark(n *yaml.Node, tags map[string]string) error {
	switch n.Kind {
	case yaml.MappingNode:
		for i := 0; i+1 < len(n.Content); i += 2 {
			k, v := n.Content[i], n.Content[i+1]
			switch {
			case k.Value == "image" && v.Kind == yaml.ScalarNode:
				name, tag, err := image(v.Value)
				if err != nil {
					return err
				}
				if name != "postgres" {
					if old, ok := tags[name]; ok && old != tag {
						return fmt.Errorf("%s 의 태그가 둘이다: %s, %s", name, old, tag)
					}
					tags[name] = tag
				}
				v.Value, v.Style = "__IMAGE_"+name+"__", 0
			case k.Value == "containers" && v.Kind == yaml.SequenceNode:
				for _, c := range v.Content {
					name := get(c, "name")
					env := get2(c, "env")
					if env == nil || (name != "backend" && name != "live" && name != "agent") {
						continue
					}
					for _, e := range env.Content {
						if get(e, "name") == "KUBESCOPE_CLUSTER_ID" {
							set(e, "value", "__CLUSTER_ID__")
						}
						if get(e, "name") == "PUBLIC_URL" {
							set(e, "value", "__PUBLIC_URL__")
						}
						if get(e, "name") == "RETENTION_DAYS" {
							set(e, "value", "__RETENTION_DAYS__")
						}
					}
					env.Content = append(env.Content, &yaml.Node{Kind: yaml.ScalarNode, Value: "__EXTRA_ENV_" + name + "__"})
				}
			case k.Value == "storage" && v.Kind == yaml.ScalarNode:
				v.Value, v.Style = "__POSTGRES_STORAGE__", 0
			}
			if err := mark(v, tags); err != nil {
				return err
			}
		}
	case yaml.SequenceNode, yaml.DocumentNode:
		for _, c := range n.Content {
			if err := mark(c, tags); err != nil {
				return err
			}
		}
	}
	return nil
}

func image(ref string) (name, tag string, err error) {
	if strings.HasPrefix(ref, "postgres:") {
		return "postgres", "", nil
	}
	rest, ok := strings.CutPrefix(ref, ours)
	name, tag, ok2 := strings.Cut(rest, ":")
	if !ok || !ok2 {
		return "", "", fmt.Errorf("모르는 이미지 %q", ref)
	}
	return name, tag, nil
}

var (
	reImage  = regexp.MustCompile(`__IMAGE_([a-z]+)__`)
	reExtra  = regexp.MustCompile(`(?m)^( *)- __EXTRA_ENV_([a-z]+)__\n`)
	literals = strings.NewReplacer(
		"__PUBLIC_URL__", `{{ .Values.publicUrl | quote }}`,
		"__RETENTION_DAYS__", `{{ .Values.backend.retentionDays | quote }}`,
		"__POSTGRES_STORAGE__", `{{ .Values.postgres.storage }}`,
		"__CLUSTER_ID__", `{{ .Values.clusterId | quote }}`,
		"__NAMESPACE__", `{{ .Release.Namespace }}`,
		"__BACKEND_ADDRESS__", `{{ .Values.backend.address | quote }}`,
		"__BACKEND_TLS__", `{{ .Values.backend.tls | quote }}`,
		"__API_KEY_SECRET__", `{{ .Values.backend.apiKeySecret }}`,
	)
)

func render(b []byte) []byte {
	s := reExtra.ReplaceAllStringFunc(string(b), func(m string) string {
		g := reExtra.FindStringSubmatch(m)
		return fmt.Sprintf("{{- include \"kubescope.extraEnv\" (list . %q) | nindent %d }}\n", g[2], len(g[1]))
	})
	s = reImage.ReplaceAllString(s, `{{ include "kubescope.image" (list . "$1") }}`)
	return []byte(literals.Replace(s))
}

// imageTags 는 deploy/base 에 적힌 부품마다의 태그다. values.yaml 의 기본값이 이것을 읽는다 (_helpers.tpl).
func imageTags(tags map[string]string) []byte {
	names := make([]string, 0, len(tags))
	for n := range tags {
		names = append(names, n)
	}
	sort.Strings(names)
	var b strings.Builder
	b.WriteString(header)
	b.WriteString("# deploy/base 의 이미지 태그. values 의 image.tags 로 덮어쓸 수 있다.\n")
	for _, n := range names {
		fmt.Fprintf(&b, "%s: %s\n", n, tags[n])
	}
	return []byte(b.String())
}

// strip 은 주석을 뺀다. 같은 내용이 deploy/ 에 있다.
func strip(n *yaml.Node) {
	n.HeadComment, n.LineComment, n.FootComment = "", "", ""
	for _, c := range n.Content {
		strip(c)
	}
}

func get2(n *yaml.Node, key string) *yaml.Node {
	if n == nil || n.Kind != yaml.MappingNode {
		return nil
	}
	for i := 0; i+1 < len(n.Content); i += 2 {
		if n.Content[i].Value == key {
			return n.Content[i+1]
		}
	}
	return nil
}

func get(n *yaml.Node, key string) string {
	if v := get2(n, key); v != nil && v.Kind == yaml.ScalarNode {
		return v.Value
	}
	return ""
}

func set(n *yaml.Node, key, value string) {
	if v := get2(n, key); v != nil {
		v.Value, v.Style = value, 0
	}
}

// markAgent 는 agent 차트의 자리 표시다. 운영 매니페스트는 같은 네임스페이스의 backend 로 보내지만,
// 다른 클러스터의 agent 는 바깥의 수집 주소로 보낸다. 네임스페이스는 릴리스 네임스페이스로 둔다.
func markAgent(n *yaml.Node) {
	switch n.Kind {
	case yaml.MappingNode:
		for i := 0; i+1 < len(n.Content); i += 2 {
			k, v := n.Content[i], n.Content[i+1]
			if k.Value == "namespace" && v.Kind == yaml.ScalarNode && v.Value == "kubescope" {
				v.Value, v.Style = "__NAMESPACE__", 0
			}
			if k.Value == "env" && v.Kind == yaml.SequenceNode {
				for _, e := range v.Content {
					switch get(e, "name") {
					case "KUBESCOPE_BACKEND_ADDRESS":
						set(e, "value", "__BACKEND_ADDRESS__")
					case "KUBESCOPE_BACKEND_TLS_ENABLED":
						set(e, "value", "__BACKEND_TLS__")
					case "KUBESCOPE_BACKEND_API_KEY":
						if ref := get2(get2(e, "valueFrom"), "secretKeyRef"); ref != nil {
							set(ref, "name", "__API_KEY_SECRET__")
						}
					}
				}
			}
			markAgent(v)
		}
	case yaml.SequenceNode, yaml.DocumentNode:
		for _, c := range n.Content {
			markAgent(c)
		}
	}
}
