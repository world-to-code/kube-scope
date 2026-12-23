import { useQuery } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { Link } from "react-router";
import { githubQuery, integrationsQuery } from "../../api/queries";
import type { Integration } from "../../api/types";
import { ErrorState, SkeletonRows } from "../../components/States";
import { useNow } from "../../lib/clock";
import { formatRelative, parseTime } from "../../lib/time";
import { useBot } from "../channels/useBot";

const STATE: Record<Integration["state"], { label: string; tone: string }> = {
  on: { label: "켜짐", tone: "bg-st-healthy-soft text-st-healthy" },
  available: { label: "설치됨 · 꺼짐", tone: "bg-st-degraded-soft text-st-degraded" },
  off: { label: "꺼짐", tone: "bg-raised text-ink-3" },
};

/**
 * 선택 연동: KubeScope 는 쿠버네티스 API 만으로 돌고, 클러스터에 있는 도구는 설치할 때(Helm 값 integrations) 골라 켠다.
 * 여기서는 무엇이 켜졌는지, 설치돼 있지만 꺼진 것은 무엇인지, 켜면 무엇이 더 보이는지 본다. 바꾸는 것은 설치 값이다.
 */
export function Integrations() {
  const q = useQuery(integrationsQuery());
  if (q.isPending) return <SkeletonRows rows={5} height={64} />;
  if (!q.data) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  const items = [...q.data.items].sort((a, b) => order(a) - order(b));
  return (
    <div className="flex flex-col gap-5">
      <section aria-label="늘 되는 것" className="rounded-lg border border-line bg-surface p-4">
        <h2 className="mb-1 text-sm font-bold text-ink">도구 없이 늘 되는 것</h2>
        <p className="mb-2 text-sm text-ink-2">쿠버네티스 API 만으로 보입니다.</p>
        <ul className="flex list-disc flex-col gap-1 pl-5 text-sm text-ink">
          {q.data.builtin.map((b) => (
            <li key={b}>{b}</li>
          ))}
        </ul>
      </section>
      <OutsideLinks />
      <section aria-label="선택 연동" className="flex flex-col gap-2">
        <h2 className="text-sm font-bold text-ink">선택 연동</h2>
        <p className="text-sm text-ink-2">클러스터에 있는 도구를 설치 값(Helm 의 integrations)으로 골라 켭니다. ‘설치됨 · 꺼짐’ 은 클러스터에서 그 도구의 CRD 를 봤지만 KubeScope 에서 켜지 않은 것입니다.</p>
        <ul aria-label="연동 목록" className={GRID}>
          {items.map((i) => {
            const st = STATE[i.state] ?? STATE.off;
            return (
              <li key={i.id} className={CARD}>
                <div className="flex items-start justify-between gap-2">
                  <span className="text-base font-bold text-ink">{i.name}</span>
                  <Pill tone={st.tone}>{st.label}</Pill>
                </div>
                <p className="text-sm text-ink">{i.adds}</p>
                {i.detail ? <p className="font-mono text-xs break-all text-ink-3">{i.detail}</p> : null}
                {i.state !== "on" && i.setup ? (
                  <p className="mt-auto text-xs text-ink-3">
                    켜는 값: <code className="rounded bg-raised px-1 font-mono break-all text-ink-2">{i.setup}</code>
                  </p>
                ) : null}
              </li>
            );
          })}
        </ul>
      </section>
    </div>
  );
}

const order = (i: Integration) => ({ on: 0, available: 1, off: 2 })[i.state] ?? 3;

const TONE = {
  on: "bg-st-healthy-soft text-st-healthy",
  warn: "bg-st-degraded-soft text-st-degraded",
  off: "bg-raised text-ink-3",
} as const;

/** 카드 셋씩: 이름과 상태 알약, 켜면 좋아지는 화면, 연결된 곳, 할 일 */
const GRID = "grid gap-3 sm:grid-cols-2 xl:grid-cols-3";
const CARD = "flex min-w-0 flex-col gap-2 rounded-xl border border-line bg-surface p-4";

function Pill({ tone, children }: { tone: string; children: ReactNode }) {
  return (
    <span className={`inline-flex shrink-0 items-center gap-1.5 rounded-full px-2 py-0.5 text-xs font-semibold ${tone}`}>
      <span aria-hidden className="h-1.5 w-1.5 rounded-full bg-current" />
      {children}
    </span>
  );
}

function Row({ name, label, tone, detail, adds, todo }: { name: string; label: string; tone: keyof typeof TONE; detail?: string; adds: string; todo?: ReactNode }) {
  return (
    <li className={CARD}>
      <div className="flex items-start justify-between gap-2">
        <span className="text-base font-bold text-ink">{name}</span>
        <Pill tone={TONE[tone]}>{label}</Pill>
      </div>
      <p className="text-sm text-ink">{adds}</p>
      {detail ? <p className="text-xs text-ink-3">{detail}</p> : null}
      {todo ? <p className="mt-auto text-xs text-ink-3">{todo}</p> : null}
    </li>
  );
}

/** 설치 값이 아니라 화면에서 잇는 바깥 연결: 챗봇(받는 토큰)과 GitHub App. */
function OutsideLinks() {
  const bot = useBot();
  const gh = useQuery(githubQuery());
  const now = useNow();
  const seen = parseTime(bot?.seenAt);
  const apps = gh.data?.apps ?? [];
  const broken = apps.filter((a) => a.problem || a.missing.length > 0).length;
  const repos = new Set(apps.flatMap((a) => a.installations.flatMap((i) => i.repos))).size;
  return (
    <section aria-label="바깥 연결" className="flex flex-col gap-2">
      <h2 className="text-sm font-bold text-ink">바깥 연결</h2>
      <p className="text-sm text-ink-2">설치 값이 아니라 이 화면들에서 잇습니다.</p>
      <ul aria-label="바깥 연결 목록" className={GRID}>
        <Row
          name="챗봇 (chatops)"
          {...(bot == null
            ? { label: "모름", tone: "off" as const }
            : bot.online
              ? { label: "연결됨", tone: "on" as const, detail: seen != null ? `마지막으로 질문을 가져감 ${formatRelative(seen, now)}` : undefined }
              : bot.configured
                ? { label: "응답 없음", tone: "warn" as const, detail: seen != null ? `${formatRelative(seen, now)}부터` : "한 번도 가져가지 않음" }
                : { label: "꺼짐", tone: "off" as const })}
          adds="채널에서 챗봇에게 묻기, 챗봇 글의 조치 버튼, 수정안의 PR 올리기·버리기"
          todo={
            bot?.online ? undefined : (
              <>
                ‘기타 알림’ 설정에서 받는 토큰을 만들어 챗봇(chat-gateway)의 KUBESCOPE_HOOK_TOKEN 에 넣습니다.{" "}
                <Link to="/channels/unsorted?tab=settings" className="font-bold text-accent hover:underline">
                  받는 토큰
                </Link>
              </>
            )
          }
        />
        <Row
          name="GitHub App"
          {...(gh.isPending
            ? { label: "확인 중", tone: "off" as const }
            : !gh.data
              ? { label: "모름", tone: "off" as const }
              : !gh.data.available
                ? { label: "쓸 수 없음", tone: "off" as const, detail: gh.data.reason }
                : apps.length === 0
                  ? { label: "꺼짐", tone: "off" as const }
                  : broken > 0
                    ? { label: "확인 필요", tone: "warn" as const, detail: `앱 ${apps.length}개 중 ${broken}개에 문제나 빠진 권한` }
                    : { label: "연결됨", tone: "on" as const, detail: `앱 ${apps.length}개 · 저장소 ${repos}개` })}
          adds="수정안 PR 의 상태·검사·리뷰를 읽고, 사람마다 GitHub 계정을 이어 이 화면에서 리뷰를 씁니다"
          todo={
            <Link to="/access?view=github" className="font-bold text-accent hover:underline">
              저장소 (GitHub) 연결 보기
            </Link>
          }
        />
      </ul>
    </section>
  );
}
