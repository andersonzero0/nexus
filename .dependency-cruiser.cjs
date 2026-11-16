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
