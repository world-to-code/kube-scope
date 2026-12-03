import type { PodMessage, QuarantineStory, ResourceRef, SecurityEvent } from "../../api/types";
import { parseTime } from "../../lib/time";

export type Tone = "attempt" | "blocked" | "alert" | "jail" | "pod" | "bot" | "done";

/** 경과의 한 줄. */
export interface Entry {
  key: string;
  at: number;
  until?: number;
  tone: Tone;
  title: string;
  /** 명령줄 같은 원문 (고정폭으로 보인다) */
  code?: string;
  detail?: string;
  link?: { label: string; to: string };
  ref?: ResourceRef;
}

const ACTION: Record<string, { text: string; tone: Tone }> = {
  SIGKILL: { text: "Tetragon 이 실행을 막았습니다 (프로세스 종료)", tone: "blocked" },
  OVERRIDE: { text: "Tetragon 이 그 호출을 거부했습니다 (권한 없음으로 실패)", tone: "blocked" },
  POST: { text: "Tetragon 이 기록했습니다 (막지는 않음)", tone: "attempt" },
  EXEC: { text: "명령이 실행됐습니다", tone: "attempt" },
};

const base = (s: string) => (s.split(" ")[0] ?? "").split("/").pop() ?? "";

/** 부모가 컨테이너 런타임이면 컨테이너 밖(kubectl exec 등)에서 들어온 실행이다. */
const fromOutside = (parent: string) => /containerd-shim|runc|conmon|crio/.test(base(parent));

// 알려진 정책 이름의 뜻 (kube-chatops 데모의 Tetragon 정책). 모르는 이름은 그대로 보인다.
const POLICY: Record<string, string> = {
  "webshell-block": "웹 서버가 프로그램 실행",
  "webshell-audit": "웹 서버의 프로그램 실행 기록",
  "webroot-tamper-block": "웹 루트·시스템 경로에 쓰기",
  "dropper-block": "임시 경로·웹 루트에 내려받은 파일 실행",
  "privesc-block": "권한 상승 도구(su·sudo 등) 실행이나 setuid 설정",
};

export function policyText(policies: readonly string[] | null): string {
  return (policies ?? []).map((p) => (POLICY[p] ? `${p} (${POLICY[p]})` : p)).join(", ");
}

/** 같은 명령을 잇달아 막은 것은 한 줄로 (몇 번, 처음~마지막). */
export function groupAttempts(events: readonly SecurityEvent[]): { first: SecurityEvent; count: number; from: number; to: number }[] {
  const out: { first: SecurityEvent; count: number; from: number; to: number }[] = [];
  for (const e of events) {
    const at = parseTime(e.at) ?? 0;
    const last = out[out.length - 1];
    if (last && last.first.process === e.process && last.first.action === e.action && last.first.parent === e.parent && last.first.target === e.target && (last.first.policies ?? []).join() === (e.policies ?? []).join()) {
      last.count += 1;
      last.to = at;
      continue;
    }
    out.push({ first: e, count: 1, from: at, to: at });
  }
  return out;
}

const firstLines = (s: string, n: number) => s.split("\n").filter((l) => l.trim()).slice(0, n).join("\n");

/** 경과: 파드의 생성·격리·교체·삭제, Tetragon 이 잡은 실행 시도, 알림과 챗봇 글을 시각 순으로. */
export function buildTimeline(story: QuarantineStory, messages: readonly PodMessage[]): Entry[] {
  const out: Entry[] = [];
  for (const g of groupAttempts(story.security.events)) {
    const a = ACTION[g.first.action] ?? { text: `Tetragon: ${g.first.action || "조치 모름"}`, tone: "attempt" as Tone };
    const who = [fromOutside(g.first.parent) ? "컨테이너 밖에서 들어온 실행 (kubectl exec 등)" : g.first.parent ? `부모 ${g.first.parent}` : "", g.first.container ? `컨테이너 ${g.first.container}` : "", g.first.uid !== null ? `uid ${g.first.uid}` : ""].filter(Boolean).join(" · ");
    out.push({
      key: `s-${g.from}-${g.first.process}`,
      at: g.from,
      until: g.count > 1 ? g.to : undefined,
      tone: a.tone,
      title: `${a.text}${g.first.target && g.first.action !== "EXEC" ? ` · ${base(g.first.target)} 실행 시도` : ""}${g.count > 1 ? ` · ${g.count}번` : ""}`,
      code: g.first.target && g.first.target !== g.first.process.split(" ")[0] ? `${g.first.process} → ${g.first.target}` : g.first.process || g.first.target,
      detail: [policyText(g.first.policies) ? `정책 ${policyText(g.first.policies)}` : "", who].filter(Boolean).join("\n"),
    });
  }
  for (const m of messages) {
    const to = `/channels/${encodeURIComponent(m.channel)}`;
    const at = parseTime(m.startsAt ?? m.createdAt) ?? 0;
    if (m.kind === "alert") {
      out.push({ key: `m-${m.id}`, at, tone: "alert", title: `알림 발생 · ${m.labels?.alertname ?? m.title}`, detail: firstLines(m.body || m.title, 3), link: { label: `${m.channelName || "채널"}에서 보기`, to } });
      const end = parseTime(m.endsAt);
      if (m.status === "resolved" && end !== null) out.push({ key: `m-${m.id}-end`, at: end, tone: "done", title: `알림 해소 · ${m.labels?.alertname ?? m.title}` });
    } else {
      out.push({ key: `m-${m.id}`, at: parseTime(m.createdAt) ?? 0, tone: "bot", title: `챗봇 · ${m.title}`, detail: firstLines(m.body ?? "", 4), link: { label: `${m.channelName || "채널"}에서 전체 보기`, to } });
    }
  }
  const q = story.quarantine;
  for (const l of story.life) {
    const at = parseTime(l.at) ?? 0;
    switch (l.kind) {
      case "created":
        out.push({ key: "l-created", at, tone: "pod", title: "파드가 만들어졌습니다" });
        break;
      case "quarantined":
        out.push({ key: "l-jail", at, tone: "jail", title: "파드를 격리했습니다", detail: `원래 라벨을 모두 떼어 서비스와 ReplicaSet 에서 빠지고, 네트워크 정책이 모든 통신을 막습니다. 파드는 증거로 남겨 둡니다.${q.reason ? `\n근거: ${q.reason}` : ""}` });
        break;
      case "replaced":
        out.push({ key: "l-new", at, tone: "pod", title: `ReplicaSet 이 대신할 새 파드를 띄웠습니다${l.ref ? ` · ${l.ref.name}` : ""}`, ref: l.ref });
        break;
      case "deleted":
        out.push({ key: "l-gone", at, tone: "done", title: "격리된 파드를 지웠습니다" });
        break;
      case "released":
        out.push({ key: "l-free", at, tone: "done", title: "격리가 풀렸습니다 (격리 라벨이 빠짐)" });
        break;
    }
  }
  return out.sort((a, b) => a.at - b.at);
}

/** 한 줄 요약: 무엇을 몇 번 막았고, 언제 알림이 나고, 언제 격리했는지. */
export function summarize(story: QuarantineStory, messages: readonly PodMessage[], clock: (ms: number) => string): string {
  const ev = story.security.events;
  const jailed = story.life.find((l) => l.kind === "quarantined");
  const parts: string[] = [];
  const blocked = ev.filter((e) => e.action === "SIGKILL" || e.action === "OVERRIDE");
  if (blocked.length > 0) {
    const bins = [...new Set(blocked.map((e) => base(e.target || e.process)).filter(Boolean))].slice(0, 3).join(", ");
    parts.push(`${clock(parseTime(blocked[0]?.at) ?? 0)} 부터 ${bins} 실행 ${blocked.length}번을 Tetragon 이 막았고`);
  }
  const alert = messages.find((m) => m.kind === "alert");
  if (alert) parts.push(`${clock(parseTime(alert.startsAt ?? alert.createdAt) ?? 0)} 에 ${alert.labels?.alertname ?? "알림"} 알림이 났으며`);
  if (jailed) parts.push(`${clock(parseTime(jailed.at) ?? 0)} 에 파드를 격리했습니다.`);
  return parts.join(", ");
}
