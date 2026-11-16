import { type CanActivate, type ExecutionContext, Inject, Injectable } from "@nestjs/common";
import { CSRF_HEADER } from "@nexus/contracts";
import type { Request } from "express";
import { CONFIG, type NexusConfig } from "../infra/config/config.js";
import { forbiddenOrigin } from "./errors.js";

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

/**
 * DNS-rebinding + CSRF guard (research R12):
 *  - `Host` must be one of the configured loopback hosts (blocks DNS rebinding);
 *  - a present `Origin` must be an allowed loopback origin;
 *  - mutating requests must carry `X-Nexus-CSRF: 1`.
 * Failures are `403 FORBIDDEN_ORIGIN`. Runs before the session guard so unauthenticated probes learn nothing.
 */
@Injectable()
export class OriginCsrfGuard implements CanActivate {
  constructor(@Inject(CONFIG) private readonly config: NexusConfig) {}

  canActivate(context: ExecutionContext): boolean {
    const req = context.switchToHttp().getRequest<Request>();
    checkHostAndOrigin(this.config, req.headers.host, req.headers.origin);
    if (!SAFE_METHODS.has(req.method.toUpperCase()) && req.headers[CSRF_HEADER] !== "1") {
      throw forbiddenOrigin(`Missing ${CSRF_HEADER}: 1 header on a mutating request`);
    }
    return true;
  }
}

/** Shared by HTTP and WebSocket upgrade checks. */
export function checkHostAndOrigin(config: NexusConfig, host: string | undefined, origin: string | undefined): void {
  if (!host || !config.allowedHosts.includes(host.toLowerCase())) throw forbiddenOrigin("Host header not allowed");
  if (origin !== undefined && !config.allowedOrigins.includes(origin.toLowerCase())) throw forbiddenOrigin("Origin not allowed");
}

export function isOriginAllowed(config: NexusConfig, host: string | undefined, origin: string | undefined): boolean {
  try {
    checkHostAndOrigin(config, host, origin);
    return true;
  } catch {
    return false;
  }
}
