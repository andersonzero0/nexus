import { createHash, randomBytes } from "node:crypto";
import { Inject, Injectable } from "@nestjs/common";
import { DEFAULT_USER_SETTINGS } from "@nexus/contracts";
import { uuidv7 } from "@nexus/domain";
import argon2 from "argon2";
import { and, eq, gt, sql } from "drizzle-orm";
import { NexusError } from "../../common/errors.js";
import { CONFIG, type NexusConfig } from "../../infra/config/config.js";
import { DATABASE, type Database } from "../../infra/db/client.js";
import { localUsers, sessions, userSettings } from "../../infra/db/schema/index.js";
import { AuditService } from "../audit/audit.service.js";
import { FailureRateLimiter } from "./rate-limiter.js";

export interface SessionInfo {
  readonly sessionId: string;
  readonly ownerId: string;
}

const hashToken = (token: string): string => createHash("sha256").update(token).digest("hex");
/** Constant advisory-lock key serializing first-run setup. */
const SETUP_LOCK_KEY = 7_700_001;
const TOUCH_INTERVAL_MS = 60_000;

@Injectable()
export class AuthService {
  private readonly limiter = new FailureRateLimiter(5, 60_000);

  constructor(
    @Inject(DATABASE) private readonly db: Database,
    @Inject(CONFIG) private readonly config: NexusConfig,
    @Inject(AuditService) private readonly audit: AuditService,
  ) {}

  async setupRequired(): Promise<boolean> {
    const rows = await this.db.select({ n: sql<number>`count(*)::int` }).from(localUsers);
    return (rows[0]?.n ?? 0) === 0;
  }

  /** Creates the single local user. Only callable while zero users exist (409 afterwards). */
  async setup(passphrase: string): Promise<string> {
    const hash = await argon2.hash(passphrase, { type: argon2.argon2id });
    return this.db.transaction(async (tx) => {
      await tx.execute(sql`SELECT pg_advisory_xact_lock(${SETUP_LOCK_KEY})`);
      const count = (await tx.select({ n: sql<number>`count(*)::int` }).from(localUsers))[0]?.n ?? 0;
      if (count > 0) throw new NexusError("SETUP_ALREADY_COMPLETE", "Setup already completed");
      const ownerId = uuidv7();
      await tx.insert(localUsers).values({ id: ownerId, passphraseHash: hash });
      await tx.insert(userSettings).values({
        ownerId,
        monitoringQuality: DEFAULT_USER_SETTINGS.monitoring_quality,
        resourceWaitLimitS: DEFAULT_USER_SETTINGS.resource_wait_limit_s,
        approvalExpiryS: DEFAULT_USER_SETTINGS.approval_expiry_s,
        retentionExecutionDays: DEFAULT_USER_SETTINGS.retention_execution_days,
        retentionVisualDays: DEFAULT_USER_SETTINGS.retention_visual_days,
        retentionModelCaptureDays: DEFAULT_USER_SETTINGS.retention_model_capture_days,
        modelCaptureEnabled: DEFAULT_USER_SETTINGS.model_capture_enabled,
      });
      await this.audit.record({ actorKind: "user", actorId: ownerId, action: "auth.setup", targetKind: "user", targetId: ownerId, outcome: "success" }, tx);
      return ownerId;
    });
  }

  /** Verifies the passphrase and returns a fresh raw session token (only its hash is stored). */
  async login(passphrase: string): Promise<{ token: string; maxAgeS: number }> {
    const wait = this.limiter.retryAfterS();
    if (wait > 0) {
      throw new NexusError("RATE_LIMITED", "Too many failed login attempts", { headers: { "Retry-After": String(wait) } });
    }
    // Reserve the attempt as a provisional failure *synchronously*, before any await. Concurrent requests
    // therefore each consume a slot and cannot all slip past the limit while the first verification runs.
    // A successful login clears the reservations via `reset()`.
    this.limiter.recordFailure();
    const user = (await this.db.select().from(localUsers).limit(1))[0];
    // Always run a verification so response time does not reveal whether a user exists.
    const ok = user ? await argon2.verify(user.passphraseHash, passphrase).catch(() => false) : (await argon2.hash(passphrase), false);
    if (!user || !ok) {
      await this.audit.record({ actorKind: "user", action: "auth.login", targetKind: "user", targetId: user?.id ?? null, outcome: "denied" });
      throw new NexusError("UNAUTHENTICATED", "Invalid passphrase");
    }
    this.limiter.reset();
    const token = randomBytes(32).toString("base64url");
    const now = Date.now();
    await this.db.insert(sessions).values({
      id: uuidv7(),
      ownerId: user.id,
      tokenHash: hashToken(token),
      expiresAt: new Date(now + this.config.sessionAbsoluteS * 1000),
    });
    await this.audit.record({ actorKind: "user", actorId: user.id, action: "auth.login", targetKind: "user", targetId: user.id, outcome: "success" });
    return { token, maxAgeS: this.config.sessionAbsoluteS };
  }

  /** Returns the session for a raw token if it is within both the idle and absolute limits. */
  async validate(token: string | undefined): Promise<SessionInfo | null> {
    if (!token) return null;
    const now = new Date();
    const idleCutoff = new Date(now.getTime() - this.config.sessionIdleS * 1000);
    const row = (
      await this.db
        .select()
        .from(sessions)
        .where(and(eq(sessions.tokenHash, hashToken(token)), gt(sessions.expiresAt, now), gt(sessions.lastSeenAt, idleCutoff)))
        .limit(1)
    )[0];
    if (!row) return null;
    if (now.getTime() - row.lastSeenAt.getTime() > TOUCH_INTERVAL_MS) {
      await this.db.update(sessions).set({ lastSeenAt: now }).where(eq(sessions.id, row.id));
    }
    return { sessionId: row.id, ownerId: row.ownerId };
  }

  async logout(sessionId: string, ownerId: string): Promise<void> {
    await this.db.delete(sessions).where(eq(sessions.id, sessionId));
    await this.audit.record({ actorKind: "user", actorId: ownerId, action: "auth.logout", targetKind: "session", targetId: sessionId, outcome: "success" });
  }
}
