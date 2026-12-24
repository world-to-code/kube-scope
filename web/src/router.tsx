import { lazy, useEffect } from "react";
import {
  createBrowserRouter,
  Link,
  Navigate,
  useLocation,
  useRouteError,
} from "react-router";
import { AppShell } from "./components/AppShell";
import { LeaveGuard } from "./components/LeaveGuard";
import { EmptyState, ErrorState } from "./components/States";
import { isStaleChunk, reloadOnce } from "./lib/staleBuild";

function RouteError() {
  const error = useRouteError();
  const stale = isStaleChunk(error);
  useEffect(() => {
    if (stale) reloadOnce();
  }, [stale]);
  return (
    <div className="flex h-full items-center justify-center">
      <ErrorState
        title={stale ? "새 버전이 배포되어 화면 파일이 바뀌었습니다. 다시 시도를 누르세요" : "화면을 그리다가 문제가 생겼습니다"}
        error={error}
        onRetry={() => window.location.reload()}
      />
    </div>
  );
}

/** 예전 "클러스터 정보" 주소. 클러스터 탭의 개요로 옮겼다 (12-03). */
function ClusterRedirect() {
  const { search } = useLocation();
  return <Navigate to={{ pathname: "/resources/cluster", search }} replace />;
}

function NotFound() {
  return (
    <div className="flex h-full items-center justify-center">
      <EmptyState
        title="없는 주소입니다"
        hint="주소가 바뀌었거나 잘못 적혔습니다. 위 찾기(⌘K)로 화면이나 리소스를 찾을 수 있습니다."
        action={
          <Link to="/" className="inline-flex h-9 items-center rounded-md border border-line-strong bg-surface px-3 text-sm font-bold text-ink hover:bg-raised">
            개요로 가기
          </Link>
        }
      />
    </div>
  );
}

// 화면 단위로 코드를 나눈다. 그래프 라이브러리는 탐색기 안에서 한 번 더 늦게 불러온다.
// (AppShell 의 Suspense 가 받으므로, 화면 코드를 받는 동안에도 상단 바와 시간 막대는 보인다.)
const OverviewPage = lazy(() => import("./features/overview/OverviewPage"));
const ExplorerPage = lazy(() => import("./features/explorer/ExplorerPage"));
const ResourcesPage = lazy(() => import("./features/resources/ResourcesPage"));
const BrowsePage = lazy(() => import("./features/browse/BrowsePage"));
const RolloutPage = lazy(() => import("./features/rollouts/RolloutPage"));
const RolloutsPage = lazy(() => import("./features/rollouts/RolloutsPage"));
const IncidentPage = lazy(() => import("./features/incidents/IncidentPage"));
const IncidentsPage = lazy(() => import("./features/incidents/IncidentsPage"));
const SecurityPage = lazy(() => import("./features/security/SecurityPage"));
const NetworkPage = lazy(() => import("./features/security/NetworkPage"));
const PolicyDetailPage = lazy(() => import("./features/security/PolicyDetail"));
const AccessPage = lazy(() => import("./features/access/AccessPage"));
const SettingsPage = lazy(() => import("./features/settings/SettingsPage"));
const AuditPage = lazy(() => import("./features/audit/AuditPage"));
const InspectPage = lazy(() => import("./features/inspect/InspectPage"));
const CreatePage = lazy(() => import("./features/inspect/CreatePage"));
const Workspace = lazy(() => import("./features/inspect/Workspace"));
const LogsRedirect = lazy(() =>
  import("./features/inspect/Workspace").then((m) => ({
    default: m.LogsRedirect,
  })),
);
const ReplayPage = lazy(() => import("./features/replay/ReplayPage"));
const ChannelsPage = lazy(() => import("./features/channels/ChannelsPage"));
const FixesPage = lazy(() => import("./features/fixes/FixesPage"));
const FindPage = lazy(() => import("./features/links/FindPage"));
const TerminalPage = lazy(() => import("./features/terminal/TerminalPage"));
const CostPage = lazy(() => import("./features/cost/CostPage"));
const SIEMPage = lazy(() => import("./features/siem/SIEMPage"));
const ClustersPage = lazy(() => import("./features/clusters/ClustersPage"));
const ChatLinkPage = lazy(() => import("./features/access/ChatLinkPage"));

// 하위 경로에 올릴 때(예: 데모의 /kube-scope/demo/) 빌드의 base 를 그대로 따른다. 보통은 "/".
const basename = import.meta.env.BASE_URL.replace(/\/$/, "") || "/";

export const router = createBrowserRouter(
  [
    {
      element: (
        <>
          <LeaveGuard />
          <AppShell />
        </>
      ),
      errorElement: <RouteError />,
      children: [
        { index: true, element: <OverviewPage /> },
        { path: "explore", element: <ExplorerPage /> },
        { path: "resources/:group?", element: <ResourcesPage /> },
        { path: "browse", element: <BrowsePage /> },
        { path: "incidents", element: <IncidentsPage /> },
        { path: "incidents/:id", element: <IncidentPage /> },
        { path: "rollouts", element: <RolloutsPage /> },
        { path: "rollouts/:id", element: <RolloutPage /> },
        { path: "replay/:uid", element: <ReplayPage /> },
        {
          path: "inspect",
          element: <Workspace />,
          children: [{ path: ":uid", element: <InspectPage /> }],
        },
        { path: "find", element: <FindPage /> },
        { path: "cluster", element: <ClusterRedirect /> },
        { path: "create", element: <CreatePage /> },
        { path: "logs", element: <LogsRedirect /> },
        { path: "security", element: <SecurityPage /> },
        { path: "network", element: <NetworkPage /> },
        { path: "network/policies/:ns/:name", element: <PolicyDetailPage /> },
        { path: "channels/:id?", element: <ChannelsPage /> },
        { path: "fixes/:id?", element: <FixesPage /> },
        { path: "access", element: <AccessPage /> },
        { path: "settings", element: <SettingsPage /> },
        { path: "audit", element: <AuditPage /> },
        { path: "terminal", element: <TerminalPage /> },
        { path: "cost", element: <CostPage /> },
        { path: "siem", element: <SIEMPage /> },
        { path: "clusters", element: <ClustersPage /> },
        { path: "link/chat", element: <ChatLinkPage /> },
        { path: "*", element: <NotFound /> },
      ],
    },
  ],
  { basename },
);
