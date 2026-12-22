package api

import (
	"fmt"
	"strings"
)

// Calico 선택자: `app == 'web' && has(role)` 처럼 식으로 쓴다.
// 지원: all(), global(), has(k), k == 'v', k != 'v', k in {'a','b'}, k not in {…}, k contains 's',
// k starts with 's', k ends with 's', !, &&, ||, 괄호. 빈 선택자는 all() 이다.

type calicoSel interface {
	eval(lookup func(string) (string, bool, bool)) match
}

type selAll struct{}
type selGlobal struct{}
type selNot struct{ x calicoSel }
type selAnd struct{ a, b calicoSel }
type selOr struct{ a, b calicoSel }
type selHas struct{ key string }
type selCmp struct {
	key, op string
	vals    []string
}

func (selAll) eval(func(string) (string, bool, bool)) match    { return matchYes }
func (selGlobal) eval(func(string) (string, bool, bool)) match { return matchNo } // 네임스페이스가 없는 끝점(호스트 등)만 고른다
func (s selNot) eval(l func(string) (string, bool, bool)) match {
	switch s.x.eval(l) {
	case matchYes:
		return matchNo
	case matchNo:
		return matchYes
	}
	return matchMaybe
}
func (s selAnd) eval(l func(string) (string, bool, bool)) match {
	return both(s.a.eval(l), s.b.eval(l))
}
func (s selOr) eval(l func(string) (string, bool, bool)) match {
	return better(s.a.eval(l), s.b.eval(l))
}
func (s selHas) eval(l func(string) (string, bool, bool)) match {
	_, present, known := l(s.key)
	if !known {
		return matchMaybe
	}
	return yesNo(present)
}
func (s selCmp) eval(l func(string) (string, bool, bool)) match {
	v, present, known := l(s.key)
	if !known {
		return matchMaybe
	}
	var ok bool
	switch s.op {
	case "==":
		ok = present && v == s.vals[0]
	case "!=":
		ok = !present || v != s.vals[0]
	case "in":
		ok = present && containsStr(s.vals, v)
	case "not in":
		ok = !present || !containsStr(s.vals, v)
	case "contains":
		ok = present && strings.Contains(v, s.vals[0])
	case "starts with":
		ok = present && strings.HasPrefix(v, s.vals[0])
	case "ends with":
		ok = present && strings.HasSuffix(v, s.vals[0])
	}
	return yesNo(ok)
}

func containsStr(list []string, v string) bool {
	for _, x := range list {
		if x == v {
			return true
		}
	}
	return false
}

// parseCalicoSelector 는 선택자 식을 읽는다. 읽지 못하면 오류.
func parseCalicoSelector(s string) (calicoSel, error) {
	p := &selParser{src: s}
	if p.skip(); p.pos == len(p.src) {
		return selAll{}, nil
	}
	x, err := p.or()
	if err != nil {
		return nil, err
	}
	if p.skip(); p.pos != len(p.src) {
		return nil, fmt.Errorf("선택자 %q: %d 번째 글자부터 읽지 못함", s, p.pos)
	}
	return x, nil
}

type selParser struct {
	src string
	pos int
}

func (p *selParser) skip() {
	for p.pos < len(p.src) && (p.src[p.pos] == ' ' || p.src[p.pos] == '\t' || p.src[p.pos] == '\n') {
		p.pos++
	}
}

func (p *selParser) eat(tok string) bool {
	p.skip()
	if strings.HasPrefix(p.src[p.pos:], tok) {
		p.pos += len(tok)
		return true
	}
	return false
}

// word 는 낱말 하나(뒤에 이름 글자가 이어지지 않을 때)를 먹는다: "in" 이 "inner" 를 먹지 않게.
func (p *selParser) word(w string) bool {
	p.skip()
	rest := p.src[p.pos:]
	if !strings.HasPrefix(rest, w) || len(rest) > len(w) && isKeyChar(rest[len(w)]) {
		return false
	}
	p.pos += len(w)
	return true
}

func isKeyChar(c byte) bool {
	return c >= 'a' && c <= 'z' || c >= 'A' && c <= 'Z' || c >= '0' && c <= '9' || strings.IndexByte("._-/", c) >= 0
}

func (p *selParser) or() (calicoSel, error) {
	x, err := p.and()
	for err == nil && p.eat("||") {
		var y calicoSel
		if y, err = p.and(); err == nil {
			x = selOr{x, y}
		}
	}
	return x, err
}

func (p *selParser) and() (calicoSel, error) {
	x, err := p.unary()
	for err == nil && p.eat("&&") {
		var y calicoSel
		if y, err = p.unary(); err == nil {
			x = selAnd{x, y}
		}
	}
	return x, err
}

func (p *selParser) unary() (calicoSel, error) {
	if p.eat("!") {
		x, err := p.unary()
		return selNot{x}, err
	}
	if p.eat("(") {
		x, err := p.or()
		if err == nil && !p.eat(")") {
			err = fmt.Errorf("선택자 %q: 괄호가 닫히지 않음", p.src)
		}
		return x, err
	}
	switch {
	case p.word("all") && p.eat("(") && p.eat(")"):
		return selAll{}, nil
	case p.word("global") && p.eat("(") && p.eat(")"):
		return selGlobal{}, nil
	case p.word("has") && p.eat("("):
		k := p.key()
		if k == "" || !p.eat(")") {
			return nil, fmt.Errorf("선택자 %q: has() 를 읽지 못함", p.src)
		}
		return selHas{k}, nil
	}
	k := p.key()
	if k == "" {
		return nil, fmt.Errorf("선택자 %q: %d 번째 글자에 라벨 이름이 없음", p.src, p.pos)
	}
	for _, op := range []string{"==", "!="} {
		if p.eat(op) {
			v, err := p.str()
			return selCmp{key: k, op: op, vals: []string{v}}, err
		}
	}
	for _, op := range []string{"not in", "in"} {
		start := p.pos
		if p.word(strings.Fields(op)[0]) && (op == "in" || p.word("in")) {
			vals, err := p.set()
			return selCmp{key: k, op: op, vals: vals}, err
		}
		p.pos = start
	}
	for _, op := range []string{"contains", "starts with", "ends with"} {
		start := p.pos
		words := strings.Fields(op)
		ok := true
		for _, w := range words {
			ok = ok && p.word(w)
		}
		if ok {
			v, err := p.str()
			return selCmp{key: k, op: op, vals: []string{v}}, err
		}
		p.pos = start
	}
	return nil, fmt.Errorf("선택자 %q: %s 뒤의 연산자를 읽지 못함", p.src, k)
}

func (p *selParser) key() string {
	p.skip()
	start := p.pos
	for p.pos < len(p.src) && isKeyChar(p.src[p.pos]) {
		p.pos++
	}
	return p.src[start:p.pos]
}

func (p *selParser) str() (string, error) {
	p.skip()
	if p.pos >= len(p.src) || p.src[p.pos] != '\'' && p.src[p.pos] != '"' {
		return "", fmt.Errorf("선택자 %q: 따옴표로 묶은 값이 없음", p.src)
	}
	q := p.src[p.pos]
	end := strings.IndexByte(p.src[p.pos+1:], q)
	if end < 0 {
		return "", fmt.Errorf("선택자 %q: 따옴표가 닫히지 않음", p.src)
	}
	v := p.src[p.pos+1 : p.pos+1+end]
	p.pos += end + 2
	return v, nil
}

func (p *selParser) set() ([]string, error) {
	if !p.eat("{") {
		return nil, fmt.Errorf("선택자 %q: in 뒤에 { 가 없음", p.src)
	}
	var vals []string
	if p.eat("}") {
		return vals, nil
	}
	for {
		v, err := p.str()
		if err != nil {
			return nil, err
		}
		vals = append(vals, v)
		if p.eat("}") {
			return vals, nil
		}
		if !p.eat(",") {
			return nil, fmt.Errorf("선택자 %q: 값 목록을 읽지 못함", p.src)
		}
	}
}
