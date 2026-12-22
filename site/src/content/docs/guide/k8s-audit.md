---
title: "API 서버 감사 로그"
description: "kubectl 로 직접 바꾼 사람과 명령을 장애 원인에 잇기"
sidebar:
  order: 8
---

장애 상세의 **원인이 된 변경** 은 변경의 출처마다 아는 것이 다릅니다.

- Argo CD 배포면 커밋과 PR 을 보입니다.
- KubeScope 에서 바꿨으면 그 사람을 보입니다.
- `kubectl` 로 직접 바꾼 긴급 수정은, 쿠버네티스가 남기는 정보가 도구 이름(`kubectl-patch`)뿐입니다.

누가 했는지는 API 서버만 압니다. API 서버의 감사 로그를 KubeScope 로 보내면 그 자리에 다음이 나옵니다.

- 쿠버네티스 사용자와 그룹
- 명령(`kubectl patch`, `kubectl set` …)
- 바꾼 칸
- 접속 주소

```mermaid
flowchart LR
  U["kim (그룹 sre)<br/>kubectl set image"] --> A["kube-apiserver"]
  A -- "감사 웹훅<br/>사람의 변경만" --> K["KubeScope<br/>/api/v1/ingest/k8s-audit"]
  K --> I["장애 상세<br/>원인이 된 변경"]
```

![원인이 된 변경: kubectl 로 직접 바꾼 사람과 명령](../../../assets/screens/incident-cause-kubectl.png)

## 받는 것과 남기지 않는 것

- create, update, patch, delete 중 성공한 것만 남깁니다.
- 다음 요청은 버립니다:
  - 컨트롤러, 노드, kube-system 서비스 계정의 요청
  - KubeScope 자신과 Argo CD 의 요청 (다른 기록이 이미 누가 했는지 말합니다)
- 바꾼 내용은 칸의 경로만 남깁니다. 값은 이미지, 복제본 수, CPU·메모리, 재시작 시각처럼 비밀일 수 없는 칸만 남깁니다. 환경 변수 값이나 명령 인자는 남기지 않습니다.
- Secret 은 키 이름도 남기지 않고, ConfigMap 은 키 이름만 남깁니다. 정책 파일에서도 이 둘은 본문 없이(Metadata) 보냅니다.
- 보관 기간은 다른 기록과 같습니다 (`RETENTION_DAYS`).

## 연결하기

저장소의 `deploy/k8s-audit/` 에 두 파일이 있습니다.

1. `policy.yaml`: 감사 정책. 이미 쓰는 정책이 있으면 그 규칙들을 앞쪽에 합칩니다.
2. `webhook.kubeconfig`: 보낼 곳.
   - `server` 는 KubeScope 화면 주소 뒤에 `/api/v1/ingest/k8s-audit` 를 붙입니다.
   - `token` 은 에이전트와 같은 수신 키입니다.
     ```sh
     kubectl -n kubescope get secret kubescope-ingest -o jsonpath='{.data.api-key}' | base64 -d
     ```
   - 다른 클러스터는 그 클러스터를 등록할 때 받은 키를 넣습니다. 키로 클러스터를 가립니다.

두 파일을 컨트롤 플레인 노드에 두고 API 서버 인자를 더합니다. 키가 든 파일은 root 만 읽게 둡니다(`chmod 600`). 컨트롤 플레인 노드가 여럿이면 노드마다 합니다.

### kubeadm

kube-apiserver 는 정적 Pod 입니다. kubelet 이 `/etc/kubernetes/manifests/kube-apiserver.yaml` 을 지켜보다가, 파일이 바뀌면 API 서버를 다시 띄웁니다. 그동안 그 노드의 API 서버가 잠깐(보통 1분 안) 응답하지 않습니다.

1. 두 파일을 노드에 둡니다.
   ```sh
   sudo mkdir -p /etc/kubernetes/audit
   sudo cp policy.yaml /etc/kubernetes/audit/kubescope-policy.yaml
   sudo cp webhook.kubeconfig /etc/kubernetes/audit/kubescope-webhook.kubeconfig
   sudo chmod 600 /etc/kubernetes/audit/kubescope-webhook.kubeconfig
   ```
2. 매니페스트를 고치기 전에 백업을 매니페스트 폴더 밖에 둡니다. 폴더 안에 두면 kubelet 이 그것도 Pod 로 띄웁니다.
   ```sh
   sudo cp /etc/kubernetes/manifests/kube-apiserver.yaml /root/kube-apiserver.yaml.bak
   ```
3. `kube-apiserver.yaml` 에 세 곳을 더합니다.
   ```yaml
   spec:
     containers:
       - command:
           - kube-apiserver
           # … 원래 인자 …
           - --audit-policy-file=/etc/kubernetes/audit/kubescope-policy.yaml
           - --audit-webhook-config-file=/etc/kubernetes/audit/kubescope-webhook.kubeconfig
           - --audit-webhook-batch-max-wait=5s
           - --audit-webhook-batch-max-size=100
         volumeMounts:
           # … 원래 마운트 …
           - { name: kubescope-audit, mountPath: /etc/kubernetes/audit, readOnly: true }
     volumes:
       # … 원래 볼륨 …
       - name: kubescope-audit
         hostPath: { path: /etc/kubernetes/audit, type: DirectoryOrCreate }
   ```
4. API 서버가 다시 뜨는지 봅니다. 뜨지 않으면 백업으로 되돌립니다.
   ```sh
   kubectl -n kube-system get pod -l component=kube-apiserver -w
   ```

`kubeadm upgrade` 는 이 매니페스트를 다시 만듭니다. 업그레이드 뒤에도 남기려면 `kubeadm-config` 의 `apiServer.extraArgs` 와 `extraVolumes` 에 같은 내용을 넣어 둡니다.

### k3s

`/etc/rancher/k3s/config.yaml` 의 `kube-apiserver-arg` 에 같은 네 인자를 넣고 `systemctl restart k3s` 를 실행합니다. 파일 경로는 노드의 실제 경로를 그대로 씁니다(정적 Pod 가 아니라 마운트가 없습니다).

### 관리형 클러스터

EKS, GKE, AKS 는 API 서버 인자를 바꿀 수 없습니다. 감사 로그가 클라우드 로그(CloudWatch, Cloud Logging, Azure Monitor)로 가며, 거기서 읽는 것은 아직 지원하지 않습니다.

## 확인

연결한 뒤 아무 Deployment 에 `kubectl annotate` 가 아닌 변경(예: `kubectl scale --replicas`)을 해 봅니다. 그 리소스에 장애가 나면 원인이 된 변경에 사람과 명령이 나옵니다. 받은 수는 backend 로그에서 볼 수 있고, 저장하지 못하면 `API 서버 감사 기록 저장 실패` 가 찍힙니다.

- 웹훅 주소에 닿지 않으면 API 서버 로그에 `Error in audit plugin 'webhook'` 이 찍힙니다.
- 감사 로그를 보내지 못해도 API 서버의 요청 처리는 막히지 않습니다. 웹훅은 배치로 따로 보냅니다.
