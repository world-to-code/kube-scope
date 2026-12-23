import { Attention } from "./Attention";
import { ClusterStrip, Components, NodeTable, ResourceUse, SecurityGlance, StorageCerts, Workloads } from "./ClusterGlance";
import { Namespaces } from "./Namespaces";
import { PassedWarnings } from "./PassedWarnings";
import { Problems } from "./Problems";
import { RecentDeploys } from "./RecentDeploys";
import { Summary } from "./Summary";
import { WarningChart } from "./WarningChart";

/** 맨 위는 클러스터 한 줄(버전·노드·크기), 다음은 숫자 요약. 왼쪽은 지금 볼 것(문제, 문제 있는 네임스페이스), 오른쪽은 최근 흐름(경고, 배포, 지나간 경고). 같은 문제를 두 번 적지 않는다. */
export default function OverviewPage() {
  return (
    <div className="h-full overflow-y-auto">
      <div className="stagger mx-auto flex max-w-[1560px] flex-col gap-4 px-4 py-5 sm:px-6">
        <ClusterStrip />
        <Summary />
        <Attention />
        <div className="grid grid-cols-1 items-start gap-4 xl:grid-cols-[minmax(0,2fr)_minmax(320px,1fr)]">
          <div className="flex min-w-0 flex-col gap-4">
            <Problems />
            <ResourceUse />
            <NodeTable />
            <Workloads />
            <Namespaces />
          </div>
          <div className="flex min-w-0 flex-col gap-4">
            <WarningChart />
            <RecentDeploys />
            <SecurityGlance />
            <StorageCerts />
            <Components />
            <PassedWarnings />
          </div>
        </div>
      </div>
    </div>
  );
}
