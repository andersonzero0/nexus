import { ENVIRONMENT_STATES, IMAGE_STATUSES, type TemplateManifest } from "@nexus/contracts";
import { sql } from "drizzle-orm";
import { boolean, check, index, integer, jsonb, numeric, text, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { bytea, inList, nexus, tstz } from "./_shared.js";
import { localUsers } from "./identity.js";

export const environmentTemplates = nexus.table(
  "environment_templates",
  {
    id: uuid("id").primaryKey(),
    key: text("key").notNull(),
    name: text("name").notNull(),
    description: text("description").notNull().default(""),
    imageRef: text("image_ref").notNull(),
    /** Pinned digest recorded after the image is built/pulled; empty until then. */
    imageDigest: text("image_digest").notNull().default(""),
    manifest: jsonb("manifest").$type<TemplateManifest>().notNull(),
    imageStatus: text("image_status").notNull().default("missing"),
    imageError: text("image_error"),
    createdAt: tstz("created_at").notNull().defaultNow(),
    updatedAt: tstz("updated_at").notNull().defaultNow(),
  },
  (t) => [uniqueIndex("environment_templates_key_uq").on(t.key), check("environment_templates_image_status_chk", inList(t.imageStatus, IMAGE_STATUSES))],
);

export const environments = nexus.table(
  "environments",
  {
    id: uuid("id").primaryKey(),
    ownerId: uuid("owner_id").notNull().references(() => localUsers.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    templateId: uuid("template_id").notNull().references(() => environmentTemplates.id, { onDelete: "restrict" }),
    cpuCores: numeric("cpu_cores", { precision: 4, scale: 2 }).notNull(),
    memoryMb: integer("memory_mb").notNull(),
    /** `{ width, height }` for desktop templates, otherwise null. */
    resolution: jsonb("resolution").$type<{ width: number; height: number } | null>(),
    status: text("status").notNull(),
    statusReason: text("status_reason"),
    /** CPU/memory/resolution changed (PATCH) but the container was created with the old values: applied on the next start. */
    paramsPending: boolean("params_pending").notNull().default(false),
    containerId: text("container_id"),
    networkId: text("network_id"),
    /** AES-256-GCM, generated at create, never returned by the API. */
    envAgentTokenCiphertext: bytea("env_agent_token_ciphertext").notNull(),
    streamPasswordCiphertext: bytea("stream_password_ciphertext").notNull(),
    streamMasterTokenCiphertext: bytea("stream_master_token_ciphertext").notNull(),
    keyVersion: integer("key_version").notNull(),
    lastStartedAt: tstz("last_started_at"),
    createdAt: tstz("created_at").notNull().defaultNow(),
    updatedAt: tstz("updated_at").notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("environments_owner_name_uq").on(t.ownerId, t.name),
    index("environments_owner_idx").on(t.ownerId),
    check("environments_status_chk", inList(t.status, ENVIRONMENT_STATES)),
    check("environments_name_chk", sql`char_length(${t.name}) BETWEEN 1 AND 80`),
    check("environments_cpu_chk", sql`${t.cpuCores} > 0`),
    check("environments_memory_chk", sql`${t.memoryMb} > 0`),
  ],
);
