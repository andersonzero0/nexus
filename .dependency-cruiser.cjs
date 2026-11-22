/** Layer-boundary rules (research R20, constitution Principle III). */
/** @type {import('dependency-cruiser').IConfiguration} */
module.exports = {
  forbidden: [
    {
      name: "web-no-permissions-or-adapters",
      comment: "The SPA must never import permission logic or adapter code.",
      severity: "error",
      from: { path: "^apps/web/" },
      to: { path: ["^packages/domain/src/permissions", "^apps/control-plane/src/modules/adapters"] },
    },
    {
      name: "agent-runtime-no-permissions-or-adapters",
      comment: "Enforcement lives in the control-plane gateway, never in the agent runtime.",
      severity: "error",
      from: { path: "^apps/agent-runtime/" },
      to: { path: ["^packages/domain/src/permissions", "^apps/control-plane/src/modules/adapters"] },
    },
    {
      name: "adapters-only-from-gateway",
      comment: "Only the gateway module may import resource adapters.",
      severity: "error",
      from: { path: "^apps/control-plane/src/", pathNot: ["^apps/control-plane/src/modules/gateway/", "^apps/control-plane/src/modules/adapters/"] },
      to: { path: "^apps/control-plane/src/modules/adapters/" },
    },
    {
      name: "no-mastra-ee",
      comment: "Mastra enterprise (ee/) paths are forbidden.",
      severity: "error",
      from: {},
      to: { path: "(^|/)node_modules/@mastra/[^/]+/(dist/)?ee(/|$)" },
    },
    {
      name: "agent-runtime-no-db",
      comment: "The agent runtime has no database access.",
      severity: "error",
      from: { path: "^apps/agent-runtime/" },
      to: { path: "(^|/)node_modules/(drizzle-orm|drizzle-kit|pg|pg-pool|postgres)(/|$)" },
    },
    {
      name: "contracts-and-domain-framework-free",
      comment: "contracts and domain must not import Nest or React.",
      severity: "error",
      from: { path: "^packages/(contracts|domain)/src/" },
      to: { path: "(^|/)node_modules/(@nestjs|react|react-dom)(/|$)" },
    },
    {
      name: "web-personality-isolated",
      comment: "Spec 002: only the personality module may import piixpal / stick-it-up (ADR-0008).",
      severity: "error",
      from: { path: "^apps/web/", pathNot: "^apps/web/src/shared/personality/" },
      to: { path: "(^|/)node_modules/(piixpal|stick-it-up)(/|$)" },
    },
    {
      name: "web-icons-single-site",
      comment: "Spec 002: lucide-react is imported only by src/shared/ui/icons.ts (ADR-0008).",
      severity: "error",
      from: { path: "^apps/web/", pathNot: "^apps/web/src/shared/ui/icons\\.ts$" },
      to: { path: "(^|/)node_modules/lucide-react(/|$)" },
    },
    {
      name: "conversations-no-adapters-or-permissions",
      comment: "Spec 003: conversations orchestrate executions; they never reach adapters or permission logic.",
      severity: "error",
      from: { path: "^apps/control-plane/src/modules/conversations/" },
      to: {
        path: ["^apps/control-plane/src/modules/adapters/", "^apps/control-plane/src/modules/permissions/"],
      },
    },
    {
      name: "agents-executions-no-conversations",
      comment: "Spec 003: agents and executions expose registries; they never import the conversations module.",
      severity: "error",
      from: { path: ["^apps/control-plane/src/modules/agents/", "^apps/control-plane/src/modules/executions/"] },
      to: { path: "^apps/control-plane/src/modules/conversations/" },
    },
    {
      name: "web-conversations-no-permissions",
      comment: "Spec 003: the conversations UI shows what the server computed; it never imports permission logic.",
      severity: "error",
      from: { path: "^apps/web/src/features/conversations/" },
      to: { path: "^packages/domain/src/permissions" },
    },
    {
      name: "no-circular",
      severity: "error",
      from: {},
      to: { circular: true },
    },
  ],
  options: {
    doNotFollow: { path: "node_modules" },
    tsPreCompilationDeps: true,
    tsConfig: { fileName: "packages/config/tsconfig.base.json" },
    exclude: { path: "(^|/)(dist|node_modules|coverage)/" },
  },
};
