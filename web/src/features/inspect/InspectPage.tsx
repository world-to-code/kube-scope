import { useEffect } from "react";
import { Link, useLocation, useNavigate, useParams, useSearchParams } from "react-router";
import { useQuery } from "@tanstack/react-query";
import { resourceDetailQuery, resourceUsageQuery } from "../../api/queries";
import type { PodUsage, ResourceDetail, ResourceDetailResponse, ResourceRef } from "../../api/types";
import { ChevronRightIcon, LogsIcon, MoreIcon, ReplayIcon, ShellIcon } from "../../components/icons";
import { KindGlyph } from "../../components/KindGlyph";
import { STATUS_TEXT } from "../../components/statusClasses";
import { TimeText } from "../../components/TimeText";
import { STATUS_LABEL } from "../../lib/status";
import { toIso } from "../../lib/time";
import { EmptyState, ErrorState, SkeletonRows } from "../../components/States";
import { StatusPill } from "../../components/StatusIcon";
import { containerNames } from "../../lib/containers";
import { namespaceLabel } from "../../lib/kinds";
import { carrySearch, useUrlState } from "../../lib/params";
import { UNLINKED_KINDS } from "../../lib/graph";
import { bytesText, coresText, groupOfKind, parseQuantity, summaryFacts } from "../../lib/resourceTable";
import { containerLines, type ContainerLine } from "../../lib/detail";
import { USAGE_KINDS } from "../../lib/usage";
import { useRefTime } from "../../lib/useRefTime";
import { canReplay, replaySearch } from "../../lib/replay";
import { incidentsLink, workloadOf } from "../../lib/recordLinks";
import { useFixesVisible } from "../../lib/useFixesVisible";
import { useLiveValues } from "../../lib/useLiveValues";
import { TargetFixes } from "../fixes/TargetFixes";
import { PodLogsView } from "../explorer/PodLogs";
import { YAML_KINDS } from "../../lib/yamlKinds";
import { DescribeView } from "./DescribeView";
import { DELETE_KINDS } from "../../lib/changeKinds";
import { DeleteAction } from "./DeleteAction";
import { TerminalView } from "./TerminalView";
import { NodeActions } from "./NodeActions";
import { WorkloadActions } from "./WorkloadActions";
import { YamlView } from "./YamlView";
import { Timeline } from "../explorer/Timeline";
import { useRecordExtras } from "./recordExtras";
import { INSPECT_FROM, readInspectFrom } from "../../lib/inspectFrom";
import { useCluster } from "../../lib/cluster";
import { rememberInspected } from "../../lib/recentInspect";

const TAB = "inline-flex h-11 shrink-0 items-center gap-1.5 border-b-2 px-3 text-sm font-bold";
const HEAD_BUTTON = "inline-flex h-9 items-center gap-2 rounded-md border border-line-strong bg-surface px-3 text-sm font-bold text-ink hover:bg-raised";
const CARD_COLS: Record<number, string> = { 2: "lg:grid-cols-2", 3: "lg:grid-cols-3", 4: "lg:grid-cols-4" };
const MENU_ITEM = "flex h-9 items-center rounded-md px-2.5 text-sm font-semibold text-ink hover:bg-raised";

type View = "describe" | "logs" | "yaml" | "terminal" | "history";
const VIEW_LABEL: Record<View, string> = { describe: "정보", logs: "로그", yaml: "YAML", terminal: "터미널", history: "기록" };

interface GlanceCard {
  label: string;
  value: string;
  sub?: string;
  tone?: "warn" | "error";
}

/**
 * 지금의 메모리·CPU 를 한도와 함께 (사용량을 모으는 설치에서만). Pod 는 자기 것, 워크로드는 Pod 들의 합.
 * 한도는 컨테이너 한도의 합 × Pod 수. 한도가 없는 컨테이너가 있으면 요청 대비, 그것도 없으면 "한도 없음".
 */
function usageCards(r: ResourceDetail, usage: readonly PodUsage[] | undefined): GlanceCard[] {
  const pods = (usage ?? []).filter((u) => !u.deleted && u.points.length > 0);
  if (pods.length === 0) return [];
  const sum = (i: 1 | 2) => pods.reduce((n, u) => n + (u.points.at(-1)?.[i] ?? 0), 0);
  const lines = containerLines(r.detail).filter((l) => !l.init);
  const total = (pick: (l: ContainerLine) => string) => {
    const xs = lines.map((l) => parseQuantity(pick(l)));
    return xs.length > 0 && xs.every((x) => x !== null) ? xs.reduce<number>((a, x) => a + (x ?? 0), 0) * pods.length : null;
  };
  const many = r.kind !== "Pod";
  const card = (label: string, used: number, limit: number | null, request: number | null, fmt: (n: number) => string): GlanceCard => {
    const base = limit ?? request;
    const ratio = base ? used / base : null;
    const of = base ? `${limit ? "한도" : "요청"} ${fmt(base)} · ${Math.round((ratio ?? 0) * 100)}%` : "한도 없음";
    const tone = limit && ratio !== null && ratio >= 0.9 ? "error" : limit && ratio !== null && ratio >= 0.75 ? "warn" : undefined;
    return { label, value: fmt(used), sub: many ? `Pod ${pods.length}개 합 · ${of}` : of, ...(tone ? { tone } : {}) };
  };
  const cores = (n: number) => (n >= 1 ? `${coresText(n)}코어` : `${Math.round(n * 1000)}m`);
  const bytes = (n: number) => bytesText(n).replace(/\.0(?=[KMGT]i$)/, "");
  return [
    card("CPU", sum(1) / 1e6, total((l) => l.cpu.limit), total((l) => l.cpu.request), cores),
    card("메모리", sum(2), total((l) => l.memory.limit), total((l) => l.memory.request), bytes),
  ];
}

/** 기록 탭: 상태 변화, 이벤트, 배포, 장애, 수정안을 한 시간 줄로 */
function Records({ workload, self, history, events, onJump }: { workload: ReturnType<typeof workloadOf>; self: ResourceRef; history: ResourceDetailResponse["history"]; events: ResourceDetailResponse["events"]; onJump: (iso: string) => void }) {
  const extra = useRecordExtras(workload, self, true);
  return <Timeline history={history} events={events} extra={extra} initial={40} className="py-1" onJump={onJump} />;
}

/** 머리의 숫자 카드: 상태, 종류별 숫자 (Pod 는 재시작·메모리·CPU) */
function Glance({ r, cards, since, at }: { r: ResourceDetail; cards: readonly GlanceCard[]; since: string; at: string | null }) {
  const pod = r.kind === "Pod";
  const measured = USAGE_KINDS.has(r.kind) && !r.deleted;
  const usage = useQuery({ ...resourceUsageQuery(r.uid, at, 15), enabled: measured }).data?.items;
  const extra = measured ? usageCards(r, usage) : [];
  // Pod: 재시작·메모리·CPU (준비는 상태 카드 아래 줄로). 워크로드: 준비·CPU·메모리. 사용량이 없으면 종류의 숫자 그대로
  const head = pod ? cards.filter((c) => c.label === "재시작") : cards.filter((c) => c.label === "준비");
  const shown = extra.length > 0 ? [...head, ...(pod ? [...extra].reverse() : extra)].slice(0, 3) : cards.slice(0, 3);
  const ready = pod && extra.length > 0 ? cards.find((c) => c.label === "준비") : undefined;
  return (
    <dl aria-label="한눈에" className={`mt-4 grid grid-cols-2 gap-3 ${CARD_COLS[shown.length + 1] ?? ""}`}>
      <div className="rounded-xl border border-line bg-surface px-4 py-3.5">
        <dt className="text-xs font-semibold text-ink-2">상태</dt>
        <dd className={`mt-1 truncate font-bold ${(r.reason || "").length > 12 ? "text-lg leading-8" : "text-2xl"} ${STATUS_TEXT[r.status]}`} title={r.reason || STATUS_LABEL[r.status]}>{r.reason || STATUS_LABEL[r.status]}</dd>
        <dd className="mt-0.5 text-xs text-ink-3">
          <TimeText iso={since} relative={false} className="[&>span]:font-normal [&>span]:text-ink-3" /> 부터
          {ready ? ` · 준비 ${ready.value}` : ""}
        </dd>
      </div>
      {shown.map((f) => (
        <div key={f.label} className="rounded-xl border border-line bg-surface px-4 py-3.5" title={f.sub}>
          <dt className="text-xs font-semibold text-ink-2">{f.label}</dt>
          <dd className={`tnum mt-1 truncate text-2xl font-bold ${f.tone === "error" ? "text-st-error" : f.tone === "warn" ? "text-st-degraded" : "text-ink"}`}>{f.value}</dd>
          {f.sub ? <dd className="mt-0.5 truncate text-xs text-ink-3">{f.sub}</dd> : null}
        </div>
      ))}
    </dl>
  );
}

/** 리소스 하나를 전체 너비로 본다: 정보(describe), 로그, YAML, 터미널. */
export default function InspectPage() {
  const { uid = "" } = useParams();
  const [url] = useUrlState();
  const [sp, setSp] = useSearchParams();
  const navigate = useNavigate();
  const { key } = useLocation();
  // 주소를 바로 열었으면 돌아갈 곳이 없으므로 목록으로 간다.
  const back = () => {
    if (key === "default") void navigate({ pathname: "/inspect", search: carrySearch(url, { kinds: url.kinds }) });
    else void navigate(-1);
  };
  const live = useLiveValues();
  const refTime = useRefTime();
  // 수정안은 챗봇이 보는 (이 KubeScope 의) 클러스터의 것만 있다
  const fixesVisible = useFixesVisible();
  const query = useQuery({ ...resourceDetailQuery(uid, url.at), enabled: uid !== "" });
  const data = query.data;
  // 최근 본 것 (고르기 화면에 보인다)
  const cluster = useCluster();
  const seen = data?.resource;
  const [sUid, sKind, sNs, sName] = [seen?.uid ?? "", seen?.kind ?? "", seen?.namespace ?? "", seen?.name ?? ""];
  useEffect(() => {
    if (sUid) rememberInspected(cluster, { uid: sUid, kind: sKind as ResourceRef["kind"], namespace: sNs, name: sName }, Date.now());
  }, [cluster, sUid, sKind, sNs, sName]);

  if (!data) return query.isError ? <ErrorState error={query.error} onRetry={() => void query.refetch()} /> : <SkeletonRows rows={10} />;
  const r = data.resource;
  const containers = containerNames(r.kind, r.detail);
  const views: View[] = ["describe"];
  if (live && !r.deleted && containers.length > 0) views.push("logs");
  if (live && !r.deleted && YAML_KINDS.has(r.kind)) views.push("yaml");
  // 터미널은 지금의 컨테이너에만 열 수 있다.
  if (live && !r.deleted && url.at === null && containers.length > 0) views.push("terminal");
  views.push("history");
  const view = views.find((v) => v === sp.get("view")) ?? "describe";
  const opened = sp.get("do"); // kubectl 입력이 연 작업. 미리 보기까지만 하고 실행은 사람이 누른다
  const show = (next: View) => {
    if (next === view) return;
    setSp((prev) => {
      const params = new URLSearchParams(prev);
      if (next === "describe") params.delete("view");
      else params.set("view", next);
      return params;
    });
  };
  const onSelect = (next: ResourceRef) => void navigate({ pathname: `/inspect/${encodeURIComponent(next.uid)}`, search: carrySearch(url) });
  const group = groupOfKind(r.kind);
  // 숫자 카드: 종류의 표 열에서 앞의 넷 (단계·IP 처럼 글인 것은 빼고)
  const cards = summaryFacts(r, { refTime })
    .filter((f) => !["단계", "IP", "노드", "이미지"].includes(f.label))
    .slice(0, 4)
    .map((f): GlanceCard => ({ label: f.label, value: f.value, ...(f.title ? { sub: f.title } : {}), ...(f.tone === "warn" || f.tone === "error" ? { tone: f.tone } : {}) }));
  const from = readInspectFrom(sp.get("from"));
  const origin = from ? INSPECT_FROM[from] : null;
  // 위치 줄의 앞 칸들. 첫 칸을 누르면 들어온 곳으로 돌아간다 (기록이 있으면 뒤로, 없으면 그 화면을 새로 연다).
  const trail: string[] = origin ? [...origin.trail] : group ? ["리소스", group.label] : ["자세히 보기"];
  if (from === "graph" && r.namespace) trail.push(namespaceLabel(r.namespace));
  const home = origin
    ? { pathname: origin.pathname, search: carrySearch(url, { tab: origin.tab, uid: r.uid }) }
    : group
      ? { pathname: `/resources/${group.key}`, search: carrySearch(url, { kinds: [r.kind], uid: r.uid }) }
      : { pathname: "/inspect", search: carrySearch(url) };
  const workload = workloadOf(r, data.owners); // 장애와 수정안은 Pod 이 아니라 워크로드에 붙는다

  const meta = summaryFacts(r, { refTime }).filter((f) => f.label === "노드" || f.label === "IP");
  // 재시작·크기 조정은 머리 단추, 삭제는 더 보기 메뉴 (모두 가운데 창에서 확인)
  const acting = live && !r.deleted && url.at === null && DELETE_KINDS.has(r.kind);
  const graphTo = UNLINKED_KINDS.has(r.kind) ? null : { pathname: "/explore", search: carrySearch(url, { uid: r.uid, tab: "graph", focus: r.deleted ? null : r.uid }) };
  const since = r.observedAt;
  const count = data.history.length + data.events.length;
  // Pod 는 재연이 워크로드에 붙으므로 맨 위의 워크로드로 연다
  const replayUid = canReplay(r.kind) ? r.uid : [...data.owners].reverse().find((o) => canReplay(o.kind))?.uid;
  const replayTo = replayUid ? { pathname: `/replay/${encodeURIComponent(replayUid)}`, search: replaySearch({ namespace: url.namespace, from: url.atMs === null ? null : toIso(url.atMs - 3_600_000), to: url.at }) } : null;

  return (
    // 휴대폰에서는 머리까지 함께 밀려 올라가고 탭 줄만 남는다. 머리가 화면의 반을 넘기 때문이다
    <div className="flex h-full min-h-0 flex-col bg-surface max-md:overflow-y-auto">
      <header className="shrink-0 px-4 pt-3 sm:px-6">
        <nav aria-label="위치" className="flex w-full min-w-0 items-center gap-1.5 text-sm text-ink-3">
          {trail.map((t, i) => (
            <span key={`${t}-${i}`} className="flex items-center gap-1.5">
              {i === 0 ? (
                <Link
                  to={home}
                  onClick={(e) => {
                    if (key === "default") return;
                    e.preventDefault();
                    back();
                  }}
                  className="font-semibold text-link hover:underline"
                >
                  {t}
                </Link>
              ) : (
                <span className="text-ink-2">{t}</span>
              )}
              <ChevronRightIcon width={14} height={14} aria-hidden />
            </span>
          ))}
          <span aria-current="page" className="truncate text-ink-2">
            {r.name}
          </span>
        </nav>
        <div className="mt-3 flex flex-col gap-3 lg:flex-row lg:items-start lg:justify-between">
          <div className="flex min-w-0 flex-col gap-1.5">
            <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
              <KindGlyph kind={r.kind} size={26} className="shrink-0 text-ink-2" />
              <h2 className="min-w-0 text-2xl leading-tight font-bold break-all text-ink">{r.name}</h2>
              <span className="text-sm text-ink-3">
                {r.kind}
                {r.namespace ? ` · ${namespaceLabel(r.namespace)}` : ""}
                {r.deleted ? " · 삭제됨" : ""}
              </span>
              <StatusPill status={r.status} reason={r.reason} />
            </div>
            <p className="tnum flex flex-wrap gap-x-4 gap-y-1 text-sm text-ink-2">
              {meta.map((f) => (
                <span key={f.label}>
                  {f.label} <span className="text-ink">{f.value}</span>
                </span>
              ))}
              {r.kind !== "Pod" && r.summary?.images?.[0] ? (
                <span className="min-w-0 truncate" title={r.summary.images.join(", ")}>
                  이미지 <span className="font-mono text-[13px] text-ink">{r.summary.images[0].split("/").at(-1)}</span>
                  {r.summary.images.length > 1 ? ` 외 ${r.summary.images.length - 1}` : ""}
                </span>
              ) : null}
              {r.summary?.createdAt ? (
                <span className="inline-flex items-baseline gap-1">
                  <TimeText iso={r.summary.createdAt} relative={false} dated className="[&>span]:font-normal" /> 만들어짐
                </span>
              ) : null}
              {graphTo ? (
                <Link to={graphTo} className="font-semibold text-link hover:underline">
                  관계 그래프
                </Link>
              ) : null}
              {canReplay(workload.kind) ? (
                <Link to={incidentsLink(workload)} className="font-semibold text-link hover:underline">
                  장애 기록
                </Link>
              ) : null}
            </p>
          </div>
          <div className="flex shrink-0 flex-wrap items-center gap-2">
            {views.includes("logs") ? (
              <button type="button" onClick={() => show("logs")} className={HEAD_BUTTON}>
                <LogsIcon width={16} height={16} />
                로그
              </button>
            ) : null}
            {views.includes("terminal") ? (
              <button type="button" onClick={() => show("terminal")} className={HEAD_BUTTON}>
                <ShellIcon width={16} height={16} />
                터미널
              </button>
            ) : null}
            {acting ? <WorkloadActions key={r.uid} target={r} open={opened === "restart" || opened === "scale" ? { action: opened, replicas: sp.get("replicas") ?? "" } : undefined} /> : null}
            {replayTo ? (
              <Link to={replayTo} className={HEAD_BUTTON} title="이 워크로드에 일어난 일을 순서대로 봅니다">
                <ReplayIcon width={16} height={16} />
                재연
              </Link>
            ) : null}
            {group || acting ? (
              <details className="relative" open={opened === "delete" || undefined}>
                <summary aria-label="더 보기" title="더 보기" className={`${HEAD_BUTTON} w-9 cursor-pointer list-none justify-center px-0 [&::-webkit-details-marker]:hidden`}>
                  <MoreIcon />
                </summary>
                <div className="absolute right-0 z-20 mt-1 flex w-52 flex-col gap-0.5 rounded-lg border border-line bg-surface p-1.5 shadow-pop">
                  {group ? (
                    <Link to={{ pathname: `/resources/${group.key}`, search: carrySearch(url, { kinds: [r.kind], uid: r.uid }) }} className={MENU_ITEM}>
                      목록에서 보기
                    </Link>
                  ) : null}
                  {acting ? <DeleteAction key={`delete-${r.uid}`} target={r} open={opened === "delete"} menu /> : null}
                </div>
              </details>
            ) : null}
          </div>
        </div>
        {live && !r.deleted && url.at === null && r.kind === "Node" ? (
          <div className="mt-3">
            <NodeActions key={r.uid} target={r} cordoned={r.summary?.unschedulable ?? false} open={opened === "cordon" || opened === "uncordon" || opened === "drain" ? opened : undefined} />
          </div>
        ) : null}
        <Glance r={r} cards={cards} since={since} at={url.at} />
        {fixesVisible ? <TargetFixes {...workload} /> : null}
      </header>
      <div role="tablist" aria-label="보기" className="mt-3 flex shrink-0 gap-1 overflow-x-auto border-b border-line bg-surface px-4 [scrollbar-width:none] max-md:sticky max-md:top-0 max-md:z-10 sm:px-6">
        {views.map((v) => {
          const on = v === view;
          return (
            <button key={v} type="button" role="tab" aria-selected={on} onClick={() => show(v)} className={`${TAB} ${on ? "border-ink text-ink" : "border-transparent font-semibold text-ink-2 hover:text-ink"}`}>
              {VIEW_LABEL[v]}
              {v === "history" && count > 0 ? <span className="tnum rounded-full bg-raised px-1.5 text-xs font-semibold text-ink-2">{count}</span> : null}
            </button>
          );
        })}
      </div>
      {view === "history" ? (
        <div className="px-4 py-4 sm:px-6 md:min-h-0 md:flex-1 md:overflow-y-auto">
          <div className="max-w-4xl rounded-lg border border-line bg-surface px-4 py-2">
            <Records workload={workload} self={r} history={data.history} events={data.events} onJump={(iso) => void navigate({ pathname: "/explore", search: carrySearch(url, { at: iso, uid: r.uid, tab: "changes" }) })} />
          </div>
        </div>
      ) : view !== "describe" ? (
        <div className="flex min-h-0 flex-col overflow-y-auto px-4 py-3 max-md:h-[calc(100dvh-13rem)] max-md:shrink-0 sm:px-6 md:flex-1">
          {url.at ? <p className="mb-2 text-sm text-ink-2">과거 시점을 보는 중이지만, 여기서는 지금의 {view === "logs" ? "로그" : "YAML"}를 읽습니다.</p> : null}
          {view === "logs" ? <PodLogsView key={r.uid} pod={r} containers={containers} restarts={r.summary?.restarts ?? 0} wide /> : view === "terminal" ? <TerminalView key={r.uid} pod={r} containers={containers} /> : <YamlView key={r.uid} target={r} canEdit={url.at === null && !r.deleted} />}
        </div>
      ) : r.detail === null || r.detail === undefined ? (
        <EmptyState title="수집한 정보가 없습니다" hint="다음에 바뀔 때 수집됩니다." />
      ) : (
        <DescribeView data={data} onSelect={onSelect} shown={cards.map((c) => c.label)} />
      )}
    </div>
  );
}
