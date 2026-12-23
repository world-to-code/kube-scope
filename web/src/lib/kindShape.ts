import type { Kind } from "../api/types";
import { LENSES, lensKind, lensOf } from "./lens";

/**
 * 종류별 외곽선. 글자를 읽지 않아도 구분되게 종류마다 윤곽이 다르고, 가까운 종류는 같은 바탕을 나눠 쓴다
 * (워크로드는 컨테이너 상자, Job 계열은 깃발, 네트워크는 화살, 구성은 접은 문서, 저장소는 누운 원통).
 * 바탕에서 바꾸는 한 군데는 그 종류의 아이콘에서 가져온다. 색은 상태에만 쓴다.
 */
export interface KindShape {
  /** 채우고 테두리를 그리는 본체 */
  body: string;
  /** 본체를 점선으로 그린다 (Class 종류, Namespace) */
  dashed?: boolean;
  /** 본체 뒤에 겹쳐 보이는 장 (여러 개를 거느리는 종류) */
  back: string[];
  /** 본체 위에 테두리만 그리는 선 */
  lines: string[];
  /** 본체 위에 점선으로 그리는 선 */
  dashes?: string[];
  /** 본체 위에 테두리 색으로 채우는 작은 면 */
  fills?: string[];
  /** 글자가 윤곽에 닿지 않게 비울 왼쪽/오른쪽 폭 */
  padL: number;
  padR: number;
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

/** w×h 안에 들어가는 윤곽. 그래프 노드와 재연 장면이 같은 함수를 쓴다. */
export function kindShape(kind: Kind, w: number, h: number): KindShape {
  const p = h > 30 ? 2 : 1; // 테두리가 잘리지 않게 두는 여백
  const l = p;
  const t = p;
  const r = w - p;
  const b = h - p;
  const mid = h / 2;
  const H = b - t;
  const R = Math.min(10, h * 0.16); // 모서리 반지름
  const c = Math.min(H * 0.32, 20); // 뾰족하거나 접힌 모서리의 크기
  const s = Math.max(2, h * 0.09); // 겹친 장의 간격
  const shape = (body: string, padL: number, padR: number, more: Partial<KindShape> = {}): KindShape => ({ body, back: [], lines: [], padL, padR, ...more });
  const card = (x0: number, y0: number, x1: number, y1: number, rr = R) => roundRect(x0, y0, x1 - x0, y1 - y0, rr);
  // 컨테이너 상자의 양 끝 문살 (Pod 와 그것을 거느리는 종류)
  const ribs = (x0: number, y0: number, x1: number, y1: number) => {
    const m = Math.max(3, (y1 - y0) * 0.2);
    const d = Math.min(9, (x1 - x0) * 0.04);
    const g = Math.max(2, d * 0.5);
    return [`M${x0 + d} ${y0 + m}V${y1 - m}`, `M${x0 + d + g} ${y0 + m}V${y1 - m}`, `M${x1 - d} ${y0 + m}V${y1 - m}`, `M${x1 - d - g} ${y0 + m}V${y1 - m}`];
  };
  // 깃발: 왼쪽은 둥근 모서리, 오른쪽은 제비 꼬리
  const flag = (left: "round" | "clock") => {
    const head = left === "clock" ? `M${l + H / 2} ${t}` : `M${l + R} ${t}`;
    const tail = `H${r}L${r - c} ${mid}L${r} ${b}`;
    const back = left === "clock" ? `H${l + H / 2}A${H / 2} ${H / 2} 0 0 1 ${l + H / 2} ${t}Z` : `H${l + R}A${R} ${R} 0 0 1 ${l} ${b - R}V${t + R}A${R} ${R} 0 0 1 ${l + R} ${t}Z`;
    return head + tail + back;
  };
  // 누운 원통 (저장소)
  const e = Math.min(12, h * 0.17);
  const cylinder = (x1: number) => `M${l + e} ${t}H${x1 - e}A${e} ${H / 2} 0 0 1 ${x1 - e} ${b}H${l + e}A${e} ${H / 2} 0 0 1 ${l + e} ${t}Z`;
  const face = `M${l + e} ${t}A${e} ${H / 2} 0 0 1 ${l + e} ${b}`;
  // 접은 문서 (구성)
  const docTop = `M${l + R} ${t}H${r - c}L${r} ${t + c}V${b - R}A${R} ${R} 0 0 1 ${r - R} ${b}H${l + R}A${R} ${R} 0 0 1 ${l} ${b - R}V${t + R}A${R} ${R} 0 0 1 ${l + R} ${t}Z`;
  const foldTop = `M${r - c} ${t}V${t + c}H${r}`;
  // 화살 (네트워크): 왼쪽이 파이고 오른쪽이 뾰족하거나 둥글다
  const notchL = (right: string) => `M${l} ${t}${right}H${l}L${l + c * 0.7} ${mid}Z`;

  const lensOutline = (name: "split" | "exit"): KindShape => {
    const q = H / 4;
    return name === "split"
      ? shape(poly([l, t], [r - c, t], [r, t + q], [r - c, mid], [r, b - q], [r - c, b], [l, b]), 14, c + 6) // 오른쪽이 두 갈래로 나뉘는 판 (판별 나눔)
      : shape(poly([l + c, t], [r - c, t], [r, mid], [r - c, b], [l, b]), c + 4, c + 6); // 기울어 들어와 밖으로 뾰족한 판 (바깥 주소)
  };
  const lens = lensOf(kind);
  if (lens) {
    // 생태계 종류(렌즈)는 표의 shape 윤곽을 빌리고, 왼쪽 위 모서리에 짧은 사선을 몇 번째인지만큼 긋는다.
    const base = lens.shape === "split" || lens.shape === "exit" ? lensOutline(lens.shape) : kindShape(lens.shape as Kind, w, h);
    const gap = Math.max(2, h * 0.07);
    const ticks = Array.from({ length: LENS_RANK.get(kind) ?? 1 }, (_, i) => {
      const k = Math.max(1, c * 0.75 - i * gap);
      return `M${l + 2} ${t + k + 2}L${l + k + 2} ${t + 2}`;
    });
    return { ...base, lines: [...base.lines, ...ticks] };
  }

  // Secret, Role, NetworkPolicy 같은 종류는 렌즈나 이벤트 대상으로 들어온다
  switch (kind as string) {
    // 워크로드: 컨테이너 상자
    case "Pod":
      return shape(card(l, t, r, b), 16, 16, { lines: ribs(l, t, r, b) });
    case "ReplicaSet":
      return shape(card(l, t + s, r - s, b), 16, 16 + s, {
        back: [card(l + s, t, r, b - s)],
        lines: ribs(l, t + s, r - s, b),
      });
    case "Deployment":
      return shape(card(l, t + 2 * s, r - 2 * s, b), 16, 16 + 2 * s, {
        back: [card(l + 2 * s, t, r, b - 2 * s), card(l + s, t + s, r - s, b - s)],
        lines: ribs(l, t + 2 * s, r - 2 * s, b),
      });
    case "StatefulSet": {
      const x = l + Math.min(26, w * 0.1); // 순서가 있는 칸 셋
      return shape(card(l, t, r, b), x - l + 8, 16, {
        lines: [`M${x} ${t}V${b}`, `M${l} ${t + H / 3}H${x}`, `M${l} ${t + (2 * H) / 3}H${x}`, ...ribs(x - 9, t, r, b).slice(2)],
      });
    }
    case "DaemonSet": {
      const foot = Math.max(3, h * 0.1); // 노드마다 하나씩 놓인 발
      const fw = Math.min(16, w * 0.07);
      const xs = [0.18, 0.4, 0.62, 0.84].map((f) => l + (r - l) * f - fw / 2);
      return shape(card(l, t, r, b - foot - 1), 16, 16, {
        lines: [...ribs(l, t, r, b - foot - 1), ...xs.map((x) => card(x, b - foot, x + fw, b, 1.5))],
      });
    }
    case "Job": // 끝나면 멈추는 깃발
      return shape(flag("round"), 14, c + 6);
    case "CronJob": // 왼쪽이 시계처럼 둥근 깃발
      return shape(flag("clock"), H * 0.3 + 6, c + 6);
    case "Workflow": {
      // 깃발에 단계 눈금
      const k = Math.max(3, h * 0.12);
      return shape(flag("round"), 14, c + 6, {
        lines: [0.34, 0.6].flatMap((f) => [`M${l + (r - l) * f} ${t}V${t + k}`, `M${l + (r - l) * f} ${b}V${b - k}`]),
      });
    }
    case "InferenceService": {
      // 상자에 반짝이는 별
      const x = r - 14;
      const y = t + Math.min(12, H * 0.3);
      const q = Math.min(7, H * 0.16);
      return shape(card(l, t, r, b), 14, 22, {
        lines: [
          `M${x} ${y - q}L${x + q * 0.35} ${y - q * 0.35}L${x + q} ${y}L${x + q * 0.35} ${y + q * 0.35}L${x} ${y + q}L${x - q * 0.35} ${y + q * 0.35}L${x - q} ${y}L${x - q * 0.35} ${y - q * 0.35}Z`,
        ],
      });
    }

    // 네트워크: 화살
    case "Service": {
      // 오른쪽이 갈래로 나뉨 (Pod 여럿으로 나눠 보냄)
      const k = Math.min(10, w * 0.04);
      return shape(
        `M${l + R} ${t}H${r - k}L${r} ${t + H * 0.27}L${r - k * 0.7} ${mid}L${r} ${b - H * 0.27}L${r - k} ${b}H${l + R}A${R} ${R} 0 0 1 ${l} ${b - R}V${t + R}A${R} ${R} 0 0 1 ${l + R} ${t}Z`,
        14,
        k + 8,
      );
    }
    case "Ingress":
    case "IngressClass": // 밖에서 들어오는 쪽이 파인 판
      return shape(notchL(`H${r - R}A${R} ${R} 0 0 1 ${r} ${t + R}V${b - R}A${R} ${R} 0 0 1 ${r - R} ${b}`), c * 0.7 + 6, 14, { dashed: kind === "IngressClass" });
    case "Gateway":
    case "GatewayClass": {
      // 위가 둥근 문
      const a = Math.min(H / 2, 22);
      return shape(`M${l} ${b}V${t + a}A${a} ${a} 0 0 1 ${l + a} ${t}H${r - a}A${a} ${a} 0 0 1 ${r} ${t + a}V${b}Z`, 14, 14, { dashed: kind === "GatewayClass" });
    }
    case "HTTPRoute": // 들어와 지나가는 길
      return shape(notchL(`H${r - c * 0.7}L${r} ${mid}L${r - c * 0.7} ${b}`), c * 0.7 + 6, c * 0.7 + 6);
    case "GRPCRoute": // 같은 길에 오가는 줄 하나 더
      return shape(notchL(`H${r - c * 0.7}L${r} ${mid}L${r - c * 0.7} ${b}`), c * 0.7 + 12, c * 0.7 + 6, {
        lines: [`M${l + 7} ${t + 4}L${l + c * 0.7 + 7} ${mid}L${l + 7} ${b - 4}`],
      });
    case "Endpoints":
    case "EndpointSlice": {
      // 주소를 가리키는 핀: 왼쪽 아래에 꼬리
      const k = Math.max(5, h * 0.13);
      const y1 = b - k;
      const body = `M${l + R} ${t}H${r - R}A${R} ${R} 0 0 1 ${r} ${t + R}V${y1 - R}A${R} ${R} 0 0 1 ${r - R} ${y1}H${l + 40}L${l + 26} ${b}L${l + 24} ${y1}H${l + R}A${R} ${R} 0 0 1 ${l} ${y1 - R}V${t + R}A${R} ${R} 0 0 1 ${l + R} ${t}Z`;
      return shape(body, 14, kind === "EndpointSlice" ? 40 : 14, kind === "EndpointSlice" ? { dashes: [`M${r - 30} ${t + 5}V${y1 - 5}`] } : {});
    }
    case "NetworkPolicy": {
      // 왼쪽에 벽돌을 쌓은 판
      const x = l + Math.min(30, w * 0.12);
      const y1 = t + H / 3;
      const y2 = t + (2 * H) / 3;
      const m = (l + x) / 2;
      return shape(card(l, t, r, b), x - l + 8, 14, {
        lines: [`M${x} ${t}V${b}`, `M${l} ${y1}H${x}`, `M${l} ${y2}H${x}`, `M${m} ${t}V${y1}`, `M${(l + m) / 2 + 2} ${y1}V${y2}`, `M${(m + x) / 2 - 2} ${y1}V${y2}`, `M${m} ${y2}V${b}`],
      });
    }

    // 구성: 접은 문서
    case "ConfigMap":
      return shape(docTop, 14, c + 6, { lines: [foldTop] });
    case "Secret": // 접힌 곳을 봉인한 문서
      return shape(docTop, 14, c + 6, {
        lines: [foldTop],
        fills: [poly([r - c, t], [r, t + c], [r - c, t + c])],
      });
    case "Certificate": // 아래 귀퉁이를 접은 증서
      return shape(`M${l + R} ${t}H${r - R}A${R} ${R} 0 0 1 ${r} ${t + R}V${b - c}L${r - c} ${b}H${l + R}A${R} ${R} 0 0 1 ${l} ${b - R}V${t + R}A${R} ${R} 0 0 1 ${l + R} ${t}Z`, 14, c + 6, {
        lines: [`M${r} ${b - c}H${r - c}V${b}`],
      });
    case "ServiceAccount": {
      // 사진 칸이 있는 신분증 (상태 아이콘이 사진 자리에 든다)
      const x = r - Math.min(40, w * 0.16);
      return shape(card(l, t, r, b), 14, r - x + 8, {
        lines: [`M${x} ${t + 6}V${b - 6}`, roundRect((x + r) / 2 - 4, mid - 9, 8, 8, 4), `M${(x + r) / 2 - 8} ${mid + 9}a8 7 0 0 1 16 0`],
      });
    }
    case "Role": // 구멍 뚫린 꼬리표
      return shape(`M${l + c} ${t}H${r - R}A${R} ${R} 0 0 1 ${r} ${t + R}V${b - R}A${R} ${R} 0 0 1 ${r - R} ${b}H${l + c}L${l} ${mid}Z`, c + 8, 14, {
        lines: [roundRect(l + c * 0.55 - 2.5, mid - 2.5, 5, 5, 2.5)],
      });

    // 정책: 상자에 한 가지 표시
    case "HorizontalPodAutoscaler": {
      // 양쪽으로 늘어나는 화살
      const k = Math.min(7, H * 0.18);
      return shape(card(l, t, r, b), 18, 18, {
        lines: [`M${l + 6 + k} ${mid - k}L${l + 6} ${mid}L${l + 6 + k} ${mid + k}`, `M${r - 6 - k} ${mid - k}L${r - 6} ${mid}L${r - 6 - k} ${mid + k}`],
      });
    }
    case "PodDisruptionBudget": {
      // 아래 모서리가 크게 둥근 방패
      const k = Math.min(H * 0.45, 26);
      return shape(
        `M${l + R} ${t}H${r - R}A${R} ${R} 0 0 1 ${r} ${t + R}V${b - k}Q${r} ${b} ${r - k * 1.4} ${b}H${l + k * 1.4}Q${l} ${b} ${l} ${b - k}V${t + R}A${R} ${R} 0 0 1 ${l + R} ${t}Z`,
        16,
        16,
      );
    }
    case "ResourceQuota": {
      // 바닥에 얼마나 찼는지 보이는 막대
      const k = Math.max(4, h * 0.11);
      const x = l + (r - l) * 0.62;
      return shape(card(l, t, r, b), 14, 14, {
        lines: [`M${l} ${b - k}H${r}`],
        fills: [`M${l} ${b - k}H${x}V${b}H${l + R}A${R} ${R} 0 0 1 ${l} ${b - R}Z`],
      });
    }
    case "LimitRange": {
      // 양 끝을 막은 괄호
      const k = Math.max(4, H * 0.2);
      return shape(card(l, t, r, b), 18, 18, {
        lines: [`M${l + 11} ${t + k}H${l + 6}V${b - k}H${l + 11}`, `M${r - 11} ${t + k}H${r - 6}V${b - k}H${r - 11}`],
      });
    }
    case "PriorityClass": // 위가 좁은 단상
      return shape(`M${l + c * 0.6} ${t}H${r - c * 0.6}L${r} ${b}H${l}Z`, c * 0.6 + 8, c * 0.6 + 8);

    // 저장소: 누운 원통
    case "PersistentVolume":
    case "StorageClass":
      return shape(cylinder(r), 2 * e + 6, e + 8, {
        lines: [face],
        dashed: kind === "StorageClass",
      });
    case "PersistentVolumeClaim": // 원통 교환권: 끝에 절취선
      return shape(cylinder(r), 2 * e + 6, 40, {
        lines: [face],
        dashes: [`M${r - 30} ${t + 4}V${b - 4}`],
      });
    case "VolumeAttachment": {
      // 원통에 꽂힌 플러그
      const x1 = r - 22;
      return shape(cylinder(x1), 2 * e + 6, 30, {
        lines: [face, `M${x1} ${mid}H${r - 8}`, roundRect(r - 8, mid - 8, 8, 16, 2)],
      });
    }

    // 클러스터
    case "Node": // 서버 앞판: 윗단과 불빛
      return shape(card(l, t, r, b), 14, 22, {
        lines: [`M${l} ${t + Math.min(9, H * 0.15)}H${r}`],
        fills: [roundRect(r - 14, t + Math.min(9, H * 0.15) / 2 - 1.5, 3, 3, 1.5), roundRect(r - 22, t + Math.min(9, H * 0.15) / 2 - 1.5, 3, 3, 1.5)],
      });
    case "Namespace": // 점선으로 둘러친 영역
      return shape(card(l, t, r, b, Math.min(14, h * 0.22)), 14, 14, {
        dashed: true,
      });
    case "Cluster": {
      // 세워 놓은 원통 (데이터베이스 클러스터): 누운 원통인 저장소와 갈린다
      const ry = Math.max(2, h * 0.12);
      const rx = (r - l) / 2;
      return shape(`M${l} ${t + ry}A${rx} ${ry} 0 0 1 ${r} ${t + ry}V${b - ry}A${rx} ${ry} 0 0 1 ${l} ${b - ry}Z`, 14, 14, { lines: [`M${l} ${t + ry}A${rx} ${ry} 0 0 0 ${r} ${t + ry}`] });
    }
    case "Application": {
      // 탭이 달린 폴더
      const k = Math.min(8, H * 0.14);
      return shape(
        `M${l} ${b - R}V${t + k + R}A${R} ${R} 0 0 1 ${l + R} ${t + k}H${l + 40}L${l + 48} ${t}H${r - R}A${R} ${R} 0 0 1 ${r} ${t + R}V${b - R}A${R} ${R} 0 0 1 ${r - R} ${b}H${l + R}A${R} ${R} 0 0 1 ${l} ${b - R}Z`,
        14,
        14,
      );
    }
    default: {
      // 모르는 종류(설치한 확장)는 오른쪽에 끼우는 혹이 달린 조각
      const k = Math.min(7, H * 0.16);
      const x = r - k;
      return shape(
        `M${l + R} ${t}H${x - R}A${R} ${R} 0 0 1 ${x} ${t + R}V${mid - k}A${k} ${k} 0 0 1 ${x} ${mid + k}V${b - R}A${R} ${R} 0 0 1 ${x - R} ${b}H${l + R}A${R} ${R} 0 0 1 ${l} ${b - R}V${t + R}A${R} ${R} 0 0 1 ${l + R} ${t}Z`,
        14,
        k + 14,
      );
    }
  }
}
