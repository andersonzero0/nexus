CREATE SCHEMA IF NOT EXISTS "nexus";
--> statement-breakpoint
CREATE TABLE "nexus"."local_users" (
	"id" uuid PRIMARY KEY NOT NULL,
	"passphrase_hash" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "nexus"."sessions" (
	"id" uuid PRIMARY KEY NOT NULL,
	"owner_id" uuid NOT NULL,
	"token_hash" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	CONSTRAINT "sessions_token_hash_unique" UNIQUE("token_hash")
);
--> statement-breakpoint
CREATE TABLE "nexus"."user_settings" (
	"owner_id" uuid PRIMARY KEY NOT NULL,
	"monitoring_quality" text DEFAULT 'balanced' NOT NULL,
	"resource_wait_limit_s" integer DEFAULT 600,
	"approval_expiry_s" integer,
	"retention_execution_days" integer,
	"retention_visual_days" integer DEFAULT 30 NOT NULL,
	"retention_model_capture_days" integer DEFAULT 30 NOT NULL,
	"model_capture_enabled" boolean DEFAULT true NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "user_settings_quality_chk" CHECK ("nexus"."user_settings"."monitoring_quality" IN ('low','balanced','high')),
	CONSTRAINT "user_settings_retention_chk" CHECK ("nexus"."user_settings"."retention_visual_days" >= 0 AND "nexus"."user_settings"."retention_model_capture_days" >= 0)
);
--> statement-breakpoint
CREATE TABLE "nexus"."audit_records" (
	"id" uuid PRIMARY KEY NOT NULL,
	"at" timestamp with time zone DEFAULT now() NOT NULL,
	"actor_kind" text NOT NULL,
	"actor_id" uuid,
	"action" text NOT NULL,
	"target_kind" text NOT NULL,
	"target_id" uuid,
	"execution_id" uuid,
	"outcome" text NOT NULL,
	"details" jsonb DEFAULT '{}'::jsonb NOT NULL,
	CONSTRAINT "audit_actor_kind_chk" CHECK ("nexus"."audit_records"."actor_kind" IN ('user','agent','platform')),
	CONSTRAINT "audit_outcome_chk" CHECK ("nexus"."audit_records"."outcome" IN ('success','denied','failed'))
);
--> statement-breakpoint
CREATE TABLE "nexus"."blobs" (
	"id" uuid PRIMARY KEY NOT NULL,
	"kind" text NOT NULL,
	"storage_key" text NOT NULL,
	"content_type" text NOT NULL,
	"size_bytes" bigint NOT NULL,
	"sha256" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"delete_after" timestamp with time zone,
	CONSTRAINT "blobs_storage_key_unique" UNIQUE("storage_key"),
	CONSTRAINT "blobs_kind_chk" CHECK ("nexus"."blobs"."kind" IN ('visual_capture','model_capture','tool_output','tool_params'))
);
--> statement-breakpoint
ALTER TABLE "nexus"."sessions" ADD CONSTRAINT "sessions_owner_id_local_users_id_fk" FOREIGN KEY ("owner_id") REFERENCES "nexus"."local_users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "nexus"."user_settings" ADD CONSTRAINT "user_settings_owner_id_local_users_id_fk" FOREIGN KEY ("owner_id") REFERENCES "nexus"."local_users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "sessions_owner_idx" ON "nexus"."sessions" USING btree ("owner_id");--> statement-breakpoint
CREATE INDEX "audit_records_at_idx" ON "nexus"."audit_records" USING btree ("at");--> statement-breakpoint
CREATE INDEX "audit_records_execution_idx" ON "nexus"."audit_records" USING btree ("execution_id");--> statement-breakpoint
CREATE INDEX "audit_records_target_idx" ON "nexus"."audit_records" USING btree ("target_kind","target_id");--> statement-breakpoint
CREATE INDEX "blobs_delete_after_idx" ON "nexus"."blobs" USING btree ("delete_after");