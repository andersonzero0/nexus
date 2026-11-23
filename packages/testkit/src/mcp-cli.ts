// `pnpm testkit:mcp`: a loopback MCP server to register as an integration (quickstart V9).
import { startTestMcpServer } from "./mcp-server.js";

const port = Number(process.env["NEXUS_TEST_MCP_PORT"] ?? 7790);
const bearer = process.env["NEXUS_TEST_MCP_BEARER"];
const instructions = process.env["NEXUS_TEST_MCP_INSTRUCTIONS"];
const server = await startTestMcpServer({ port, ...(bearer ? { bearer } : {}), ...(instructions ? { instructions } : {}) });
process.stderr.write(`test MCP server listening on ${server.url}${bearer ? " (bearer required)" : ""}\n`);
process.once("SIGINT", () => { void server.close().finally(() => process.exit(0)); });
process.once("SIGTERM", () => { void server.close().finally(() => process.exit(0)); });
