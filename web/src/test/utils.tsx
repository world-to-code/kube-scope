import type { ReactElement } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render } from "@testing-library/react";
import { createMemoryRouter, MemoryRouter, RouterProvider, useLocation } from "react-router";
import { vi } from "vitest";
import { LeaveGuard } from "../components/LeaveGuard";

function LocationProbe() {
  const loc = useLocation();
  return <output data-testid="location">{loc.pathname + loc.search}</output>;
}

export function renderApp(ui: ReactElement, initialEntry = "/explore") {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[initialEntry]}>
        {ui}
        <LocationProbe />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

/** 앱처럼 떠나기 전에 묻는다. router 로 메뉴와 앞뒤 이동을 대신한다. */
export function renderGuarded(ui: ReactElement, entries: string[]) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
  const router = createMemoryRouter([{ path: "*", element: <><LeaveGuard />{ui}<LocationProbe /></> }], { initialEntries: entries });
  const view = render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return { ...view, router };
}

/** 경로(질의 제외)별로 JSON 을 돌려주는 fetch 대역. 부른 URL 을 기록한다. */
export function stubFetch(routes: Record<string, (url: URL, init?: RequestInit) => unknown>) {
  const calls: string[] = [];
  const fn = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input), "http://test.local");
    calls.push(url.pathname + url.search);
    const handler = routes[url.pathname];
    if (!handler) return new Response(JSON.stringify({ error: { code: "not_found", message: `없는 경로: ${url.pathname}` } }), { status: 404 });
    return new Response(JSON.stringify(await handler(url, init)), { status: 200, headers: { "Content-Type": "application/json" } });
  });
  vi.stubGlobal("fetch", fn);
  return { calls, fn };
}
