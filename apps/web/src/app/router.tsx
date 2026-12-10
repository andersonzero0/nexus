import { createRootRoute, createRoute, createRouter, redirect } from "@tanstack/react-router";
import { AppLayout } from "./layout";
import { legacyTarget } from "./legacy-redirects";
import { withSection } from "./section-page";
import { ApprovalsPage } from "../features/approvals/approvals-page";
import { WorkspacePage } from "../features/workspace/workspace-page";
import { HomePage } from "../features/home/home-page";
import { ChatPage } from "../features/chat/chat-page";
import { parseConversationParam, parseOpen } from "../features/workspace/side/open-param";
import { AgentsPage } from "../features/agents/agents-page";
import { ExecutionPage } from "../features/executions/execution-page";
import { HistoryPage } from "../features/history/history-page";
import { AuditPage } from "../features/audit/audit-page";
import { EnvironmentsPage } from "../features/environments/environments-page";
import { SettingsPage } from "../features/settings/settings-page";
import { ProvidersPage } from "../features/providers/providers-page";
import { ResourcesPage } from "../features/resources/resources-page";
import { IntegrationsPage } from "../features/integrations/integrations-page";
import { HostAccessPage } from "../features/host-access/host-access-page";

const rootRoute = createRootRoute({ component: AppLayout });

/** Home is the conversation. Old `/?open=…&conversation=…` links are carried to `/c/<id>` or `/map?open=…`. */
const indexRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/",
  component: HomePage,
  validateSearch: (search: Record<string, unknown>): { open?: unknown; conversation?: unknown } => ({ open: search["open"], conversation: search["conversation"] }),
  beforeLoad: ({ search }) => {
    const target = legacyTarget(search);
    // TanStack Router redirects are thrown by design (a Response-like, not an Error)
    // eslint-disable-next-line @typescript-eslint/only-throw-error
    if (target) throw redirect(target);
  },
});
/** `machine` is the environment a chat opens with on screen (set by Home's machine chip); anything that is not a uuid is dropped. */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const chatRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/c/$conversationId",
  component: ChatPage,
  validateSearch: (search: Record<string, unknown>): { machine?: string } => (typeof search["machine"] === "string" && UUID.test(search["machine"]) ? { machine: search["machine"] } : {}),
});

/** The canvas, until phase 7 removes it. `?open=env:<id>|agent:<id>|res:<id>|models` mirrors the open side panel; anything invalid is dropped (never trusted). */
const mapRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/map",
  component: WorkspacePage,
  validateSearch: (search: Record<string, unknown>): { open?: string; conversation?: string } => {
    const open = parseOpen(search["open"]);
    if (!open) return {};
    const conversation = parseConversationParam(search["conversation"], open);
    return conversation ? { open, conversation } : { open };
  },
});
const settingsRoute = createRoute({ getParentRoute: () => rootRoute, path: "/settings", component: withSection("settings", SettingsPage) });

const providersRoute = createRoute({ getParentRoute: () => rootRoute, path: "/providers", component: withSection("settings", ProvidersPage) });
const agentsRoute = createRoute({ getParentRoute: () => rootRoute, path: "/agents", component: AgentsPage });
const executionsRoute = createRoute({ getParentRoute: () => rootRoute, path: "/executions", component: withSection("activity", HistoryPage) });
const environmentsRoute = createRoute({ getParentRoute: () => rootRoute, path: "/environments", component: withSection("machines", EnvironmentsPage) });
const resourcesRoute = createRoute({ getParentRoute: () => rootRoute, path: "/resources", component: withSection("machines", ResourcesPage) });
const hostRoute = createRoute({ getParentRoute: () => rootRoute, path: "/host", component: withSection("machines", HostAccessPage) });
const integrationsRoute = createRoute({ getParentRoute: () => rootRoute, path: "/integrations", component: withSection("machines", IntegrationsPage) });
const approvalsRoute = createRoute({ getParentRoute: () => rootRoute, path: "/approvals", component: ApprovalsPage });
const auditRoute = createRoute({ getParentRoute: () => rootRoute, path: "/audit", component: withSection("activity", AuditPage) });
const executionRoute = createRoute({ getParentRoute: () => rootRoute, path: "/executions/$executionId", component: withSection("activity", ExecutionPage) });

const routeTree = rootRoute.addChildren([indexRoute, chatRoute, mapRoute, providersRoute, agentsRoute, executionsRoute, executionRoute, environmentsRoute, resourcesRoute, hostRoute, integrationsRoute, approvalsRoute, auditRoute, settingsRoute]);

export const router = createRouter({ routeTree, defaultPreload: "intent" });

declare module "@tanstack/react-router" {
  interface Register {
    router: typeof router;
  }
}
