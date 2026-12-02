// genchart 는 deploy/ 의 kustomize 묶음으로 charts/kubescope/templates/zz-*.yaml 을 만든다.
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
	chart  = "charts/kubescope"
	header = "# 생성된 파일이다. 고치지 말고 deploy/ 를 고친 뒤 go run ./hack/genchart 를 돌린다.\n"
	ours   = "ghcr.io/world-to-code/kube-scope/"
)

// part 는 템플릿 파일 하나다. cond 가 있으면 그 조건일 때만 만든다.
type part struct {
	file  string
	cond  string
	build func() ([]byte, error)
}

func main() {
	check := flag.Bool("check", false, "만들지 않고, 지금 파일과 다르면 실패한다")
	flag.Parse()
	tags := map[string]string{}
	parts := []part{
		{"zz-cluster.yaml", ".Values.clusterResources", func() ([]byte, error) { return kustomize("deploy/cluster", tags, dropReleaseNamespace) }},
		{"zz-core.yaml", "", func() ([]byte, error) { return kustomize("deploy/base", tags, nil) }},
		{"zz-network-portable.yaml", `eq .Values.networkPolicy "portable"`, func() ([]byte, error) { return files(tags, "deploy/components/portable-network/policies.yaml") }},
		{"zz-network-cilium.yaml", `eq .Values.networkPolicy "cilium"`, func() ([]byte, error) { return files(tags, "deploy/components/cilium/policies.yaml") }},
		{"zz-servicemonitors.yaml", ".Values.prometheus.serviceMonitors", func() ([]byte, error) { return files(tags, "deploy/components/prometheus/servicemonitors.yaml") }},
		{"zz-prometheus-read.yaml", ".Values.prometheus.url", func() ([]byte, error) { return files(tags, "deploy/components/prometheus/prometheus-read.yaml") }},
	}
	out := map[string][]byte{}
	for _, p := range parts {
		body, err := p.build()
		if err != nil {
			fail(fmt.Errorf("%s: %w", p.file, err))
		}
		text := header + string(body)
		if p.cond != "" {
			text = header + "{{- if " + p.cond + " }}\n" + string(body) + "{{- end }}\n"
		}
		out[filepath.Join(chart, "templates", p.file)] = []byte(text)
	}
	out[filepath.Join(chart, "zz-image-tags.yaml")] = imageTags(tags)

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

func fail(err error) {
	fmt.Fprintln(os.Stderr, "genchart:", err)
	os.Exit(1)
}

// dropReleaseNamespace 는 kubescope 네임스페이스를 뺀다. Helm 은 릴리스 네임스페이스(kubescope)를 직접 만들지 않는다 (--create-namespace).
func dropReleaseNamespace(doc *yaml.Node) bool {
	return get(doc, "kind") == "Namespace" && get(get2(doc, "metadata"), "name") == "kubescope"
}

func kustomize(dir string, tags map[string]string, drop func(*yaml.Node) bool) ([]byte, error) {
	var stderr bytes.Buffer
	cmd := exec.Command("kubectl", "kustomize", dir)
	cmd.Stderr = &stderr
	raw, err := cmd.Output()
	if err != nil {
		return nil, fmt.Errorf("kubectl kustomize %s: %v %s", dir, err, stderr.String())
	}
	return convert(raw, tags, drop)
}

func files(tags map[string]string, paths ...string) ([]byte, error) {
	var all []byte
	for _, p := range paths {
		raw, err := os.ReadFile(p)
		if err != nil {
			return nil, err
		}
		all = append(all, raw...)
		all = append(all, "\n---\n"...)
	}
	return convert(all, tags, nil)
}

// convert 는 YAML 문서들을 읽어 바꿀 자리에 표시를 넣고, 다시 써서 표시를 템플릿 식으로 바꾼다.
func convert(raw []byte, tags map[string]string, drop func(*yaml.Node) bool) ([]byte, error) {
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
		if drop != nil && drop(root) {
			continue
		}
		if err := mark(root, tags); err != nil {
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
