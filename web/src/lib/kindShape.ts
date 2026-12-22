import type { Kind } from "../api/types";
import { LENSES, lensKind, lensOf } from "./lens";

/** 종류별 외곽선. 글자를 읽지 않아도 구분되게 종류마다 윤곽이 다르다 (색은 상태에만 쓴다). */
export interface KindShape {
  /** 채우고 테두리를 그리는 본체 */
  body: string;
  /** 본체 뒤에 겹쳐 보이는 장 (여러 개를 거느리는 종류) */
  back: string[];
  /** 본체 위에 테두리만 그리는 선 */
  lines: string[];
  /** 글자가 윤곽에 닿지 않게 비울 왼쪽/오른쪽 폭 */
  padX: number;
}

const poly = (...pts: ReadonlyArray<readonly [number, number]>) => `M${pts.map(([x, y]) => `${x} ${y}`).join("L")}Z`;

function roundRect(x: number, y: number, w: number, h: number, r: number): string {
  return `M${x + r} ${y}H${x + w - r}A${r} ${r} 0 0 1 ${x + w} ${y + r}V${y + h - r}A${r} ${r} 0 0 1 ${x + w - r} ${y + h}H${x + r}A${r} ${r} 0 0 1 ${x} ${y + h - r}V${y + r}A${r} ${r} 0 0 1 ${x + r} ${y}Z`;
}

/** 같은 윤곽을 빌린 렌즈 중 몇 번째인지 (표의 순서). 표시 줄의 개수가 된다. */
const LENS_RANK = new Map<string, number>();
{
  const seen = new Map<string, number>();
  for (const l of LENSES) {
    const n = (seen.get(l.shape) ?? 0) + 1;
    seen.set(l.shape, n);
    LENS_RANK.set(lensKind(l), n);
  }
}

/** w×h 안에 들어가는 윤곽. 작은 배지와 그래프의 큰 노드가 같은 함수를 쓴다. */
export function kindShape(kind: Kind, w: number, h: number): KindShape {
  const p = h > 30 ? 2 : 1; // 테두리가 잘리지 않게 두는 여백
  const l = p;
  const t = p;
  const r = w - p;
  const b = h - p;
  const mid = h / 2;
  const half = (h - 2 * p) / 2;
  const cut = Math.min(h * 0.28, 18); // 뾰족하거나 잘린 모서리의 크기
  const step = Math.max(2, h * 0.08); // 겹친 장의 간격
  const round = Math.min(8, h * 0.18);
  const shape = (body: string, padX: number, back: string[] = [], lines: string[] = []): KindShape => ({ body, back, lines, padX });

  const lensOutline = (name: "split" | "exit"): KindShape => {
    const q = (b - t) / 4;
    return name === "split"
      ? shape(poly([l, t], [r - cut, t], [r, t + q], [r - cut, mid], [r, b - q], [r - cut, b], [l, b]), 14) // 오른쪽이 두 갈래로 나뉘는 판 (판별 나눔)
      : shape(poly([l + cut, t], [r - cut, t], [r, mid], [r - cut, b], [l, b]), cut + 4); // 기울어 들어와 밖으로 뾰족한 판 (바깥 주소)
  };
  const lens = lensOf(kind);
  if (lens) {
    // 생태계 종류(렌즈)는 표의 shape 윤곽을 빌리고, 왼쪽 위 모서리에 짧은 사선을 몇 번째인지만큼 긋는다.
    const base = lens.shape === "split" || lens.shape === "exit" ? lensOutline(lens.shape) : kindShape(lens.shape as Kind, w, h);
    const gap = Math.max(2, h * 0.07);
    const ticks = Array.from({ length: LENS_RANK.get(kind) ?? 1 }, (_, i) => {
      const c = Math.max(1, cut * 0.9 - i * gap);
      return `M${l} ${t + c}L${l + c} ${t}`;
    });
    return { ...base, lines: [...base.lines, ...ticks] };
  }

  switch (kind) {
    case "Pod": // 알약
      return shape(roundRect(l, t, r - l, b - t, half), cut);
    case "Deployment": // 카드 세 장
      return shape(roundRect(l, t + 2 * step, r - l - 2 * step, b - t - 2 * step, round), 12, [
        roundRect(l + 2 * step, t, r - l - 2 * step, b - t - 2 * step, round),
        roundRect(l + step, t + step, r - l - 2 * step, b - t - 2 * step, round),
      ]);
    case "ReplicaSet": // 카드 두 장
      return shape(roundRect(l, t + step, r - l - step, b - t - step, round), 12, [roundRect(l + step, t, r - l - step, b - t - step, round)]);
    case "StatefulSet": // 네 모서리를 자른 판
      return shape(poly([l + cut, t], [r - cut, t], [r, t + cut], [r, b - cut], [r - cut, b], [l + cut, b], [l, b - cut], [l, t + cut]), 14);
    case "DaemonSet": // 양 끝이 뾰족한 육각형
      return shape(poly([l + cut, t], [r - cut, t], [r, mid], [r - cut, b], [l + cut, b], [l, mid]), cut + 4);
    case "Job": // 오른쪽을 가리키는 표지
      return shape(poly([l, t], [r - cut, t], [r, mid], [r - cut, b], [l, b]), 14);
    case "CronJob": // 표지가 이어지는 모양 (되풀이)
      return shape(poly([l, t], [r - cut, t], [r, mid], [r - cut, b], [l, b], [l + cut, mid]), cut + 6);
    case "Service": // 평행사변형
      return shape(poly([l + cut, t], [r, t], [r - cut, b], [l, b]), cut + 4);
    case "Ingress": // 들어오는 쪽이 파인 판
      return shape(poly([l, t], [r, t], [r, b], [l, b], [l + cut, mid]), cut + 6);
    case "Endpoints": // 왼쪽은 평평하고 오른쪽이 둥글다
      return shape(`M${l} ${t}H${r - half}A${half} ${half} 0 0 1 ${r - half} ${b}H${l}Z`, 14);
    case "EndpointSlice": {
      const x = l + Math.max(3, h * 0.12); // Endpoints 와 같은 윤곽에 조각을 나타내는 세로줄
      return shape(`M${l} ${t}H${r - half}A${half} ${half} 0 0 1 ${r - half} ${b}H${l}Z`, 18, [], [`M${x} ${t}V${b}`]);
    }
    case "ConfigMap": // 귀퉁이를 접은 문서
      return shape(poly([l, t], [r - cut, t], [r, t + cut], [r, b], [l, b]), 14, [], [`M${r - cut} ${t}V${t + cut}H${r}`]);
    case "PersistentVolumeClaim":
    case "PersistentVolume": {
      // 옆으로 누운 원통. 요청(PVC)은 뚜껑이 없고, 실제 볼륨(PV)은 뚜껑이 있다.
      const rx = Math.max(2, h * 0.12);
      const ry = half;
      const body = `M${l + rx} ${t}H${r - rx}A${rx} ${ry} 0 0 1 ${r - rx} ${b}H${l + rx}A${rx} ${ry} 0 0 1 ${l + rx} ${t}Z`;
      return shape(body, 2 * rx + 8, [], kind === "PersistentVolume" ? [`M${r - rx} ${t}A${rx} ${ry} 0 0 0 ${r - rx} ${b}`] : []);
    }
    case "Application": {
      const tab = Math.min(w * 0.34, 72); // 폴더
      return shape(poly([l, t], [l + tab, t], [l + tab + step, t + 2 * step], [r, t + 2 * step], [r, b], [l, b]), 14);
    }
    case "HorizontalPodAutoscaler": // 위아래로 늘어나는 것을 나타내는 가로줄 두 개
      return shape(roundRect(l, t, r - l, b - t, round), 14, [], [`M${l} ${t + 2 * step}H${r}`, `M${l} ${b - 2 * step}H${r}`]);
    case "Gateway": // 들어오는 문: 위가 둥근 아치
      return shape(`M${l} ${b}V${t + half}A${half} ${half} 0 0 1 ${l + half} ${t}H${r - half}A${half} ${half} 0 0 1 ${r} ${t + half}V${b}Z`, 16);
    case "HTTPRoute": // 양쪽이 파여 이어지는 길
      return shape(poly([l, t], [r - cut, t], [r, mid], [r - cut, b], [l, b], [l + cut / 2, mid]), cut + 4, [], [`M${r - 2 * cut} ${t}L${r - cut} ${mid}L${r - 2 * cut} ${b}`]);
    case "ServiceAccount": // 왼쪽에 사진 칸이 있는 신분증
      return shape(roundRect(l, t, r - l, b - t, round), h * 0.4 + 6, [], [`M${l + h * 0.4} ${t}V${b}`]);
    case "Namespace": // 점선 대신 안쪽에 테두리가 하나 더 있는 영역
      return shape(roundRect(l, t, r - l, b - t, round), 14, [], [roundRect(l + step, t + step, r - l - 2 * step, b - t - 2 * step, round / 2)]);
    case "PodDisruptionBudget": // 아래가 좁아지는 방패
      return shape(poly([l, t], [r, t], [r, b - cut], [r - cut, b], [l + cut, b], [l, b - cut]), 14);
    case "ResourceQuota": // 아래쪽에 채워지는 눈금
      return shape(roundRect(l, t, r - l, b - t, round), 14, [], [`M${l} ${b - 2 * step}H${r}`]);
    case "LimitRange": // 양쪽 끝을 막은 범위
      return shape(poly([l, t], [r, t], [r, b], [l, b]), 2 * step + 10, [], [`M${l + 2 * step} ${t}V${b}`, `M${r - 2 * step} ${t}V${b}`]);
    case "PriorityClass": // 위가 좁은 단
      return shape(poly([l + cut, t], [r - cut, t], [r, b], [l, b]), cut + 4);
    case "StorageClass": // 왼쪽이 둥글고 오른쪽이 평평한 판
      return shape(`M${r} ${t}H${l + half}A${half} ${half} 0 0 0 ${l + half} ${b}H${r}Z`, cut);
    case "VolumeAttachment": // 오른쪽이 파여 끼워지는 판
      return shape(poly([l, t], [r, t], [r - cut, mid], [r, b], [l, b]), cut + 6);
    case "IngressClass": // Ingress 윤곽에 분류를 나타내는 세로줄
      return shape(poly([l, t], [r, t], [r, b], [l, b], [l + cut, mid]), cut + 6, [], [`M${r - 2 * step} ${t}V${b}`]);
    case "GatewayClass": // Gateway 윤곽에 바닥줄
      return shape(`M${l} ${b}V${t + half}A${half} ${half} 0 0 1 ${l + half} ${t}H${r - half}A${half} ${half} 0 0 1 ${r} ${t + half}V${b}Z`, 16, [], [`M${l} ${b - 2 * step}H${r}`]);
    case "GRPCRoute": // HTTPRoute 윤곽에 왼쪽 세로줄
      return shape(poly([l, t], [r - cut, t], [r, mid], [r - cut, b], [l, b], [l + cut / 2, mid]), cut + 8, [], [`M${l + cut} ${t}V${b}`]);
    case "Cluster": {
      const ry = Math.max(2, h * 0.12); // 세워 놓은 원통 (데이터베이스)
      const rx = (r - l) / 2;
      return shape(`M${l} ${t + ry}A${rx} ${ry} 0 0 1 ${r} ${t + ry}V${b - ry}A${rx} ${ry} 0 0 1 ${l} ${b - ry}Z`, 14, [], [`M${l} ${t + ry}A${rx} ${ry} 0 0 0 ${r} ${t + ry}`]);
    }
    case "InferenceService": // Service 와 반대로 기운 평행사변형
      return shape(poly([l, t], [r - cut, t], [r, b], [l + cut, b]), cut + 4);
    case "Certificate": // 아래 귀퉁이를 접은 문서
      return shape(poly([l, t], [r, t], [r, b - cut], [r - cut, b], [l, b]), 14, [], [`M${r} ${b - cut}H${r - cut}V${b}`]);
    case "Workflow": // Job 윤곽에 단계를 나타내는 꺾인 줄
      return shape(poly([l, t], [r - cut, t], [r, mid], [r - cut, b], [l, b]), cut + 10, [], [`M${r - 2 * cut} ${t}L${r - cut} ${mid}L${r - 2 * cut} ${b}`]);
    case "Node":
    default: // Node 는 Pod 를 담는 상자. 모르는 종류도 네모로 그린다.
      return shape(poly([l, t], [r, t], [r, b], [l, b]), 14, [], kind === "Node" ? [`M${l} ${t + h * 0.26}H${r}`] : []);
  }
}
