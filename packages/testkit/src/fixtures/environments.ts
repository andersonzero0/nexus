import { randomBytes, randomUUID } from "node:crypto";
import { LINUX_DESKTOP_MANIFEST, type TemplateManifest } from "@nexus/contracts";
import { idOf, type SqlExecutor } from "./sql.js";

export type EnvironmentStatus = "creating" | "running" | "stopping" | "stopped" | "starting" | "restarting" | "failed" | "deleting";
export type ResourceStatus = "available" | "unavailable" | "disconnected" | "unauthorized";

export interface EnvironmentSecrets {
  readonly envAgentToken: string;
  readonly streamPassword: string;
  readonly streamMasterToken: string;
}

/** Turns a secret into stored ciphertext. The default stores the UTF-8 bytes (key version 0): fine for tests that never decrypt. */
export type SecretSealer = (plaintext: string) => { ciphertext: Buffer; keyVersion: number };

const plainSealer: SecretSealer = (plaintext) => ({ ciphertext: Buffer.from(plaintext, "utf8"), keyVersion: 0 });

/** Returns the sole local user's id, creating a placeholder user when none exists (the first release has exactly one). */
export async function ensureOwner(db: SqlExecutor): Promise<string> {
  const existing = await db.query("SELECT id FROM nexus.local_users LIMIT 1");
  if (existing.rows[0]) return idOf(existing.rows[0], "local_users");
  const id = randomUUID();
  await db.query("INSERT INTO nexus.local_users (id, passphrase_hash) VALUES ($1, $2)", [id, "fixture-not-a-real-hash"]);
  return id;
}

export interface SeededEnvironment {
  readonly id: string;
  readonly ownerId: string;
  readonly name: string;
  readonly templateId: string;
  readonly status: EnvironmentStatus;
  readonly secrets: EnvironmentSecrets;
}

export interface SeedEnvironmentOptions {
  readonly ownerId?: string;
  readonly name?: string;
  readonly templateKey?: string;
  readonly status?: EnvironmentStatus;
  readonly statusReason?: string;
  readonly cpuCores?: number;
  readonly memoryMb?: number;
  readonly resolution?: { width: number; height: number } | null;
  readonly containerId?: string;
  readonly networkId?: string;
  readonly secrets?: Partial<EnvironmentSecrets>;
  readonly seal?: SecretSealer;
}

function token(bytes = 24): string {
  return randomBytes(bytes).toString("base64url");
}

/** Marks a template's image as built so environments can be created/started without a real image build. */
export async function markTemplateImageReady(db: SqlExecutor, key = LINUX_DESKTOP_MANIFEST.key, digest = `sha256:${"0".repeat(64)}`): Promise<void> {
  const r = await db.query("UPDATE nexus.environment_templates SET image_status = 'ready', image_digest = $2, image_error = NULL, updated_at = now() WHERE key = $1 RETURNING id", [key, digest]);
  if (r.rows.length === 0) throw new Error(`fixture: no environment template "${key}" (run migrateAndSeed first)`);
}

/** Inserts an environment row directly (no runtime, no container). The template must already be seeded by migrations. */
export async function seedEnvironment(db: SqlExecutor, opts: SeedEnvironmentOptions = {}): Promise<SeededEnvironment> {
  const ownerId = opts.ownerId ?? (await ensureOwner(db));
  const templateKey = opts.templateKey ?? LINUX_DESKTOP_MANIFEST.key;
  const tpl = await db.query("SELECT id FROM nexus.environment_templates WHERE key = $1", [templateKey]);
  const templateId = idOf(tpl.rows[0], `environment template "${templateKey}"`);
  const id = randomUUID();
  const name = opts.name ?? `env-${id.slice(0, 8)}`;
  const status = opts.status ?? "stopped";
  const secrets: EnvironmentSecrets = {
    envAgentToken: opts.secrets?.envAgentToken ?? token(),
    streamPassword: opts.secrets?.streamPassword ?? token(),
    streamMasterToken: opts.secrets?.streamMasterToken ?? token(),
  };
  const seal = opts.seal ?? plainSealer;
  const a = seal(secrets.envAgentToken);
  const p = seal(secrets.streamPassword);
  const m = seal(secrets.streamMasterToken);
  const resolution = opts.resolution === undefined ? LINUX_DESKTOP_MANIFEST.params.resolution.default : opts.resolution;
  await db.query(
    `INSERT INTO nexus.environments
       (id, owner_id, name, template_id, cpu_cores, memory_mb, resolution, status, status_reason, container_id, network_id,
        env_agent_token_ciphertext, stream_password_ciphertext, stream_master_token_ciphertext, key_version, last_started_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb,$8,$9,$10,$11,$12,$13,$14,$15,$16)`,
    [
      id, ownerId, name, templateId,
      opts.cpuCores ?? LINUX_DESKTOP_MANIFEST.params.cpuCores.default,
      opts.memoryMb ?? LINUX_DESKTOP_MANIFEST.params.memoryMb.default,
      resolution === null ? null : JSON.stringify(resolution),
      status, opts.statusReason ?? null, opts.containerId ?? null, opts.networkId ?? null,
      a.ciphertext, p.ciphertext, m.ciphertext, a.keyVersion,
      status === "running" ? new Date() : null,
    ],
  );
  return { id, ownerId, name, templateId, status, secrets };
}

export interface SeededResource {
  readonly id: string;
  readonly type: string;
  readonly name: string;
  readonly capabilities: readonly string[];
}

export interface SeedResourcesOptions {
  /** Default `available` (what the control plane registers when the environment is `running`). */
  readonly resourceStatus?: ResourceStatus;
  /** Manifest to read `exposes` from; default `linux-desktop` 1.0.0. */
  readonly manifest?: TemplateManifest;
  /** Include M2 resources (terminal, filesystem). Default false: M1 registers `desktop` and `browser` only. */
  readonly includeM2?: boolean;
}

/** Registers the resources a template exposes for an environment, as `environments` module T146 does on start. */
export async function seedEnvironmentResources(
  db: SqlExecutor,
  env: Pick<SeededEnvironment, "id" | "ownerId" | "name">,
  opts: SeedResourcesOptions = {},
): Promise<SeededResource[]> {
  const manifest = opts.manifest ?? LINUX_DESKTOP_MANIFEST;
  const out: SeededResource[] = [];
  for (const ex of manifest.exposes) {
    if (ex.milestone === "M2" && !opts.includeM2) continue;
    const id = randomUUID();
    const name = `${env.name} ${ex.name}`;
    await db.query(
      `INSERT INTO nexus.resources (id, owner_id, type, origin_kind, origin_id, name, status, exclusive, capabilities, config)
       VALUES ($1,$2,$3,'environment',$4,$5,$6,$7,$8::jsonb,'{}'::jsonb)`,
      [id, env.ownerId, ex.type, env.id, name, opts.resourceStatus ?? "available", ex.exclusive, JSON.stringify(ex.capabilities)],
    );
    out.push({ id, type: ex.type, name, capabilities: ex.capabilities });
  }
  return out;
}

export interface SeededDesktopEnvironment extends SeededEnvironment {
  readonly resources: readonly SeededResource[];
  readonly desktop: SeededResource;
  readonly browser: SeededResource;
}

/** One call: a `running` environment plus its available `desktop` and `browser` resources. */
export async function seedRunningDesktopEnvironment(db: SqlExecutor, opts: SeedEnvironmentOptions & SeedResourcesOptions = {}): Promise<SeededDesktopEnvironment> {
  const env = await seedEnvironment(db, { ...opts, status: opts.status ?? "running" });
  const resources = await seedEnvironmentResources(db, env, opts);
  const desktop = resources.find((r) => r.type === "desktop");
  const browser = resources.find((r) => r.type === "browser");
  if (!desktop || !browser) throw new Error("fixture: manifest does not expose desktop and browser");
  return { ...env, resources, desktop, browser };
}
