/** 화면 코드를 받는 함수. 라우터가 늦게 부르고, 메뉴는 누르기 전에 미리 부른다. */
export const PAGES = {
  overview: () => import("./features/overview/OverviewPage"),
  explore: () => import("./features/explorer/ExplorerPage"),
  resources: () => import("./features/resources/ResourcesPage"),
  browse: () => import("./features/browse/BrowsePage"),
  rollouts: () => import("./features/rollouts/RolloutsPage"),
  incidents: () => import("./features/incidents/IncidentsPage"),
  security: () => import("./features/security/SecurityPage"),
  network: () => import("./features/security/NetworkPage"),
  access: () => import("./features/access/AccessPage"),
  settings: () => import("./features/settings/SettingsPage"),
  audit: () => import("./features/audit/AuditPage"),
  inspect: () => import("./features/inspect/Workspace"),
  channels: () => import("./features/channels/ChannelsPage"),
  fixes: () => import("./features/fixes/FixesPage"),
  terminal: () => import("./features/terminal/TerminalPage"),
  cost: () => import("./features/cost/CostPage"),
  siem: () => import("./features/siem/SIEMPage"),
  clusters: () => import("./features/clusters/ClustersPage"),
} as const;

const asked = new Set<string>();
let quiet = 0;

/** 미리 받는 중인가. 이때의 실패(배포로 옛 파일이 사라짐)로는 화면을 다시 불러오지 않는다. */
export const preloading = () => quiet > 0;

/** 주소의 첫 칸에 맞는 화면 코드를 미리 받는다. 실패하면 그 화면을 열 때 다시 받는다. */
export function preloadPage(pathname: string): void {
  const key = pathname.split("/")[1] || "overview";
  if (!Object.hasOwn(PAGES, key) || asked.has(key)) return;
  asked.add(key);
  quiet += 1;
  PAGES[key as keyof typeof PAGES]()
    .catch(() => asked.delete(key))
    .finally(() => {
      quiet -= 1;
    });
}
