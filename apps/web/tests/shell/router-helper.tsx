import { createMemoryHistory, createRootRoute, createRouter, RouterProvider } from "@tanstack/react-router";
import { render } from "@testing-library/react";
import type { ReactNode } from "react";

/** Renders `ui` as the root route component of a memory router located at `path`; resolves once the first match is committed. */
window.scrollTo = () => undefined;

export async function renderAt(path: string, ui: ReactNode) {
  const rootRoute = createRootRoute({ component: () => <>{ui}</> });
  const router = createRouter({ routeTree: rootRoute, history: createMemoryHistory({ initialEntries: [path] }), scrollRestoration: false });
  await router.load();
  return render(<RouterProvider router={router} />);
}
