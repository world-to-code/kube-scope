import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { RouterProvider } from "react-router";
import { getRefresh } from "./lib/refresh";
import { router } from "./router";
import "./styles.css";

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      retry: 1,
      // 탭이 가려져 있으면 갱신을 쉬고, 다시 보이면 낡은 것을 바로 받는다. 자동 갱신을 껐으면 이것도 하지 않는다.
      refetchIntervalInBackground: false,
      refetchOnWindowFocus: () => getRefresh() !== "off",
    },
  },
});

const root = document.getElementById("root");
if (!root) throw new Error("#root 가 없습니다");

createRoot(root).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>
  </StrictMode>,
);
