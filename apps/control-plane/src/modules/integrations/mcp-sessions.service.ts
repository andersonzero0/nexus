import { createHash } from "node:crypto";
import { Inject, Injectable, type OnApplicationShutdown } from "@nestjs/common";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport, StreamableHTTPError } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { ErrorCode, McpError } from "@modelcontextprotocol/sdk/types.js";
import type { IntegrationStatus } from "@nexus/contracts";
import { eq } from "drizzle-orm";
import { CRYPTO, type CryptoService } from "../../infra/crypto/crypto.service.js";
import { DATABASE, type Database } from "../../infra/db/client.js";
import { integrations } from "../../infra/db/schema/index.js";
import { RedactionService } from "../../infra/redaction/redaction.module.js";
import { McpCallError, McpInvalidOutputError, McpUnreachableError, type McpBlock, type McpCallRequest, type McpCallResult, type McpPort } from "./mcp.port.js";

const CONNECT_TIMEOUT_MS = 5000;
/** The SDK's JSON-RPC code for a request that did not finish in time, as a plain number. */
const REQUEST_TIMEOUT: number = ErrorCode.RequestTimeout;

/** A tool as `tools/list` reported it. UNTRUSTED: the service validates and bounds it before it is stored. */
export interface DiscoveredTool {
  readonly name: string;
  readonly description?: string | undefined;
  readonly inputSchema: Record<string, unknown>;
  readonly outputSchema?: Record<string, unknown> | undefined;
  readonly idempotentHint?: boolean | undefined;
  readonly readOnlyHint?: boolean | undefined;
}

interface Session {
  readonly client: Client;
  readonly fingerprint: string;
  /** Tool names the SDK has learned (it validates `structuredContent` against the `outputSchema` it saw in `tools/list`). */
  readonly names: Set<string>;
}

interface Record_ {
  readonly id: string;
  readonly url: string;
  readonly secret: string | null;
  readonly fingerprint: string;
}

/**
 * The control plane's MCP client (research R17): one Streamable HTTP session per integration, opened lazily and dropped on
 * any transport failure. Everything the server sends is untrusted data. Redirects are never followed, and the bearer token
 * (decrypted only here) is registered with the redactor so it can never reach a log, an event or an audit record.
 */
@Injectable()
export class McpSessions implements McpPort, OnApplicationShutdown {
  private readonly sessions = new Map<string, Session>();
  /** Set by `IntegrationsService`: mirrors what a call learned about the server onto the integration and its resource. */
  statusSink: ((integrationId: string, status: IntegrationStatus, reason: string | null) => Promise<void>) | undefined;

  constructor(
    @Inject(DATABASE) private readonly db: Database,
    @Inject(CRYPTO) private readonly crypto: CryptoService,
    @Inject(RedactionService) private readonly redaction: RedactionService,
  ) {}

  async onApplicationShutdown(): Promise<void> {
    await Promise.all([...this.sessions.keys()].map((id) => this.close(id)));
  }

  private async record(integrationId: string): Promise<Record_> {
    const row = (await this.db.select().from(integrations).where(eq(integrations.id, integrationId)).limit(1))[0];
    if (!row) throw new McpUnreachableError("the integration no longer exists", "error");
    const secret = row.authCiphertext && row.keyVersion !== null ? this.crypto.decrypt({ ciphertext: row.authCiphertext, keyVersion: row.keyVersion }) : null;
    if (secret) this.redaction.registerSecret(secret); // idempotent per value; lives as long as the process
    return { id: row.id, url: row.url, secret, fingerprint: createHash("sha256").update(`${row.url}\n${secret ?? ""}`).digest("hex") };
  }

  private async session(rec: Record_, signal?: AbortSignal): Promise<Session> {
    const cached = this.sessions.get(rec.id);
    if (cached?.fingerprint === rec.fingerprint) return cached;
    if (cached) await this.close(rec.id);
    const client = new Client({ name: "nexus-control-plane", version: "0.0.0" });
    const transport = new StreamableHTTPClientTransport(new URL(rec.url), {
      requestInit: { redirect: "error", headers: rec.secret ? { authorization: `Bearer ${rec.secret}` } : {} },
    });
    try {
      await client.connect(transport, { timeout: CONNECT_TIMEOUT_MS, ...(signal ? { signal } : {}) });
    } catch (e) {
      await client.close().catch(() => undefined);
      throw await this.classify(rec.id, e);
    }
    const session: Session = { client, fingerprint: rec.fingerprint, names: new Set() };
    this.sessions.set(rec.id, session);
    return session;
  }

  private async list(session: Session, signal?: AbortSignal): Promise<DiscoveredTool[]> {
    const out: DiscoveredTool[] = [];
    let cursor: string | undefined;
    for (let page = 0; page < 20; page++) {
      const r = await session.client.listTools(cursor ? { cursor } : undefined, { timeout: CONNECT_TIMEOUT_MS, ...(signal ? { signal } : {}) });
      for (const t of r.tools) {
        out.push({
          name: t.name,
          description: t.description,
          inputSchema: t.inputSchema,
          outputSchema: t.outputSchema,
          idempotentHint: t.annotations?.idempotentHint,
          readOnlyHint: t.annotations?.readOnlyHint,
        });
      }
      cursor = r.nextCursor;
      if (!cursor) break;
    }
    session.names.clear();
    for (const t of out) session.names.add(t.name);
    return out;
  }

  /** The `instructions` the server returned at `initialize` (untrusted text), or undefined. Needs a session opened by `discover`. */
  instructionsOf(integrationId: string): string | undefined {
    return this.sessions.get(integrationId)?.client.getInstructions();
  }

  async close(integrationId: string): Promise<void> {
    const s = this.sessions.get(integrationId);
    this.sessions.delete(integrationId);
    await s?.client.close().catch(() => undefined);
  }

  /** Turns a transport failure into the right typed error, drops the session and reports the status it implies. */
  private async classify(integrationId: string, e: unknown): Promise<McpUnreachableError> {
    await this.close(integrationId);
    const code = e instanceof StreamableHTTPError ? e.code : undefined;
    if (code === 401 || code === 403 || (e instanceof Error && e.name === "UnauthorizedError")) {
      await this.statusSink?.(integrationId, "unauthorized", "the server rejected the credentials");
      return new McpUnreachableError("the MCP server rejected the credentials", "unauthorized");
    }
    const net = (e as NodeJS.ErrnoException & { cause?: { code?: string } }).cause?.code ?? (e as NodeJS.ErrnoException).code;
    const reason = net === "ECONNREFUSED" || net === "ECONNRESET" || net === "ENOTFOUND" || net === "UND_ERR_SOCKET" || (e instanceof McpError && e.code === REQUEST_TIMEOUT) || (e instanceof Error && /fetch failed|timed out|abort/i.test(e.message)) ? "unreachable" : "error";
    await this.statusSink?.(integrationId, reason === "unreachable" ? "disconnected" : "error", reason === "unreachable" ? "the server is not reachable" : "the server did not speak MCP");
    return new McpUnreachableError(reason === "unreachable" ? "the MCP server is not reachable" : "the MCP server answered in a way this platform cannot use", reason);
  }

  /** `tools/list`; throws `McpUnreachableError`. Also proves the server is reachable, so it reports `connected`. */
  async discover(integrationId: string): Promise<DiscoveredTool[]> {
    const rec = await this.record(integrationId);
    const session = await this.session(rec);
    try {
      const out = await this.list(session);
      await this.statusSink?.(integrationId, "connected", null);
      return out;
    } catch (e) {
      throw await this.classify(integrationId, e);
    }
  }

  /** Cheap liveness check for the periodic sync. */
  async ping(integrationId: string): Promise<void> {
    const rec = await this.record(integrationId);
    const { client } = await this.session(rec);
    try {
      await client.ping({ timeout: CONNECT_TIMEOUT_MS });
      await this.statusSink?.(integrationId, "connected", null);
    } catch (e) {
      throw await this.classify(integrationId, e);
    }
  }

  /** `tools/call`. Output validation against `outputSchema` is done by the SDK; its refusal is `MCP_INVALID_OUTPUT`. */
  async call(req: McpCallRequest): Promise<McpCallResult> {
    const rec = await this.record(req.integrationId);
    const session = await this.session(rec, req.signal);
    const { client } = session;
    try {
      // the SDK learns each tool's outputSchema from `tools/list` (needed to validate structuredContent)
      if (!session.names.has(req.name)) await this.list(session, req.signal);
      const r = await client.callTool({ name: req.name, arguments: req.args }, undefined, { timeout: req.timeoutMs, signal: req.signal });
      await this.statusSink?.(req.integrationId, "connected", null);
      return { isError: r["isError"] === true, content: Array.isArray(r["content"]) ? (r["content"] as McpBlock[]) : [], ...(r["structuredContent"] !== undefined ? { structuredContent: r["structuredContent"] } : {}) };
    } catch (e) {
      if (req.signal.aborted) throw e;
      if (e instanceof McpError) {
        if (e.code === REQUEST_TIMEOUT) throw new McpCallError(`the MCP server did not answer within ${String(Math.round(req.timeoutMs / 1000))} s`, "TOOL_TIMEOUT");
        if (/output schema|structured content/i.test(e.message)) throw new McpInvalidOutputError(e.message.replace(/^MCP error -?\d+:\s*/, ""));
        throw new McpCallError(e.message.replace(/^MCP error -?\d+:\s*/, ""), "MCP_ERROR");
      }
      throw await this.classify(req.integrationId, e);
    }
  }
}
