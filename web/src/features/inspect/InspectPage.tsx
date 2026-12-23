import { Link, useLocation, useNavigate, useParams, useSearchParams } from "react-router";
import { useQuery } from "@tanstack/react-query";
import { resourceDetailQuery } from "../../api/queries";
import type { ResourceRef } from "../../api/types";
import { ChangesIcon, ChevronRightIcon, FileIcon, LogsIcon, ShellIcon, YamlIcon } from "../../components/icons";
import { KindBadge } from "../../components/KindBadge";
import { EmptyState, ErrorState, SkeletonRows } from "../../components/States";
import { StatusPill } from "../../components/StatusIcon";
import { containerNames } from "../../lib/containers";
import { namespaceLabel } from "../../lib/kinds";
import { carrySearch, useUrlState } from "../../lib/params";
import { UNLINKED_KINDS } from "../../lib/graph";
import { groupOfKind, summaryFacts } from "../../lib/resourceTable";
import { useRefTime } from "../../lib/useRefTime";
import { canReplay } from "../../lib/replay";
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
import { INSPECT_FROM, readInspectFrom } from "../../lib/inspectFrom";

const TAB = "inline-flex h-10 items-center gap-1.5 border-b-2 px-3 text-sm font-bold";

type View = "describe" | "logs" | "yaml" | "terminal" | "history";
const VIEW_LABEL: Record<View, string> = { describe: "정보 (describe)", logs: "로그", yaml: "YAML", terminal: "터미널", history: "기록" };
const VIEW_ICON: Record<View, typeof FileIcon> = { describe: FileIcon, logs: LogsIcon, yaml: YamlIcon, terminal: ShellIcon, history: ChangesIcon };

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
    .slice(0, 4);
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

  return (
    <div className="flex h-full min-h-0 flex-col bg-surface">
      <header className="shrink-0 border-b border-line px-4 pt-3 sm:px-6">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
          <nav aria-label="위치" className="flex w-full min-w-0 items-center gap-1 text-sm text-ink-3">
            {trail.map((t, i) => (
              <span key={`${t}-${i}`} className="flex items-center gap-1">
                {i === 0 ? (
                  <Link
                    to={home}
                    onClick={(e) => {
                      if (key === "default") return;
                      e.preventDefault();
                      back();
                    }}
                    className="font-semibold text-ink-2 hover:text-ink hover:underline"
                  >
                    {t}
                  </Link>
                ) : (
                  <span>{t}</span>
                )}
                <ChevronRightIcon width={14} height={14} aria-hidden />
              </span>
            ))}
            <span aria-current="page" className="truncate font-semibold text-ink">
              {r.name}
            </span>
          </nav>
          <KindBadge kind={r.kind} />
          <h2 className="display min-w-0 text-xl break-all text-ink">{r.name}</h2>
          <StatusPill status={r.status} reason={r.reason} />
          <span className="text-sm text-ink-3">
            {namespaceLabel(r.namespace)}
            {r.deleted ? ", 삭제됨" : ""}
          </span>
          <span className="ml-auto flex flex-wrap items-center gap-x-4 gap-y-1">
          {canReplay(workload.kind) ? (
            <Link to={incidentsLink(workload)} className="text-sm font-bold text-link hover:underline">
              장애 기록
            </Link>
          ) : null}
          {!UNLINKED_KINDS.has(r.kind) ? (
            <Link to={{ pathname: "/explore", search: carrySearch(url, { uid: r.uid, tab: "graph", focus: r.deleted ? null : r.uid }) }} className="text-sm font-bold text-link hover:underline">
              관계 그래프
            </Link>
          ) : null}
          {group ? (
            <Link to={{ pathname: `/resources/${group.key}`, search: carrySearch(url, { kinds: [r.kind], uid: r.uid }) }} className="text-sm font-bold text-link hover:underline">
              목록에서 보기
            </Link>
          ) : null}
          </span>
        </div>
        {live && !r.deleted && url.at === null && DELETE_KINDS.has(r.kind) ? (
          <div className="flex flex-wrap items-start gap-2 mt-2">
            <WorkloadActions key={r.uid} target={r} open={opened === "restart" || opened === "scale" ? { action: opened, replicas: sp.get("replicas") ?? "" } : undefined} />
            <DeleteAction key={`delete-${r.uid}`} target={r} open={opened === "delete"} />
          </div>
        ) : null}
        {live && !r.deleted && url.at === null && r.kind === "Node" ? (
          <div className="mt-2">
            <NodeActions key={r.uid} target={r} open={opened === "cordon" || opened === "uncordon" || opened === "drain" ? opened : undefined} />
          </div>
        ) : null}
        {cards.length > 0 ? (
          <dl aria-label="한눈에" className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-4">
            {cards.map((f) => (
              <div key={f.label} className="rounded-lg border border-line bg-surface px-3 py-2" title={f.title}>
                <dt className="text-xs text-ink-3">{f.label}</dt>
                <dd className={`tnum mt-0.5 truncate text-lg font-bold ${f.tone === "error" ? "text-st-error" : f.tone === "warn" ? "text-st-degraded" : "text-ink"}`}>{f.value}</dd>
              </div>
            ))}
          </dl>
        ) : null}
        {fixesVisible ? <TargetFixes {...workload} /> : null}
        <nav aria-label="보기" className="mt-1 -mb-px flex gap-1">
          {views.map((v) => {
            const on = v === view;
            const Icon = VIEW_ICON[v];
            return (
              <button key={v} type="button" aria-current={on ? "page" : undefined} onClick={() => show(v)} className={`${TAB} ${on ? "border-ink text-ink" : "border-transparent text-ink-3 hover:text-ink"}`}>
                <Icon width={16} height={16} />
                {VIEW_LABEL[v]}
              </button>
            );
          })}
        </nav>
      </header>
      {view === "history" ? (
        <div className="min-h-0 flex-1 overflow-y-auto px-4 py-2 sm:px-6">
          <div className="max-w-4xl">
            <Timeline history={data.history} events={data.events} initial={40} className="py-1" onJump={(iso) => void navigate({ pathname: "/explore", search: carrySearch(url, { at: iso, uid: r.uid, tab: "changes" }) })} />
          </div>
        </div>
      ) : view !== "describe" ? (
        <div className="flex min-h-0 flex-1 flex-col overflow-y-auto px-4 py-3 sm:px-6">
          {url.at ? <p className="mb-2 text-sm text-ink-2">과거 시점을 보는 중이지만, 여기서는 지금의 {view === "logs" ? "로그" : "YAML"}를 읽습니다.</p> : null}
          {view === "logs" ? <PodLogsView key={r.uid} pod={r} containers={containers} wide /> : view === "terminal" ? <TerminalView key={r.uid} pod={r} containers={containers} /> : <YamlView key={r.uid} target={r} canEdit={url.at === null && !r.deleted} />}
        </div>
      ) : r.detail === null || r.detail === undefined ? (
        <EmptyState title="수집한 정보가 없습니다" hint="다음에 바뀔 때 수집됩니다." />
      ) : (
        <DescribeView data={data} onSelect={onSelect} />
      )}
    </div>
  );
}
