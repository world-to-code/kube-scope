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
	// AuditQuestions 는 챗봇에게 한 질문의 내용이다. 없으면 감사 기록에서 질문과 답이 빠진다.
	AuditQuestions Permission = "audit.questions.view"
	// 채널 (알림함과 챗봇). 채널은 관리 영역 하나에 속한다.
	ChannelView   Permission = "channel.view"
	ChannelAsk    Permission = "channel.ask"
	ChannelAct    Permission = "channel.act"
	ChannelEdit   Permission = "channel.edit"
	ChannelHook   Permission = "channel.hook"
	ChannelManage Permission = "channel.manage"
	// 보안 관제. 이벤트와 경보는 클러스터 전체의 것이라 맨 위 영역에만 준다.
	SIEMAlertView   Permission = "siem.alert.view"
	SIEMAlertManage Permission = "siem.alert.manage"
	SIEMEventView   Permission = "siem.event.view"
	SIEMRuleManage  Permission = "siem.rule.manage"
	// 설정
	SettingCost     Permission = "setting.cost"
	SettingClusters Permission = "setting.clusters"
	SettingGitHub   Permission = "setting.github"
	// 역할(미리 만든 권한 묶음). 역할은 관리 영역 하나에 속한다.
	RoleDefView   Permission = "role.view"
	RoleDefManage Permission = "role.manage"
)

// Info 는 권한 하나의 설명이다.
type Info struct {
	Label      string
	Help       string       // 화면에 보일 설명: 이 권한으로 되는 일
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
	// Use 면 기능을 쓰는 권한이다 (채널, 감사 기록, 보안 관제, 설정). 범위는 관리 영역이지만 사람을 관리하는 권한이 아니므로,
	// 받아도 관리하는 급이 오르지 않고, 가진 사람은 자기 영역의 것을 그대로 나눠 줄 수 있다.
	Use bool
	// Top 이면 맨 위 영역에만 줄 수 있다 (영역으로 나눌 수 없는 것).
	Top bool
	// Channel 이면 관리 영역 대신 채널 하나에 줄 수 있고, Alerts 면 거기에 알림 범위(네임스페이스, 심각도, 출처)를 붙일 수 있다.
	Channel, Alerts bool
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
	ResourceView:    {Label: "리소스 보기", Help: "목록, 상태, 관계 그래프", Roles: []string{RoleView}, Ready: true},
	ResourceHistory: {Label: "변경 이력 보기", Help: "언제 무엇이 바뀌었는지, 바뀌기 전과 뒤", Implies: view, Ready: true},
	ResourceEvents:  {Label: "이벤트 보기", Help: "스케줄 실패, 이미지 받기 오류 같은 쿠버네티스 이벤트", Implies: view, Ready: true},
	ResourceYAML:    {Label: "YAML 보기", Help: "지금 클러스터에 있는 YAML 원문", Implies: view, Roles: []string{"kubescope-user-yaml-read"}, Ready: true},
	ResourceCreate:  {Label: "만들기", Help: "YAML 로 새 리소스 만들기", Roles: []string{"kubescope-user-workload-create", "kubescope-user-resource-create"}, Change: true, Ready: true},
	ResourcePatch:   {Label: "YAML 수정", Help: "이미지, 환경 변수, 리소스 요청량 등 YAML 고치기", Implies: []Permission{ResourceYAML}, Roles: []string{"kubescope-user-workload-edit", "kubescope-user-resource-edit"}, Change: true, Ready: true},
	ResourceDelete:  {Label: "삭제", Help: "리소스 지우기. Pod 를 지우면 워크로드가 새로 만듭니다", Implies: view, Roles: []string{"kubescope-user-pod-delete", "kubescope-user-resource-delete"}, Change: true, Ready: true},
	WorkloadScale:   {Label: "크기 조정", Help: "레플리카 수 바꾸기", Implies: view, Resources: []string{"apps/deployments", "apps/statefulsets"}, Roles: []string{"kubescope-user-workload-scale"}, Change: true, Ready: true},
	WorkloadRestart: {Label: "재시작", Help: "Pod 를 차례로 새로 띄우기 (rollout restart)", Implies: view, Resources: []string{"apps/deployments", "apps/statefulsets", "apps/daemonsets"}, Roles: []string{"kubescope-user-workload-restart"}, Change: true, Ready: true},
	PodLogs:         {Label: "로그 보기", Help: "컨테이너 로그를 실시간으로, 재시작 전 것까지", Implies: view, Resources: podOnly, Roles: []string{"kubescope-user-pod-logs"}, Ready: true},
	PodMetrics:      {Label: "사용량 보기", Help: "CPU, 메모리 사용량 그래프", Implies: view, Resources: podOnly, Ready: true},
	PodExec:         {Label: "터미널 접속(exec)", Help: "컨테이너 안에서 셸 열기. 친 명령은 감사 기록에 남습니다", Implies: view, Resources: podOnly, Roles: []string{"kubescope-user-pod-exec"}, Change: true, Ready: true},
	ConfigKeys:      {Label: "ConfigMap 키 이름 보기", Help: "값은 빼고 키 이름만", Keyed: true, Resources: configs, Implies: view, Ready: true},
	ConfigValues:    {Label: "ConfigMap 값 보기", Help: "키에 든 값", Keyed: true, Resources: configs, Implies: []Permission{ConfigKeys}, Roles: []string{"kubescope-user-configmap-read"}, Ready: true},
	ConfigEdit:      {Label: "ConfigMap 값 수정", Help: "키의 값 고치기", Keyed: true, Resources: configs, Implies: []Permission{ConfigValues}, Roles: []string{"kubescope-user-configmap-edit"}, Change: true, Ready: true},
	// Secret 은 수집하지 않는다. 보는 순간 live 가 사용자의 신원으로 읽고, 보호하는 네임스페이스에는 역할을 연결하지 않는다.
	// 최고 관리자도 권한을 받아야 본다 (Explicit).
	SecretView:   {Label: "Secret 목록 보기", Help: "이름, 종류, 키 개수. 값은 보이지 않습니다", Resources: secrets, Roles: []string{RoleSecretList}, Ready: true, Explicit: true},
	SecretValues: {Label: "Secret 값 보기", Help: "키 하나씩 열어 보기. 열 때마다 감사 기록에 남습니다", Keyed: true, Resources: secrets, Implies: []Permission{SecretView}, Roles: []string{RoleSecretRead}, Ready: true, Explicit: true},
	// 노드는 네임스페이스가 없어 ClusterRoleBinding 으로 연결한다 (ClusterWide). RBAC 은 모든 노드에 열리고 이름은 KubeScope 가 좁힌다.
	NodeCordon: {Label: "노드 배치 멈춤·재개 (cordon)", Help: "새 Pod 가 뜨지 않게 막고 다시 열기", Implies: view, Resources: nodes, Roles: []string{RoleNodeCordon}, Change: true, Ready: true},
	// nodes/proxy 는 kubelet API 전체로 가는 문이라(Pod exec 포함) 바꾸는 권한처럼 만료를 꼭 정한다. live 는 /logs/ 만 부른다.
	NodeLogs: {Label: "노드 로그 보기 (kubelet, 런타임)", Help: "kubelet 과 컨테이너 런타임의 로그", Implies: view, Resources: nodes, Roles: []string{RoleNodeLogs}, Change: true, Ready: true},
	// 노드 root 셸은 사용자 신원에 RBAC 을 주지 않는다. live 의 별도 서비스 계정이 전용 네임스페이스에 Pod 를 띄운다.
	NodeShell: {Label: "긴급 노드 셸 (root)", Help: "노드의 root 셸. 요청하고 다른 사람이 승인해야 열립니다", Implies: view, Resources: nodes, Change: true, Ready: true, RequestOnly: true, MaxMinutes: 30},
	// kubectl 이 사용자의 신원으로 그대로 API 를 부르므로, 바꾸는 권한처럼 만료를 꼭 정한다. 받는 네임스페이스 밖의 요청은 live 의 프록시가 막는다.
	TerminalKubectl: {Label: "kubectl 터미널", Help: "브라우저에서 kubectl 쓰기. 명령마다 해당 권한도 있어야 합니다", Resources: spaces, Change: true, Ready: true},
	NodeDrain:       {Label: "노드 비우기 (drain)", Help: "노드의 Pod 를 다른 노드로 옮기기", Implies: []Permission{NodeCordon}, Resources: nodes, Roles: []string{RoleNodeDrain}, Change: true, Ready: true},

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

	UnitView:     {Label: "관리 영역 보기", Help: "영역 이름과 구조", Management: true, Ready: true},
	UnitCreate:   {Label: "하위 영역 만들기", Help: "이 영역 아래에 새 영역 만들기", Management: true, Implies: []Permission{UnitView}, Ready: true},
	UnitUpdate:   {Label: "영역 이름 바꾸기", Help: "영역 이름 바꾸기", Management: true, Implies: []Permission{UnitView}, Ready: true},
	UnitDelete:   {Label: "영역 삭제", Help: "빈 영역 지우기", Management: true, Implies: []Permission{UnitView}, Ready: true},
	UserView:     {Label: "사용자 보기", Help: "이름, 소속, 로그인 연결 상태", Management: true, Ready: true},
	UserCreate:   {Label: "사용자 만들기", Help: "이 영역에 새 사용자 만들기", Management: true, Implies: []Permission{UserView}, Ready: true},
	UserUpdate:   {Label: "사용자 이름 바꾸기", Help: "표시 이름 바꾸기", Management: true, Implies: []Permission{UserView}, Ready: true},
	UserDisable:  {Label: "사용자 사용 중지·재개", Help: "로그인을 막거나 다시 열기, 세션 끝내기", Management: true, Implies: []Permission{UserView}, Ready: true},
	UserDelete:   {Label: "사용자 삭제", Help: "사용자와 받은 권한 지우기", Management: true, Implies: []Permission{UserView}, Ready: true},
	UserInvite:   {Label: "로그인 계정 연결·해제", Help: "초대 링크 만들기, 로그인 계정 연결 끊기", Management: true, Implies: []Permission{UserView}, Ready: true},
	GroupView:    {Label: "그룹 보기", Help: "그룹과 구성원", Management: true, Ready: true},
	GroupCreate:  {Label: "그룹 만들기", Help: "이 영역에 새 그룹 만들기", Management: true, Implies: []Permission{GroupView}, Ready: true},
	GroupUpdate:  {Label: "그룹 이름 바꾸기", Help: "그룹 이름 바꾸기", Management: true, Implies: []Permission{GroupView}, Ready: true},
	GroupDelete:  {Label: "그룹 삭제", Help: "그룹과 받은 권한 지우기", Management: true, Implies: []Permission{GroupView}, Ready: true},
	MemberAdd:    {Label: "그룹에 사용자 추가", Help: "그룹에 사용자 넣기. 그룹의 권한을 함께 받습니다", Management: true, Implies: []Permission{GroupView, UserView}, Ready: true},
	MemberRemove: {Label: "그룹에서 사용자 빼기", Help: "그룹에서 사용자 빼기", Management: true, Implies: []Permission{GroupView, UserView}, Ready: true},
	GrantView:    {Label: "준 권한 보기", Help: "누가 어떤 권한을 받았는지", Management: true, Ready: true},
	GrantCreate:  {Label: "권한 주기", Help: "자기가 나눠 줄 수 있는 권한을 다른 사람에게 주기", Management: true, Implies: []Permission{GrantView}, Ready: true},
	GrantRevoke:  {Label: "권한 거두기", Help: "자기에게서 나온 권한 거두기", Management: true, Implies: []Permission{GrantView}, Ready: true},
	// 아래 영역에 주면 그 영역 사람의 기록만 보이고, 권한을 바꾼 기록은 뺀다 (상위였다가 내려온 사람의 옛 기록에 상위 권한이 들어 있을 수 있다).
	AuditView:      {Label: "감사 기록 보기", Help: "로그인, 조회, 변경, 터미널 명령 기록", Management: true, Use: true, Ready: true},
	AuditQuestions: {Label: "챗봇 질문 내용 보기", Help: "챗봇에게 물은 글과 답, 비용, 쓴 도구", Management: true, Use: true, Top: true, Ready: true},

	SIEMAlertView:   {Label: "보안 경보 보기", Help: "경보 목록과 관련 이벤트", Management: true, Use: true, Top: true, Ready: true},
	SIEMAlertManage: {Label: "보안 경보 처리", Help: "경보를 확인함·닫음으로 바꾸고 메모 남기기", Management: true, Use: true, Top: true, Implies: []Permission{SIEMAlertView}, Ready: true},
	SIEMEventView:   {Label: "보안 이벤트 검색", Help: "로그인, 감사, 런타임 이벤트 검색", Management: true, Use: true, Top: true, Ready: true},
	SIEMRuleManage:  {Label: "탐지 규칙 관리", Help: "탐지 규칙 만들기·켜고 끄기, 채널로 알릴 심각도 정하기", Management: true, Use: true, Top: true, Implies: []Permission{SIEMAlertView, SIEMEventView}, Ready: true},

	SettingCost:     {Label: "비용 단가 설정", Help: "CPU, 메모리, 스토리지 단가 바꾸기", Management: true, Use: true, Top: true, Ready: true},
	SettingClusters: {Label: "클러스터 등록·해제", Help: "다른 클러스터를 붙이는 키 만들기, 연결 끊기", Management: true, Use: true, Top: true, Ready: true},
	SettingGitHub:   {Label: "GitHub 연결 설정", Help: "GitHub App 연결과 해제", Management: true, Use: true, Top: true, Ready: true},

	ChannelView:   {Label: "채널 글 보기", Help: "채널에 온 알림과 챗봇 글, 대화", Management: true, Use: true, Channel: true, Alerts: true, Ready: true},
	ChannelAsk:    {Label: "챗봇에게 묻기", Help: "채널에서 질문하기. 답은 묻는 사람의 권한 안에서만 나옵니다", Management: true, Use: true, Channel: true, Alerts: true, Implies: []Permission{ChannelView}, Ready: true}, // 질문만 (조치 승인은 Slack)
	ChannelEdit:   {Label: "채널 이름·받는 조건 바꾸기", Help: "이름, 설명, 채널로 보낼 알림의 조건", Management: true, Use: true, Channel: true, Implies: []Permission{ChannelView}, Ready: true},
	ChannelHook:   {Label: "채널 받는 토큰 관리", Help: "외부에서 이 채널로 글을 보내는 토큰 만들기·지우기", Management: true, Use: true, Channel: true, Implies: []Permission{ChannelView}, Ready: true},
	ChannelManage: {Label: "채널 만들기·지우기", Help: "새 채널 만들기, 채널과 기록 지우기", Management: true, Use: true, Channel: true, Implies: []Permission{ChannelEdit, ChannelHook}, Ready: true},
	// 챗봇 글의 버튼(재시작·롤백·증설 승인, 격리 파드 삭제, 재학습·승격)을 채널에서 누른다. 챗봇이 클러스터를 바꾸므로 만료를 꼭 정한다.
	ChannelAct: {Label: "챗봇 조치 승인", Help: "챗봇 글의 재시작·롤백·증설 버튼 누르기", Management: true, Use: true, Channel: true, Alerts: true, Implies: []Permission{ChannelView}, Change: true, Ready: true},

	// 역할을 만들어도 받는 사람이 생기지는 않는다. 역할에는 만드는 사람이 나눠 줄 수 있는 권한만 담는다.
	RoleDefView:   {Label: "역할 보기", Help: "만들어 둔 역할과 담긴 권한", Management: true, Ready: true},
	RoleDefManage: {Label: "역할 만들기·고치기·지우기", Help: "자주 쓰는 권한 묶음 만들기·고치기·지우기", Management: true, Implies: []Permission{RoleDefView}, Ready: true},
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
