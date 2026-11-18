import { Module } from "@nestjs/common";
import { McpSessions } from "./mcp-sessions.service.js";

/** The MCP client alone, so the gateway can use it without pulling in the integrations REST module. */
@Module({ providers: [McpSessions], exports: [McpSessions] })
export class McpSessionsModule {}
