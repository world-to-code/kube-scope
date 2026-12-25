import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { Link, Navigate, useNavigate, useParams, useSearchParams } from "react-router";
import { useQuery } from "@tanstack/react-query";
import { kindCountsQuery, kindResourcesQuery, nodeUsageQuery, podUsageQuery, quarantineQuery, volumeUsageQuery } from "../../api/queries";
import type { Kind, ResourceRef, Status } from "../../api/types";
import { CloseIcon, SearchIcon, WarnIcon } from "../../components/icons";
import { ResizeHandle } from "../../components/ResizeHandle";
import { EmptyState, ErrorState, SkeletonRows, Toggle } from "../../components/States";
import { OLD_REPLICA_SETS, withoutOld } from "../../lib/oldReplicaSets";
import { recallList, rememberList, useStoredFlag } from "../../lib/storage";
import { StatusIcon } from "../../components/StatusIcon";
import { STATUS_SOFT_BG, STATUS_TEXT } from "../../components/statusClasses";
import { parseSearch, SEARCH_HINT } from "../../lib/search";
import { SearchNote } from "../../components/SearchNote";
import { CREATE_KINDS } from "../../lib/changeKinds";
import { useDebouncedCallback, useMediaQuery, usePanelWidth } from "../../lib/hooks";
import { KindGlyph } from "../../components/KindGlyph";
import { CLUSTER_NAMESPACE_PARAM, kindLabel, namespaceLabel } from "../../lib/kinds";
import { carrySearch, useUrlState, withKind } from "../../lib/params";
import { HIDE_WHEN_EMPTY, columnsFor, filterRows, findGroup, groupCountScopes, groupOfKind, isClusterScoped, nextSort, sortResources, type ResourceGroup } from "../../lib/resourceTable";
import { STATUS_LABEL, STATUS_ORDER, countByStatus } from "../../lib/status";
import { indexUsage } from "../../lib/usage";
import { useLiveValues } from "../../lib/useLiveValues";
import { useRefTime } from "../../lib/useRefTime";
import { useCluster } from "../../lib/cluster";
import { SecretsView } from "../browse/Secrets";
import { DetailPanel } from "../explorer/DetailPanel";
import { ROW_HEIGHT, ResourceTable } from "./ResourceTable";

const RIGHT = { min: 340, max: 720, initial: 400 };

const ClusterOverview = lazy(() => import("../cluster/ClusterPage").then((m) => ({ default: m.ClusterOverview })));
const ClusterComponents = lazy(() => import("../cluster/ClusterPage").then((m) => ({ default: m.ClusterComponents })));
const AddonsView = lazy(() => import("../addons/AddonsView").then((m) => ({ default: m.AddonsView })));

/** 종류 표가 아닌 탭. after 면 종류 탭 뒤에 놓고, 처음 열 때는 첫 종류 표를 연다. */
type Page = { key: string; label: string; after?: boolean };
const GROUP_PAGES: Readonly<Record<string, readonly Page[]>> = {
  cluster: [
    { key: "overview", label: "개요" },
    { key: "installed", label: "구성 요소" },
  ],
  operators: [{ key: "addons", label: "설치된 프로그램" }],
  // Secret 은 수집하지 않고 그때 로그인한 사람의 권한으로 읽는다 (값은 누를 때만).
  config: [{ key: "secrets", label: "Secret", after: true }],
};

/** 그룹의 종류 탭: 개수와, 비어 있으면 숨기는 종류. */
function useGroupKinds(group: ResourceGroup, kind: Kind | null) {
  const [url] = useUrlState();
  const scopes = useMemo(() => groupCountScopes(group, url.namespace), [group, url.namespace]);
  const countsQuery = useQuery(kindCountsQuery(scopes, url.at));
  // 다른 그룹의 개수가 자리 표시로 남아 있을 수 있다. 이 그룹의 답이 온 뒤에만 빈 종류를 가린다.
  const known = countsQuery.data !== undefined && !countsQuery.isPlaceholderData;
  const counts = useMemo(() => new Map(known ? (countsQuery.data ?? []) : []), [known, countsQuery.data]);
  const memoryKey = `kubescope.kinds.${group.key}`;
  const kinds = useMemo(() => {
    // 애드온의 종류는 프로그램 안에서 고른다. 표를 열었을 때만 그 종류의 탭을 둔다.
    if (group.key === "operators") return kind ? [kind] : [];
    if (known) return group.kinds.filter((k) => k === kind || !HIDE_WHEN_EMPTY.has(k) || (counts.get(k)?.total ?? 0) > 0);
    // 개수를 기다리는 동안은 지난번에 보인 종류로 그려 탭이 나중에 늘어나지 않게 한다.
    const seen = new Set(recallList(memoryKey) ?? []);
    return group.kinds.filter((k) => k === kind || !HIDE_WHEN_EMPTY.has(k) || seen.has(k));
  }, [group, kind, counts, known, memoryKey]);
  useEffect(() => {
    if (known) rememberList(memoryKey, kinds);
  }, [known, memoryKey, kinds]);
  // 기억한 것이 없는 처음 방문: 빈 종류를 아직 가리고 있다는 자리 표시를 둔다.
  const pending = group.key !== "operators" && !known && recallList(memoryKey) === null && group.kinds.some((k) => HIDE_WHEN_EMPTY.has(k));
  return { kinds, counts, pending };
}

/** 화면 탭으로 가는 주소. 종류와 고른 리소스는 놓고, 네임스페이스·시점은 가져간다. */
function pageSearch(url: Parameters<typeof carrySearch>[0], page: string): string {
  const sp = new URLSearchParams(carrySearch(url));
  if (page !== "overview" && page !== "addons") sp.set("view", page);
  const s = sp.toString();
  return s ? `?${s}` : "";
}

function KindTabs({
  group,
  kinds,
  active,
  counts,
  onChange,
  activePage = null,
  pending = false,
}: {
  group: ResourceGroup;
  kinds: readonly Kind[];
  /** 종류 표가 아니라 화면 탭을 보고 있으면 null */
  active: Kind | null;
  counts: ReadonlyMap<Kind, { total: number; problems: number }>;
  onChange: (k: Kind) => void;
  activePage?: string | null;
  /** 비어 있으면 가리는 종류의 개수를 아직 모른다 */
  pending?: boolean;
}) {
  const [url] = useUrlState();
  const navigate = useNavigate();
  const all = GROUP_PAGES[group.key] ?? [];
  const pages = all.filter((p) => !p.after);
  const later = all.filter((p) => p.after);
  const keys: string[] = [...pages.map((p) => `page:${p.key}`), ...kinds, ...later.map((p) => `page:${p.key}`)];
  const current: string = active ?? `page:${activePage ?? ""}`;
  const refs = useRef(new Map<string, HTMLButtonElement>());
  const go = (key: string) => {
    if (key.startsWith("page:")) void navigate({ pathname: `/resources/${group.key}`, search: pageSearch(url, key.slice(5)) });
    else onChange(key as Kind);
  };
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const i = keys.indexOf(current);
    let next: number;
    if (e.key === "ArrowRight") next = (i + 1) % keys.length;
    else if (e.key === "ArrowLeft") next = (i - 1 + keys.length) % keys.length;
    else return;
    e.preventDefault();
    const k = keys[next];
    if (!k) return;
    go(k);
    refs.current.get(k)?.focus();
  };
  const pageTab = (p: Page) => {
    const key = `page:${p.key}`;
    const selected = current === key;
    return (
      <button
        key={key}
        ref={(el) => {
          if (el) refs.current.set(key, el);
          else refs.current.delete(key);
        }}
        type="button"
        role="tab"
        aria-selected={selected}
        aria-controls="resource-table-panel"
        tabIndex={selected ? 0 : -1}
        onClick={() => go(key)}
        className={`inline-flex h-9 items-center rounded-md border px-3 text-sm whitespace-nowrap ${selected ? "border-ink bg-surface font-bold text-ink ring-1 ring-ink" : "border-line-strong bg-surface font-semibold text-ink-2 hover:bg-raised hover:text-ink"}`}
      >
        {p.label}
      </button>
    );
  };
  return (
    <div role="tablist" aria-label={`${group.label} 종류`} onKeyDown={onKeyDown} className="-mx-5 flex items-center gap-1.5 overflow-x-auto px-5 pb-1 md:mx-0 md:flex-wrap md:overflow-visible md:px-0 md:pb-0 [&>*]:shrink-0">
      {pages.map(pageTab)}
      {pages.length > 0 ? <span className="mx-1 h-6 w-px bg-line-strong" aria-hidden /> : null}
      {kinds.map((k) => {
        const selected = k === active;
        const c = counts.get(k);
        return (
          <button
            key={k}
            ref={(el) => {
              if (el) refs.current.set(k, el);
              else refs.current.delete(k);
            }}
            type="button"
            role="tab"
            aria-selected={selected}
            aria-controls="resource-table-panel"
            tabIndex={selected ? 0 : -1}
            onClick={() => go(k)}
            className={`inline-flex h-9 items-center gap-2 rounded-md border px-3 text-sm whitespace-nowrap ${
              selected ? "border-ink bg-surface font-bold text-ink ring-1 ring-ink" : "border-line-strong bg-surface font-semibold text-ink-2 hover:bg-raised hover:text-ink"
            }`}
          >
            <KindGlyph kind={k} size={15} className={selected ? "text-ink" : "text-ink-3"} />
            {kindLabel(k)}
            {c ? <span className="tnum font-medium text-ink-3">{c.total.toLocaleString("ko-KR")}</span> : null}
            {c && c.problems > 0 ? (
              <span className="tnum relative inline-flex h-5 items-center gap-1 rounded-full bg-st-error-soft px-1.5 text-xs font-bold text-st-error" title={`문제 상태 ${c.problems}개`}>
                <WarnIcon width={12} height={12} />
                <span className="sr-only">문제</span>
                {c.problems}
              </span>
            ) : null}
          </button>
        );
      })}
      {later.length > 0 ? <span className="mx-1 h-6 w-px bg-line-strong" aria-hidden /> : null}
      {later.map(pageTab)}
      {pending ? <span aria-hidden data-testid="kind-tabs-pending" className="h-9 w-20 animate-pulse rounded-md bg-raised" /> : null}
    </div>
  );
}

function Table({ group, kind }: { group: ResourceGroup; kind: Kind }) {
  const [url, update] = useUrlState();
  const live = useLiveValues();
  const navigate = useNavigate();
  const refTime = useRefTime();
  const wide = useMediaQuery("(min-width: 1024px)");
  const [rightW, setRightW] = usePanelWidth("kubescope.panel.right", RIGHT.initial, RIGHT.min, RIGHT.max);

  // 클러스터 범위 종류(Node, PV)는 네임스페이스 필터와 상관없이 전부 보여 준다.
  const namespace = isClusterScoped(kind) ? null : url.namespace;
  const parsed = useMemo(() => parseSearch(url.q), [url.q]);
  const query = useQuery(kindResourcesQuery(kind, namespace, url.at, parsed.match));

  const { kinds, counts, pending } = useGroupKinds(group, kind);

  const columns = useMemo(() => columnsFor(kind), [kind]);
  const hasStatus = columns.some((c) => c.id === "status");
  const usage = useQuery(nodeUsageQuery(url.at, kind === "Node"));
  const nodeUsage = useMemo(() => (kind === "Node" && usage.data ? new Map(usage.data.items.map((u) => [u.node, u] as const)) : undefined), [kind, usage.data]);
  const trends = useQuery(podUsageQuery(url.namespace, url.at, kind === "Pod"));
  const podUsage = useMemo(() => (kind === "Pod" && url.at === null ? indexUsage(trends.data) : undefined), [kind, url.at, trends.data]);
  const quarantine = useQuery({ ...quarantineQuery(url.namespace, url.at), enabled: kind === "Pod" });
  const jailed = useMemo(() => new Set((quarantine.data?.items ?? []).filter((q) => q.state === "held").map((q) => q.pod.uid)), [quarantine.data]);
  const volumes = useQuery(volumeUsageQuery(namespace, url.at, kind === "PersistentVolumeClaim"));
  const volumeUsage = useMemo(
    () => (kind === "PersistentVolumeClaim" && volumes.data ? new Map(volumes.data.items.map((v) => [`${v.namespace}/${v.name}`, v] as const)) : undefined),
    [kind, volumes.data],
  );
  const ctx = useMemo(() => ({ refTime, nodeUsage, podUsage, jailed, volumeUsage }), [refTime, nodeUsage, podUsage, jailed, volumeUsage]);
  const [showOld, setShowOld] = useStoredFlag(OLD_REPLICA_SETS, false);
  const loaded = query.data?.items;
  const { items: all, hidden: oldHidden } = useMemo(() => withoutOld(loaded ?? [], showOld, url.uid), [loaded, showOld, url.uid]);
  const { rows, statusCounts } = useMemo(() => {
    const items = all;
    return {
      rows: sortResources(filterRows(items, url.q, url.statuses), columns, url.sort, url.dir, ctx),
      statusCounts: countByStatus(filterRows(items, url.q, [])),
    };
  }, [all, url.q, url.statuses, url.sort, url.dir, columns, ctx]);

  // 검색: 입력은 바로 보이고 URL 에는 잠깐 멈췄을 때 반영한다. 우리가 보낸 값의 메아리로는 입력을 덮지 않는다.
  const [text, setText] = useState(url.q);
  const [syncedQ, setSyncedQ] = useState(url.q);
  const [pushedQ, setPushedQ] = useState(url.q);
  if (syncedQ !== url.q) {
    setSyncedQ(url.q);
    if (url.q !== pushedQ) setText(url.q);
  }
  const pushQ = useDebouncedCallback((q: string) => {
    setPushedQ(q);
    update({ q }, { replace: true });
  }, 200);

  const onSelect = useCallback((uid: string, opts?: { replace?: boolean }) => update({ uid }, { replace: opts?.replace ?? false }), [update]);
  const onSort = useCallback((id: string) => update(nextSort({ sort: url.sort, dir: url.dir }, id), { replace: true }), [update, url.sort, url.dir]);
  const changeKind = (k: Kind) => update({ kinds: [k], uid: null, sort: "", dir: "asc", statuses: [] }, { replace: false });
  const toggleStatus = (s: Status) => update({ statuses: url.statuses.includes(s) ? url.statuses.filter((x) => x !== s) : [...url.statuses, s] }, { replace: true });

  // 상세 패널에서 소유자·자식을 누르면 그 종류의 표로 옮겨 간다.
  const onNavigate = useCallback(
    (r: ResourceRef) => {
      const target = groupOfKind(r.kind);
      if (!target) {
        update({ uid: r.uid }, { replace: false });
        return;
      }
      const keepNamespace = url.namespace === null || isClusterScoped(r.kind) || r.namespace === url.namespace ? url.namespace : null;
      void navigate({ pathname: `/resources/${target.key}`, search: carrySearch(url, { namespace: keepNamespace, kinds: [r.kind], uid: r.uid }) });
    },
    [navigate, update, url],
  );

  const filtersActive = url.q !== "" || url.statuses.length > 0;
  const total = query.data?.total ?? 0;
  const showDetail = url.uid !== null;
  const canCreate = live && CREATE_KINDS.some((k) => k === kind);

  return (
    <div className="relative flex h-full min-h-0 min-w-0">
      <section className="flex h-full min-w-0 flex-1 flex-col bg-surface">
        <h2 className="sr-only">
          {group.label}, {kindLabel(kind)}
        </h2>
        <div className="flex shrink-0 flex-col gap-2.5 border-b border-line px-5 py-3">
          <KindTabs group={group} kinds={kinds} active={kind} counts={counts} pending={pending} onChange={changeKind} />
          <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
            <div className="relative w-[320px] max-w-full">
              <SearchIcon width={15} height={15} className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2 text-ink-3" />
              <input
                type="search"
                value={text}
                onChange={(e) => {
                  setText(e.target.value);
                  pushQ(e.target.value);
                }}
                placeholder={SEARCH_HINT}
                title="이름, 라벨(app=web, l:!canary), 어노테이션(a:키=값, 값의 * 는 아무 글자), image:이미지, node:노드. 빈칸으로 나눈 것이 모두 맞아야 나온다."
                aria-label={`${kindLabel(kind)} 찾기`}
                className="h-9 w-full rounded-md border border-line-strong bg-surface pr-2 pl-8 text-sm placeholder:text-ink-3 hover:border-ink-3"
              />
            </div>
            <SearchNote parsed={parsed} />
            {hasStatus ? (
              <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="상태로 거르기">
                {STATUS_ORDER.filter((s) => statusCounts[s] > 0 || url.statuses.includes(s)).map((s) => {
                  const active = url.statuses.includes(s);
                  return (
                    <button
                      key={s}
                      type="button"
                      aria-pressed={active}
                      onClick={() => toggleStatus(s)}
                      className={`tnum inline-flex h-8 shrink-0 items-center gap-1.5 rounded-full border px-2.5 text-xs font-semibold ${
                        active ? `border-current ${STATUS_SOFT_BG[s]} ${STATUS_TEXT[s]}` : "border-line text-ink-2 hover:bg-raised"
                      }`}
                    >
                      <StatusIcon status={s} size={14} decorative />
                      {STATUS_LABEL[s]} {statusCounts[s]}
                    </button>
                  );
                })}
              </div>
            ) : null}
            {kind === "ReplicaSet" ? (
              <Toggle checked={showOld} onChange={setShowOld} title="지난 배포가 남긴, Pod 이 없는 ReplicaSet. 그래프와 목록, 상세에도 함께 적용됩니다">
                이전 버전{oldHidden > 0 ? ` (${oldHidden.toLocaleString("ko-KR")}개 숨김)` : ""}
              </Toggle>
            ) : null}
            <span className="tnum ml-auto flex items-center gap-3 text-sm text-ink-2">
              {query.data ? (
                <span>
                  {filtersActive || oldHidden > 0 ? `${rows.length.toLocaleString("ko-KR")}개 표시, ` : ""}전체 {total.toLocaleString("ko-KR")}개
                  {!isClusterScoped(kind) && url.namespace ? ` (${namespaceLabel(url.namespace)})` : ""}
                  {isClusterScoped(kind) && url.namespace ? " (네임스페이스에 속하지 않아 전부 표시)" : ""}
                </span>
              ) : null}
              {query.data?.truncated ? <span className="font-semibold text-st-degraded">앞의 {query.data.items.length.toLocaleString("ko-KR")}개만 불러옴</span> : null}
              {query.isError && query.data ? <span className="font-semibold text-st-error">갱신 실패, 이전 결과 표시 중</span> : null}
              {canCreate ? (
                <Link to={{ pathname: "/create", search: withKind(carrySearch({ ...url, at: null }), kind) }} className="inline-flex h-8 shrink-0 items-center rounded-md bg-primary px-3 text-sm font-bold text-primary-ink hover:opacity-90">
                  만들기
                </Link>
              ) : null}
            </span>
          </div>
        </div>

        <div id="resource-table-panel" role="tabpanel" aria-label={`${kind} 목록`} className="flex min-h-0 flex-1 flex-col">
          {query.isPending ? (
            <SkeletonRows rows={14} height={ROW_HEIGHT} />
          ) : query.isError && !query.data ? (
            <ErrorState error={query.error} onRetry={() => void query.refetch()} />
          ) : rows.length === 0 ? (
            filtersActive ? (
              <EmptyState
                title={`조건에 맞는 ${kindLabel(kind)} 이(가) 없습니다`}
                hint="검색어나 상태 필터를 풀어 보세요."
                action={
                  <button
                    type="button"
                    onClick={() => {
                      setText("");
                      update({ q: "", statuses: [] }, { replace: true });
                    }}
                    className="inline-flex h-9 items-center gap-1.5 rounded-md border border-line-strong px-3 text-sm font-bold hover:bg-raised"
                  >
                    <CloseIcon width={14} height={14} />
                    필터 모두 지우기
                  </button>
                }
              />
            ) : (
              <EmptyState
                title={`${url.at ? "이 시점에 " : ""}${kindLabel(kind)} 이(가) 없습니다`}
                hint={
                  oldHidden > 0 ? `이전 버전 ${oldHidden}개를 숨겼습니다. 위의 '이전 버전' 을 켜면 보입니다.` :
                  url.namespace === CLUSTER_NAMESPACE_PARAM && !isClusterScoped(kind)
                    ? "이 종류는 네임스페이스 안에 있습니다. 위에서 네임스페이스를 '전체' 로 바꿔 보세요."
                    : url.namespace && !isClusterScoped(kind)
                      ? `${namespaceLabel(url.namespace)} 네임스페이스에는 수집된 ${kindLabel(kind)} 이(가) 없습니다.`
                      : kind === "Ingress" && ((counts.get("Gateway")?.total ?? 0) > 0 || (counts.get("HTTPRoute")?.total ?? 0) > 0)
                        ? "수집된 Ingress 가 없습니다. Gateway API 를 쓰고 있으니 들어오는 경로는 Gateway 와 HTTPRoute 탭에서 보세요."
                        : "수집된 것이 없습니다."
                }
              />
            )
          ) : (
            <ResourceTable rows={rows} columns={columns} ctx={ctx} label={`${kind} 표`} selectedUid={url.uid} sort={url.sort} dir={url.dir} onSort={onSort} onSelect={onSelect} />
          )}
        </div>
      </section>

      {showDetail && wide ? (
        // 표를 덮는다: 표 폭이 바뀌지 않아 칸이 흔들리지 않는다
        <>
          <aside aria-label="리소스 상세" className="slide-in absolute inset-y-0 right-0 z-20 flex h-full max-w-[60%] bg-surface shadow-pop" style={{ width: rightW }}>
            <ResizeHandle label="상세 패널 너비" side="right" width={rightW} min={RIGHT.min} max={RIGHT.max} onChange={setRightW} />
            <div className="min-w-0 flex-1">
              <DetailPanel onNavigate={onNavigate} graphLink />
            </div>
          </aside>
        </>
      ) : null}
      {showDetail && !wide ? (
        <div className="absolute inset-0 z-30 flex justify-end">
          <button type="button" aria-label="상세 닫기" className="absolute inset-0 cursor-default bg-scrim" onClick={() => update({ uid: null }, { replace: false })} />
          <aside role="dialog" aria-label="리소스 상세" className="slide-in relative h-full w-[min(460px,94vw)] border-l border-line shadow-pop">
            <DetailPanel onNavigate={onNavigate} graphLink />
          </aside>
        </div>
      ) : null}
    </div>
  );
}

/** 구성의 Secret 탭: 저장하지 않고 그때 읽으므로 KubeScope 가 설치된 클러스터에서만. */
function ConfigSecrets() {
  const [url] = useUrlState();
  const cluster = useCluster();
  if (cluster !== "") return <EmptyState title="다른 클러스터의 Secret 은 여기서 볼 수 없습니다" hint="Secret 은 저장하지 않고 누를 때 읽습니다. 지금 값은 KubeScope 가 설치된 클러스터에서만 읽습니다." />;
  return (
    <div className="h-full overflow-auto">
      <SecretsView namespace={url.namespace} q="" />
    </div>
  );
}

/** 종류 표 대신 보여 주는 화면 (클러스터의 개요와 구성 요소, 설치된 프로그램, 구성의 Secret). 탭 줄은 종류 표와 같다. */
function PageView({ group, page }: { group: ResourceGroup; page: string }) {
  const [, update] = useUrlState();
  const { kinds, counts, pending } = useGroupKinds(group, null);
  const changeKind = (k: Kind) => update({ kinds: [k], uid: null, sort: "", dir: "asc", statuses: [] }, { replace: false });
  return (
    <section className="flex h-full min-h-0 min-w-0 flex-col bg-surface">
      {group.key === "operators" ? null : (
        <div className="shrink-0 border-b border-line px-5 py-3">
          <KindTabs group={group} kinds={kinds} active={null} activePage={page} counts={counts} pending={pending} onChange={changeKind} />
        </div>
      )}
      <div id="resource-table-panel" role={group.key === "operators" ? undefined : "tabpanel"} aria-label={GROUP_PAGES[group.key]?.find((p) => p.key === page)?.label} className="min-h-0 flex-1">
        <Suspense fallback={<SkeletonRows rows={10} />}>
          {page === "secrets" ? <ConfigSecrets /> : page === "installed" ? <ClusterComponents /> : page === "addons" ? <AddonsView /> : <ClusterOverview />}
        </Suspense>
      </div>
    </section>
  );
}

export default function ResourcesPage() {
  const { group: groupKey } = useParams();
  const [url] = useUrlState();
  const [sp] = useSearchParams();
  const group = findGroup(groupKey);
  if (!group) return <Navigate to={{ pathname: "/resources/workloads", search: carrySearch(url) }} replace />;
  const wanted = url.kinds[0];
  const pages = GROUP_PAGES[group.key] ?? [];
  if (pages.length > 0 && !(wanted && group.kinds.includes(wanted))) {
    const view = sp.get("view");
    const page = pages.find((p) => p.key === view)?.key ?? pages.find((p) => !p.after)?.key;
    if (page) return <PageView key={`${group.key}/page:${page}`} group={group} page={page} />;
  }
  const kind = wanted && group.kinds.includes(wanted) ? wanted : (group.kinds[0] as Kind);
  // 종류가 바뀌면 검색 입력 같은 표 안의 상태를 새로 시작한다.
  return <Table key={`${group.key}/${kind}`} group={group} kind={kind} />;
}
