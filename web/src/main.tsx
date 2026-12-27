import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { QueryCache, QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { RouterProvider } from "react-router";
import { enableBatch } from "./api/batch";
import { ApiError } from "./api/client";
import { accessMeQuery, meQuery } from "./api/queries";
import { LoginGate } from "./features/auth/LoginGate";
import { captureInvite } from "./lib/invite";
import { captureCluster, getCluster } from "./lib/cluster";
import { switchCluster } from "./lib/switchCluster";
import { reloadOnce } from "./lib/staleBuild";
import { getRefresh } from "./lib/refresh";
import { preloadPage, preloading } from "./pages";
import { router } from "./router";
import "./styles.css";

// 배포 뒤 옛 탭이 사라진 화면 파일을 부르면 Vite 가 알린다. 새 버전을 받도록 한 번 다시 불러온다.
window.addEventListener("vite:preloadError", (event) => {
  if (preloading()) return;
  if (reloadOnce()) event.preventDefault();
});

const queryClient: QueryClient = new QueryClient({
  queryCache: new QueryCache({
    // 세션이 끝났으면 로그인 상태를 다시 물어 로그인 화면으로 바꾼다.
    onError: (error) => {
      if (error instanceof ApiError && error.status === 401) void queryClient.invalidateQueries({ queryKey: meQuery().queryKey });
      // 고른 클러스터가 지워졌거나 볼 수 없게 됐으면 자기 클러스터로 돌아간다.
      if (error instanceof ApiError && error.code === "cluster_not_found" && getCluster() !== "") switchCluster("");
    },
  }),
  defaultOptions: {
    queries: {
      retry: 1,
      // 보던 화면으로 돌아오면 앞서 받은 것을 바로 보이고 뒤에서 새로 받는다
      gcTime: 30 * 60_000,
      // 탭이 가려져 있으면 갱신을 쉬고, 다시 보이면 낡은 것을 바로 받는다. 자동 갱신을 껐으면 이것도 하지 않는다.
      refetchIntervalInBackground: false,
      refetchOnWindowFocus: () => getRefresh() !== "off",
    },
  },
});

// 데모 빌드에서만: 백엔드 대신 브라우저 안의 가짜 클러스터가 답한다. 일반 빌드에서는 이 줄이 통째로 빠진다.
if (import.meta.env.MODE === "demo") (await import("./demo/install")).installDemo();

// 화면 하나가 여는 조회들을 요청 하나로 묶는다. 데모의 가짜 클러스터는 묶음을 모른다.
if (import.meta.env.MODE !== "demo") enableBatch("/api/v1");

captureInvite();
captureCluster();

// 로그인 상태와 내 권한을 함께 묻기 시작한다. 로그인 게이트가 차례로 묻으면 첫 화면이 그만큼 늦게 뜬다.
void queryClient.prefetchQuery(meQuery());
void queryClient.prefetchQuery(accessMeQuery());
// 첫 화면의 코드도 로그인 확인을 기다리지 않고 받는다.
preloadPage(window.location.pathname.slice(import.meta.env.BASE_URL.length - 1));

const root = document.getElementById("root");
if (!root) throw new Error("#root 가 없습니다");

createRoot(root).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <LoginGate>
        <RouterProvider router={router} />
      </LoginGate>
    </QueryClientProvider>
  </StrictMode>,
);
