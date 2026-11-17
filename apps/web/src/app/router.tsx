import { Button } from "@heroui/react";
import { createRootRoute, createRoute, createRouter } from "@tanstack/react-router";
import { getThemePreference, setThemePreference, type ThemePreference } from "../shared/theme";
import { EmptyState, PageLayout } from "../shared/ui/states";
import { AppLayout } from "./layout";
import { useState } from "react";
import { ApprovalsPage } from "../features/approvals/approvals-page";
import { HomeApprovals } from "../features/approvals/home-approvals";
import { AgentsPage } from "../features/agents/agents-page";
import { ExecutionPage, ExecutionsPage } from "../features/executions/execution-page";
import { EnvironmentsPage } from "../features/environments/environments-page";
import { ProvidersPage } from "../features/providers/providers-page";
import { ResourcesPage } from "../features/resources/resources-page";

const rootRoute = createRootRoute({ component: AppLayout });

const HomePage = () => (
  <PageLayout title="Home" description="Your agents, environments and executions will appear here.">
    <HomeApprovals />
    <EmptyState
      title="Nothing else here yet"
      description="NEXUS is running. Agents, environments and live execution monitoring are in the sidebar."
    />
  </PageLayout>
);

function ThemeControl() {
  const [pref, setPref] = useState<ThemePreference>(getThemePreference());
  return (
    <div role="group" aria-label="Theme" className="flex gap-2">
      {(["system", "light", "dark"] as const).map((p) => (
        <Button
          key={p}
          size="sm"
          variant={pref === p ? "primary" : "secondary"}
          aria-pressed={pref === p}
          onPress={() => {
            setThemePreference(p);
            setPref(p);
          }}
        >
          {p[0]?.toUpperCase()}
          {p.slice(1)}
        </Button>
      ))}
    </div>
  );
}

const SettingsPage = () => (
  <PageLayout title="Settings" description="Appearance and local preferences.">
    <h2 className="mb-2 text-lg font-semibold">Appearance</h2>
    <ThemeControl />
  </PageLayout>
);

const indexRoute = createRoute({ getParentRoute: () => rootRoute, path: "/", component: HomePage });
const settingsRoute = createRoute({ getParentRoute: () => rootRoute, path: "/settings", component: SettingsPage });

const providersRoute = createRoute({ getParentRoute: () => rootRoute, path: "/providers", component: ProvidersPage });
const agentsRoute = createRoute({ getParentRoute: () => rootRoute, path: "/agents", component: AgentsPage });
const executionsRoute = createRoute({ getParentRoute: () => rootRoute, path: "/executions", component: ExecutionsPage });
const environmentsRoute = createRoute({ getParentRoute: () => rootRoute, path: "/environments", component: EnvironmentsPage });
const resourcesRoute = createRoute({ getParentRoute: () => rootRoute, path: "/resources", component: ResourcesPage });
const approvalsRoute = createRoute({ getParentRoute: () => rootRoute, path: "/approvals", component: ApprovalsPage });
const executionRoute = createRoute({ getParentRoute: () => rootRoute, path: "/executions/$executionId", component: ExecutionPage });

const routeTree = rootRoute.addChildren([indexRoute, providersRoute, agentsRoute, executionsRoute, executionRoute, environmentsRoute, resourcesRoute, approvalsRoute, settingsRoute]);

export const router = createRouter({ routeTree, defaultPreload: "intent" });

declare module "@tanstack/react-router" {
  interface Register {
    router: typeof router;
  }
}
