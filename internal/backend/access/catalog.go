// Package access 는 누가 무엇을 할 수 있고, 누구에게 나눠 줄 수 있는지 판정한다.
//
// DB 나 HTTP 를 모르는 순수 코드다. 허용만 있고, 준 적이 없으면 거부다.
package access

import "slices"

// Permission 은 동작 하나다.
type Permission string

// 리소스 권한. 범위는 네임스페이스·리소스·이름(과 키)이다.
const (
	ResourceView    Permission = "resource.view"
	ResourceHistory Permission = "resource.history"
	ResourceEvents  Permission = "resource.events"
	ResourceYAML    Permission = "resource.yaml.view"
	ResourceCreate  Permission = "resource.create"
	ResourcePatch   Permission = "resource.patch"
	ResourceDelete  Permission = "resource.delete"
	WorkloadScale   Permission = "workload.scale"
	WorkloadRestart Permission = "workload.restart"
	PodLogs         Permission = "pod.logs"
	PodMetrics      Permission = "pod.metrics"
	PodExec         Permission = "pod.exec"
	ConfigKeys      Permission = "configmap.keys.view"
	ConfigValues    Permission = "configmap.values.view"
	ConfigEdit      Permission = "configmap.values.edit"
	SecretView      Permission = "secret.view"        // 이름, 종류, 키 개수. 그때 사용자의 신원으로 읽고 저장하지 않는다
	SecretValues    Permission = "secret.values.view" // 키 이름과 값
	NodeCordon      Permission = "node.cordon"        // 노드의 spec.unschedulable 만 바꾼다
	NodeDrain       Permission = "node.drain"         // 배치를 멈추고 노드의 Pod 를 쫓아낸다 (eviction)
	NodeLogs        Permission = "node.logs"          // kubelet, 컨테이너 런타임 로그 (노드 로그 조회)
	NodeShell       Permission = "node.shell"         // 노드의 root 셸 (긴급). 요청과 다른 사람의 승인으로만 받는다
	// TerminalKubectl 은 KubeScope 터미널에서 kubectl 을 쓰는 것이다. 범위는 네임스페이스(리소스 namespaces 의 이름)이고,
	// 요청마다 그 요청에 맞는 권한(YAML 보기, 삭제 …)도 따로 있어야 한다.
	TerminalKubectl Permission = "terminal.kubectl"
)

// 관리 권한. 범위는 관리 영역이다.
const (
	UnitView     Permission = "unit.view"
	UnitCreate   Permission = "unit.create"
	UnitUpdate   Permission = "unit.update"
	UnitDelete   Permission = "unit.delete"
	UserView     Permission = "user.view"
	UserCreate   Permission = "user.create"
	UserUpdate   Permission = "user.update"
	UserDisable  Permission = "user.disable"
	UserDelete   Permission = "user.delete"
	UserInvite   Permission = "user.invite"
	GroupView    Permission = "group.view"
	GroupCreate  Permission = "group.create"
	GroupUpdate  Permission = "group.update"
	GroupDelete  Permission = "group.delete"
	MemberAdd    Permission = "group.member.add"
	MemberRemove Permission = "group.member.remove"
	GrantView    Permission = "grant.view"
	GrantCreate  Permission = "grant.create"
	GrantRevoke  Permission = "grant.revoke"
	AuditView    Permission = "audit.view"
	// 채널 (알림함과 챗봇). 채널은 관리 영역 하나에 속한다.
	ChannelView   Permission = "channel.view"
	ChannelAsk    Permission = "channel.ask"
	ChannelAct    Permission = "channel.act"
	ChannelManage Permission = "channel.manage"
	// 역할(미리 만든 권한 묶음). 역할은 관리 영역 하나에 속한다.
	RoleDefView   Permission = "role.view"
	RoleDefManage Permission = "role.manage"
)

// Info 는 권한 하나의 설명이다.
type Info struct {
	Label      string
	Management bool         // 관리 권한이면 범위가 관리 영역이다
	Keyed      bool         // ConfigMap 의 키까지 나눌 수 있다
	Resources  []string     // 쓸 수 있는 "그룹/리소스". 비어 있으면 모두
	Implies    []Permission // 같은 범위에서 함께 허용하는 것
	Role       string       // 예전의 쿠버네티스 권한(cluster.*)이면 연결할 ClusterRole. 이제 줄 수 없다
	// Roles 는 이 권한을 받으면 관리기가 함께 연결하는 ClusterRole 이다 (포함하는 권한의 것도 연결한다).
	// 실시간 조회와 변경은 KubeScope 권한과 RBAC 이 모두 허용해야 하므로, 따로 쿠버네티스 권한을 주지 않아도 되게 한다.
	Roles []string
	// Change 면 클러스터를 바꾼다. 줄 때 만료(최대 MaxChange)를 꼭 정한다.
	Change bool
	// Ready 가 아니면 줄 수 없다. 미리 준 권한이 기능을 배포하는 순간 살아나면 안 된다.
	Ready bool
	// Explicit 면 최고 관리자도 따로 받아야 한다 (Secret). 최고 관리자는 자기에게 줄 수 있다.
	Explicit bool
	// RequestOnly 면 바로 줄 수 없고, 요청을 다른 사람이 승인해야 생긴다 (역할에도 넣지 못한다).
	RequestOnly bool
	// MaxMinutes 는 요청할 수 있는 가장 긴 시간(분)이다. 0 이면 요청의 기본 한도를 따른다.
	MaxMinutes int
}

// RootHas 는 최고 관리자가 받지 않아도 가진 권한인지다.
func RootHas(p Permission) bool { return !Catalog[p].Explicit }

var (
	view    = []Permission{ResourceView}
	configs = []string{"/configmaps"}
	podOnly = []string{"/pods"}
	secrets = []string{"/secrets"}
	nodes   = []string{"/nodes"}
	spaces  = []string{"/namespaces"}
)

// Catalog 는 줄 수 있는 모든 권한이다. 여기 없는 권한은 없다.
var Catalog = map[Permission]Info{
	ResourceView:    {Label: "리소스 보기", Roles: []string{RoleView}, Ready: true},
	ResourceHistory: {Label: "변경 이력 보기", Implies: view, Ready: true},
	ResourceEvents:  {Label: "이벤트 보기", Implies: view, Ready: true},
	ResourceYAML:    {Label: "YAML 보기", Implies: view, Roles: []string{"kubescope-user-yaml-read"}, Ready: true},
	ResourceCreate:  {Label: "만들기", Roles: []string{"kubescope-user-workload-create", "kubescope-user-resource-create"}, Change: true, Ready: true},
	ResourcePatch:   {Label: "YAML 수정", Implies: []Permission{ResourceYAML}, Roles: []string{"kubescope-user-workload-edit", "kubescope-user-resource-edit"}, Change: true, Ready: true},
	ResourceDelete:  {Label: "삭제", Implies: view, Roles: []string{"kubescope-user-pod-delete", "kubescope-user-resource-delete"}, Change: true, Ready: true},
	WorkloadScale:   {Label: "크기 조정", Implies: view, Resources: []string{"apps/deployments", "apps/statefulsets"}, Roles: []string{"kubescope-user-workload-scale"}, Change: true, Ready: true},
	WorkloadRestart: {Label: "재시작", Implies: view, Resources: []string{"apps/deployments", "apps/statefulsets", "apps/daemonsets"}, Roles: []string{"kubescope-user-workload-restart"}, Change: true, Ready: true},
	PodLogs:         {Label: "로그 보기", Implies: view, Resources: podOnly, Roles: []string{"kubescope-user-pod-logs"}, Ready: true},
	PodMetrics:      {Label: "사용량 보기", Implies: view, Resources: podOnly, Ready: true},
	PodExec:         {Label: "터미널 접속(exec)", Implies: view, Resources: podOnly, Roles: []string{"kubescope-user-pod-exec"}, Change: true, Ready: true},
	ConfigKeys:      {Label: "ConfigMap 키 이름 보기", Keyed: true, Resources: configs, Implies: view, Ready: true},
	ConfigValues:    {Label: "ConfigMap 값 보기", Keyed: true, Resources: configs, Implies: []Permission{ConfigKeys}, Roles: []string{"kubescope-user-configmap-read"}, Ready: true},
	ConfigEdit:      {Label: "ConfigMap 값 수정", Keyed: true, Resources: configs, Implies: []Permission{ConfigValues}, Roles: []string{"kubescope-user-configmap-edit"}, Change: true, Ready: true},
	// Secret 은 수집하지 않는다. 보는 순간 live 가 사용자의 신원으로 읽고, 보호하는 네임스페이스에는 역할을 연결하지 않는다.
	// 최고 관리자도 권한을 받아야 본다 (Explicit).
	SecretView:   {Label: "Secret 목록 보기", Resources: secrets, Roles: []string{RoleSecretList}, Ready: true, Explicit: true},
	SecretValues: {Label: "Secret 값 보기", Keyed: true, Resources: secrets, Implies: []Permission{SecretView}, Roles: []string{RoleSecretRead}, Ready: true, Explicit: true},
	// 노드는 네임스페이스가 없어 ClusterRoleBinding 으로 연결한다 (ClusterWide). RBAC 은 모든 노드에 열리고 이름은 KubeScope 가 좁힌다.
	NodeCordon: {Label: "노드 배치 멈춤·재개 (cordon)", Implies: view, Resources: nodes, Roles: []string{RoleNodeCordon}, Change: true, Ready: true},
	// nodes/proxy 는 kubelet API 전체로 가는 문이라(Pod exec 포함) 바꾸는 권한처럼 만료를 꼭 정한다. live 는 /logs/ 만 부른다.
	NodeLogs: {Label: "노드 로그 보기 (kubelet, 런타임)", Implies: view, Resources: nodes, Roles: []string{RoleNodeLogs}, Change: true, Ready: true},
	// 노드 root 셸은 사용자 신원에 RBAC 을 주지 않는다. live 의 별도 서비스 계정이 전용 네임스페이스에 Pod 를 띄운다.
	NodeShell: {Label: "긴급 노드 셸 (root)", Implies: view, Resources: nodes, Change: true, Ready: true, RequestOnly: true, MaxMinutes: 30},
	// kubectl 이 사용자의 신원으로 그대로 API 를 부르므로, 바꾸는 권한처럼 만료를 꼭 정한다. 받는 네임스페이스 밖의 요청은 live 의 프록시가 막는다.
	TerminalKubectl: {Label: "kubectl 터미널", Resources: spaces, Change: true, Ready: true},
	NodeDrain:       {Label: "노드 비우기 (drain)", Implies: []Permission{NodeCordon}, Resources: nodes, Roles: []string{RoleNodeDrain}, Change: true, Ready: true},

	// 예전의 쿠버네티스 권한. 이제 위의 권한(Roles)에서 저절로 연결하므로 줄 수 없고(Ready 아님), 남은 것은 연결하지 않는다.
	// 역할은 deploy/kubescope-live/rbac.yaml 에 있고, 관리기의 정책(deploy/kubescope-access)도 이것만 허용한다.
	ClusterConfigMaps:     {Label: "쿠버네티스: ConfigMap 읽기", Role: "kubescope-user-configmap-read"},
	ClusterConfigEdit:     {Label: "쿠버네티스: ConfigMap 값 수정", Role: "kubescope-user-configmap-edit", Change: true},
	ClusterLogs:           {Label: "쿠버네티스: Pod 로그 읽기", Role: "kubescope-user-pod-logs"},
	ClusterYAML:           {Label: "쿠버네티스: 기본 종류의 YAML 읽기", Role: "kubescope-user-yaml-read"},
	ClusterRestart:        {Label: "쿠버네티스: 워크로드 재시작", Role: "kubescope-user-workload-restart", Change: true},
	ClusterPodDelete:      {Label: "쿠버네티스: Pod 삭제", Role: "kubescope-user-pod-delete", Change: true},
	ClusterDelete:         {Label: "쿠버네티스: 워크로드, Service 등 삭제", Role: "kubescope-user-resource-delete", Change: true},
	ClusterWorkloadEdit:   {Label: "쿠버네티스: 워크로드 YAML 수정 (이미지와 명령 포함)", Role: "kubescope-user-workload-edit", Change: true},
	ClusterResourceEdit:   {Label: "쿠버네티스: Service, NetworkPolicy, PDB YAML 수정", Role: "kubescope-user-resource-edit", Change: true},
	ClusterWorkloadCreate: {Label: "쿠버네티스: Pod와 워크로드 만들기", Role: "kubescope-user-workload-create", Change: true},
	ClusterResourceCreate: {Label: "쿠버네티스: Service, NetworkPolicy, PDB 만들기", Role: "kubescope-user-resource-create", Change: true},
	ClusterExec:           {Label: "쿠버네티스: Pod 터미널 접속(exec)", Role: "kubescope-user-pod-exec", Change: true},
	ClusterScale:          {Label: "쿠버네티스: 워크로드 크기 조정", Role: "kubescope-user-workload-scale", Change: true},

	UnitView:     {Label: "관리 영역 보기", Management: true, Ready: true},
	UnitCreate:   {Label: "하위 영역 만들기", Management: true, Implies: []Permission{UnitView}, Ready: true},
	UnitUpdate:   {Label: "영역 이름 바꾸기", Management: true, Implies: []Permission{UnitView}, Ready: true},
	UnitDelete:   {Label: "영역 삭제", Management: true, Implies: []Permission{UnitView}, Ready: true},
	UserView:     {Label: "사용자 보기", Management: true, Ready: true},
	UserCreate:   {Label: "사용자 만들기", Management: true, Implies: []Permission{UserView}, Ready: true},
	UserUpdate:   {Label: "사용자 이름 바꾸기", Management: true, Implies: []Permission{UserView}, Ready: true},
	UserDisable:  {Label: "사용자 사용 중지·재개", Management: true, Implies: []Permission{UserView}, Ready: true},
	UserDelete:   {Label: "사용자 삭제", Management: true, Implies: []Permission{UserView}, Ready: true},
	UserInvite:   {Label: "로그인 계정 연결·해제", Management: true, Implies: []Permission{UserView}, Ready: true},
	GroupView:    {Label: "그룹 보기", Management: true, Ready: true},
	GroupCreate:  {Label: "그룹 만들기", Management: true, Implies: []Permission{GroupView}, Ready: true},
	GroupUpdate:  {Label: "그룹 이름 바꾸기", Management: true, Implies: []Permission{GroupView}, Ready: true},
	GroupDelete:  {Label: "그룹 삭제", Management: true, Implies: []Permission{GroupView}, Ready: true},
	MemberAdd:    {Label: "그룹에 사용자 추가", Management: true, Implies: []Permission{GroupView, UserView}, Ready: true},
	MemberRemove: {Label: "그룹에서 사용자 빼기", Management: true, Implies: []Permission{GroupView, UserView}, Ready: true},
	GrantView:    {Label: "준 권한 보기", Management: true, Ready: true},
	GrantCreate:  {Label: "권한 주기", Management: true, Implies: []Permission{GrantView}, Ready: true},
	GrantRevoke:  {Label: "권한 거두기", Management: true, Implies: []Permission{GrantView}, Ready: true},
	// 지금은 root 만 본다. 상위였다가 내려온 사람의 옛 기록에 상위 권한이 들어 있을 수 있어, 나눠 주려면 기록마다 보일 범위를 정해야 한다.
	AuditView: {Label: "감사 기록 보기", Management: true},

	ChannelView:   {Label: "채널 보기", Management: true, Ready: true},
	ChannelAsk:    {Label: "채널에서 챗봇에게 묻기", Management: true, Implies: []Permission{ChannelView}, Ready: true}, // 질문만 (조치 승인은 Slack)
	ChannelManage: {Label: "채널 만들기·연결·설정", Management: true, Implies: []Permission{ChannelView}, Ready: true},
	// 챗봇 글의 버튼(재시작·롤백·증설 승인, 격리 파드 삭제, 재학습·승격)을 채널에서 누른다. 챗봇이 클러스터를 바꾸므로 만료를 꼭 정한다.
	ChannelAct: {Label: "채널에서 챗봇 조치 승인 (버튼)", Management: true, Implies: []Permission{ChannelView}, Change: true, Ready: true},

	// 역할을 만들어도 받는 사람이 생기지는 않는다. 역할에는 만드는 사람이 나눠 줄 수 있는 권한만 담는다.
	RoleDefView:   {Label: "역할 보기", Management: true, Ready: true},
	RoleDefManage: {Label: "역할 만들기·고치기·지우기", Management: true, Implies: []Permission{RoleDefView}, Ready: true},
}

// Implies 는 have 가 want 를 포함하는지 본다 (이어지는 포함까지).
func Implies(have, want Permission) bool {
	if have == want {
		return true
	}
	for _, p := range Catalog[have].Implies {
		if Implies(p, want) {
			return true
		}
	}
	return false
}

// Fits 는 이 권한을 "그룹/리소스" 에 쓸 수 있는지다.
func Fits(p Permission, resource string) bool {
	info, ok := Catalog[p]
	return ok && (len(info.Resources) == 0 || slices.Contains(info.Resources, resource))
}
