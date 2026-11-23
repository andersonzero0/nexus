CREATE TABLE "nexus"."agent_prompt_settings" (
	"agent_id" uuid PRIMARY KEY NOT NULL,
	"base_mode" text DEFAULT 'default' NOT NULL,
	"custom_text" text,
	"custom_based_on_version" integer,
	"notice_dismissed_version" integer,
	"reminders_enabled" boolean DEFAULT true NOT NULL,
	"lesson_review" boolean DEFAULT false NOT NULL,
	"memory_ceiling" integer DEFAULT 200 NOT NULL,
	"tool_selection_enabled" boolean DEFAULT true NOT NULL,
	"tool_limit_count" integer DEFAULT 12 NOT NULL,
	"tool_limit_tokens" integer DEFAULT 1500 NOT NULL,
	"pinned_tool_keys" text[] DEFAULT '{}'::text[] NOT NULL,
	"rev" integer DEFAULT 1 NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "agent_prompt_settings_base_mode_chk" CHECK ("nexus"."agent_prompt_settings"."base_mode" IN ('default','custom','off')),
	CONSTRAINT "agent_prompt_settings_custom_text_chk" CHECK ("nexus"."agent_prompt_settings"."custom_text" IS NULL OR char_length(btrim("nexus"."agent_prompt_settings"."custom_text")) BETWEEN 1 AND 8000),
	CONSTRAINT "agent_prompt_settings_custom_required_chk" CHECK ("nexus"."agent_prompt_settings"."base_mode" <> 'custom' OR "nexus"."agent_prompt_settings"."custom_text" IS NOT NULL),
	CONSTRAINT "agent_prompt_settings_custom_version_chk" CHECK (("nexus"."agent_prompt_settings"."custom_text" IS NULL) = ("nexus"."agent_prompt_settings"."custom_based_on_version" IS NULL)),
	CONSTRAINT "agent_prompt_settings_ceiling_chk" CHECK ("nexus"."agent_prompt_settings"."memory_ceiling" BETWEEN 10 AND 1000),
	CONSTRAINT "agent_prompt_settings_tool_count_chk" CHECK ("nexus"."agent_prompt_settings"."tool_limit_count" BETWEEN 1 AND 64),
	CONSTRAINT "agent_prompt_settings_tool_tokens_chk" CHECK ("nexus"."agent_prompt_settings"."tool_limit_tokens" BETWEEN 200 AND 20000),
	CONSTRAINT "agent_prompt_settings_pins_chk" CHECK (cardinality("nexus"."agent_prompt_settings"."pinned_tool_keys") <= 20),
	CONSTRAINT "agent_prompt_settings_rev_chk" CHECK ("nexus"."agent_prompt_settings"."rev" >= 1)
);
--> statement-breakpoint
CREATE TABLE "nexus"."base_prompt_versions" (
	"version" integer PRIMARY KEY NOT NULL,
	"core_text" text NOT NULL,
	"memory_rules_text" text NOT NULL,
	"sha256" text NOT NULL,
	"published_at" timestamp with time zone NOT NULL,
	CONSTRAINT "base_prompt_versions_version_chk" CHECK ("nexus"."base_prompt_versions"."version" >= 1)
);
--> statement-breakpoint
CREATE TABLE "nexus"."conversation_prompt_frames" (
	"conversation_id" uuid PRIMARY KEY NOT NULL,
	"frame_key" text NOT NULL,
	"request_text" text NOT NULL,
	"memory_item_ids" uuid[] DEFAULT '{}'::uuid[] NOT NULL,
	"memory_layer_text" text,
	"memory_owner_rev" integer DEFAULT 0 NOT NULL,
	"tool_keys" text[] DEFAULT '{}'::text[] NOT NULL,
	"tools_found" text[] DEFAULT '{}'::text[] NOT NULL,
	"built_at" timestamp with time zone DEFAULT now() NOT NULL,
	"refreshed_at" timestamp with time zone DEFAULT now() NOT NULL,
	"refresh_reason" text,
	CONSTRAINT "conversation_prompt_frames_request_chk" CHECK (char_length("nexus"."conversation_prompt_frames"."request_text") <= 2000),
	CONSTRAINT "conversation_prompt_frames_reason_chk" CHECK ("nexus"."conversation_prompt_frames"."refresh_reason" IS NULL OR "nexus"."conversation_prompt_frames"."refresh_reason" IN ('memory_changed','memory_item_inactive','tools_changed','date_changed','base_changed'))
);
--> statement-breakpoint
CREATE TABLE "nexus"."prompt_tests" (
	"id" uuid PRIMARY KEY NOT NULL,
	"owner_id" uuid NOT NULL,
	"agent_id" uuid NOT NULL,
	"group_id" uuid NOT NULL,
	"label" text NOT NULL,
	"config" jsonb NOT NULL,
	"sample_text" text NOT NULL,
	"system_text" text NOT NULL,
	"tools" jsonb NOT NULL,
	"state" text DEFAULT 'queued' NOT NULL,
	"result" jsonb,
	"error" jsonb,
	"token_hash" "bytea",
	"runner_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	CONSTRAINT "prompt_tests_label_chk" CHECK ("nexus"."prompt_tests"."label" IN ('A','B')),
	CONSTRAINT "prompt_tests_state_chk" CHECK ("nexus"."prompt_tests"."state" IN ('queued','running','done','failed','expired')),
	CONSTRAINT "prompt_tests_sample_chk" CHECK (char_length("nexus"."prompt_tests"."sample_text") BETWEEN 1 AND 4000)
);
--> statement-breakpoint
CREATE TABLE "nexus"."run_prompts" (
	"execution_id" uuid PRIMARY KEY NOT NULL,
	"base_mode" text NOT NULL,
	"base_version" integer,
	"system_text" text NOT NULL,
	"layers" jsonb NOT NULL,
	"memory_item_ids" uuid[] DEFAULT '{}'::uuid[] NOT NULL,
	"tools_sent" jsonb NOT NULL,
	"tool_keys_sent" text[] DEFAULT '{}'::text[] NOT NULL,
	"tools_left_out" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"tools_found" text[] DEFAULT '{}'::text[] NOT NULL,
	"aids" text[] DEFAULT '{}'::text[] NOT NULL,
	"selection_active" boolean DEFAULT false NOT NULL,
	"reductions" text[] DEFAULT '{}'::text[] NOT NULL,
	"excerpt_chars" integer NOT NULL,
	"reminders_enabled" boolean DEFAULT true NOT NULL,
	"reminder_sent_at" timestamp with time zone,
	"reminder_kind" text,
	"model_id" text NOT NULL,
	"context_window" integer,
	"name_rejections" integer DEFAULT 0 NOT NULL,
	"permission_denials" integer DEFAULT 0 NOT NULL,
	"recovered" boolean DEFAULT false NOT NULL,
	"aggregated" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "run_prompts_base_mode_chk" CHECK ("nexus"."run_prompts"."base_mode" IN ('default','custom','off')),
	CONSTRAINT "run_prompts_reminder_kind_chk" CHECK ("nexus"."run_prompts"."reminder_kind" IS NULL OR "nexus"."run_prompts"."reminder_kind" IN ('failure','denial')),
	CONSTRAINT "run_prompts_tools_found_chk" CHECK (cardinality("nexus"."run_prompts"."tools_found") <= 8),
	CONSTRAINT "run_prompts_excerpt_chk" CHECK ("nexus"."run_prompts"."excerpt_chars" > 0)
);
--> statement-breakpoint
CREATE TABLE "nexus"."agent_quality_daily" (
	"agent_id" uuid NOT NULL,
	"day" date NOT NULL,
	"base_mode" text NOT NULL,
	"base_version" integer NOT NULL,
	"model_id" text NOT NULL,
	"runs" integer DEFAULT 0 NOT NULL,
	"runs_name_rejection" integer DEFAULT 0 NOT NULL,
	"name_rejections" integer DEFAULT 0 NOT NULL,
	"runs_ended_after_failure" integer DEFAULT 0 NOT NULL,
	"runs_recovered" integer DEFAULT 0 NOT NULL,
	"runs_permission_denied" integer DEFAULT 0 NOT NULL,
	"label_invented" integer DEFAULT 0 NOT NULL,
	"label_done_without_doing" integer DEFAULT 0 NOT NULL,
	"label_beyond_request" integer DEFAULT 0 NOT NULL,
	"label_other" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "agent_quality_daily_agent_id_day_base_mode_base_version_model_id_pk" PRIMARY KEY("agent_id","day","base_mode","base_version","model_id"),
	CONSTRAINT "agent_quality_daily_base_mode_chk" CHECK ("nexus"."agent_quality_daily"."base_mode" IN ('default','custom','off','unknown'))
);
--> statement-breakpoint
CREATE TABLE "nexus"."owner_labels" (
	"id" uuid PRIMARY KEY NOT NULL,
	"execution_id" uuid NOT NULL,
	"agent_id" uuid NOT NULL,
	"label" text NOT NULL,
	"note" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "owner_labels_label_chk" CHECK ("nexus"."owner_labels"."label" IN ('invented','done_without_doing','beyond_request','other')),
	CONSTRAINT "owner_labels_note_chk" CHECK ("nexus"."owner_labels"."note" IS NULL OR char_length("nexus"."owner_labels"."note") <= 500)
);
--> statement-breakpoint
ALTER TABLE "nexus"."user_settings" ADD COLUMN "profile_address_as" text;--> statement-breakpoint
ALTER TABLE "nexus"."user_settings" ADD COLUMN "profile_language" text;--> statement-breakpoint
ALTER TABLE "nexus"."user_settings" ADD COLUMN "profile_timezone" text;--> statement-breakpoint
ALTER TABLE "nexus"."user_settings" ADD COLUMN "profile_units" text;--> statement-breakpoint
ALTER TABLE "nexus"."agents" ADD COLUMN "memory_ref_seq" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "nexus"."agents" ADD COLUMN "memory_owner_rev" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "nexus"."tools" ADD COLUMN "platform_aid" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "nexus"."resources" ADD COLUMN "usage_note" text;--> statement-breakpoint
ALTER TABLE "nexus"."tool_invocations" ADD COLUMN "output_ref" text;--> statement-breakpoint
ALTER TABLE "nexus"."agent_memory_items" ADD COLUMN "type" text DEFAULT 'fact' NOT NULL;--> statement-breakpoint
ALTER TABLE "nexus"."agent_memory_items" ADD COLUMN "status" text DEFAULT 'active' NOT NULL;--> statement-breakpoint
ALTER TABLE "nexus"."agent_memory_items" ADD COLUMN "pending_reason" text;--> statement-breakpoint
ALTER TABLE "nexus"."agent_memory_items" ADD COLUMN "ref_no" integer;--> statement-breakpoint
ALTER TABLE "nexus"."agent_memory_items" ADD COLUMN "origin_kind" text DEFAULT 'unknown' NOT NULL;--> statement-breakpoint
ALTER TABLE "nexus"."agent_memory_items" ADD COLUMN "origin_conversation_id" uuid;--> statement-breakpoint
ALTER TABLE "nexus"."agent_memory_items" ADD COLUMN "updated_at" timestamp with time zone DEFAULT now() NOT NULL;--> statement-breakpoint
ALTER TABLE "nexus"."agent_memory_items" ADD COLUMN "last_changed_by" text DEFAULT 'agent' NOT NULL;--> statement-breakpoint
ALTER TABLE "nexus"."agent_memory_items" ADD COLUMN "use_count" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "nexus"."agent_memory_items" ADD COLUMN "last_used_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "nexus"."agent_memory_items" ADD COLUMN "last_confirmed_at" timestamp with time zone DEFAULT now() NOT NULL;--> statement-breakpoint
ALTER TABLE "nexus"."agent_memory_items" ADD COLUMN "content_norm_sha256" text;--> statement-breakpoint
ALTER TABLE "nexus"."integrations" ADD COLUMN "server_instructions" text;--> statement-breakpoint
ALTER TABLE "nexus"."integrations" ADD COLUMN "derived_description" text;--> statement-breakpoint
ALTER TABLE "nexus"."integrations" ADD COLUMN "use_server_description" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "nexus"."integrations" ADD COLUMN "described_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "nexus"."agent_prompt_settings" ADD CONSTRAINT "agent_prompt_settings_agent_id_agents_id_fk" FOREIGN KEY ("agent_id") REFERENCES "nexus"."agents"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "nexus"."agent_prompt_settings" ADD CONSTRAINT "agent_prompt_settings_custom_based_on_version_base_prompt_versions_version_fk" FOREIGN KEY ("custom_based_on_version") REFERENCES "nexus"."base_prompt_versions"("version") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "nexus"."agent_prompt_settings" ADD CONSTRAINT "agent_prompt_settings_notice_dismissed_version_base_prompt_versions_version_fk" FOREIGN KEY ("notice_dismissed_version") REFERENCES "nexus"."base_prompt_versions"("version") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "nexus"."conversation_prompt_frames" ADD CONSTRAINT "conversation_prompt_frames_conversation_id_conversations_id_fk" FOREIGN KEY ("conversation_id") REFERENCES "nexus"."conversations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "nexus"."prompt_tests" ADD CONSTRAINT "prompt_tests_owner_id_local_users_id_fk" FOREIGN KEY ("owner_id") REFERENCES "nexus"."local_users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "nexus"."prompt_tests" ADD CONSTRAINT "prompt_tests_agent_id_agents_id_fk" FOREIGN KEY ("agent_id") REFERENCES "nexus"."agents"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "nexus"."run_prompts" ADD CONSTRAINT "run_prompts_execution_id_executions_id_fk" FOREIGN KEY ("execution_id") REFERENCES "nexus"."executions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "nexus"."run_prompts" ADD CONSTRAINT "run_prompts_base_version_base_prompt_versions_version_fk" FOREIGN KEY ("base_version") REFERENCES "nexus"."base_prompt_versions"("version") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "nexus"."agent_quality_daily" ADD CONSTRAINT "agent_quality_daily_agent_id_agents_id_fk" FOREIGN KEY ("agent_id") REFERENCES "nexus"."agents"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "nexus"."owner_labels" ADD CONSTRAINT "owner_labels_execution_id_executions_id_fk" FOREIGN KEY ("execution_id") REFERENCES "nexus"."executions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "prompt_tests_owner_state_idx" ON "nexus"."prompt_tests" USING btree ("owner_id","state");--> statement-breakpoint
CREATE INDEX "prompt_tests_expires_idx" ON "nexus"."prompt_tests" USING btree ("expires_at");--> statement-breakpoint
CREATE INDEX "run_prompts_unaggregated_idx" ON "nexus"."run_prompts" USING btree ("aggregated") WHERE "nexus"."run_prompts"."aggregated" = false;--> statement-breakpoint
CREATE UNIQUE INDEX "owner_labels_execution_label_uq" ON "nexus"."owner_labels" USING btree ("execution_id","label");--> statement-breakpoint
ALTER TABLE "nexus"."agent_memory_items" ADD CONSTRAINT "agent_memory_items_origin_conversation_id_conversations_id_fk" FOREIGN KEY ("origin_conversation_id") REFERENCES "nexus"."conversations"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "tool_invocations_output_ref_uq" ON "nexus"."tool_invocations" USING btree ("execution_id","output_ref") WHERE "nexus"."tool_invocations"."output_ref" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "agent_memory_items_agent_status_idx" ON "nexus"."agent_memory_items" USING btree ("agent_id","status","last_confirmed_at" DESC NULLS LAST);--> statement-breakpoint
ALTER TABLE "nexus"."user_settings" ADD CONSTRAINT "user_settings_profile_address_chk" CHECK ("nexus"."user_settings"."profile_address_as" IS NULL OR char_length("nexus"."user_settings"."profile_address_as") BETWEEN 1 AND 80);--> statement-breakpoint
ALTER TABLE "nexus"."user_settings" ADD CONSTRAINT "user_settings_profile_language_chk" CHECK ("nexus"."user_settings"."profile_language" IS NULL OR char_length("nexus"."user_settings"."profile_language") BETWEEN 1 AND 40);--> statement-breakpoint
ALTER TABLE "nexus"."user_settings" ADD CONSTRAINT "user_settings_profile_units_chk" CHECK ("nexus"."user_settings"."profile_units" IS NULL OR "nexus"."user_settings"."profile_units" IN ('metric','imperial'));--> statement-breakpoint
ALTER TABLE "nexus"."resources" ADD CONSTRAINT "resources_usage_note_chk" CHECK ("nexus"."resources"."usage_note" IS NULL OR char_length("nexus"."resources"."usage_note") BETWEEN 1 AND 200);--> statement-breakpoint
ALTER TABLE "nexus"."agent_memory_items" ADD CONSTRAINT "agent_memory_items_type_chk" CHECK ("nexus"."agent_memory_items"."type" IN ('preference','lesson','fact'));--> statement-breakpoint
ALTER TABLE "nexus"."agent_memory_items" ADD CONSTRAINT "agent_memory_items_status_chk" CHECK ("nexus"."agent_memory_items"."status" IN ('active','pending'));--> statement-breakpoint
ALTER TABLE "nexus"."agent_memory_items" ADD CONSTRAINT "agent_memory_items_pending_reason_chk" CHECK (("nexus"."agent_memory_items"."status" = 'pending') = ("nexus"."agent_memory_items"."pending_reason" IS NOT NULL));--> statement-breakpoint
ALTER TABLE "nexus"."agent_memory_items" ADD CONSTRAINT "agent_memory_items_pending_reason_enum_chk" CHECK ("nexus"."agent_memory_items"."pending_reason" IS NULL OR "nexus"."agent_memory_items"."pending_reason" IN ('lesson_review','verbatim_output'));--> statement-breakpoint
ALTER TABLE "nexus"."agent_memory_items" ADD CONSTRAINT "agent_memory_items_origin_chk" CHECK ("nexus"."agent_memory_items"."origin_kind" IN ('execution','conversation','owner','unknown'));--> statement-breakpoint
ALTER TABLE "nexus"."agent_memory_items" ADD CONSTRAINT "agent_memory_items_changed_by_chk" CHECK ("nexus"."agent_memory_items"."last_changed_by" IN ('agent','owner'));--> statement-breakpoint
ALTER TABLE "nexus"."integrations" ADD CONSTRAINT "integrations_server_instructions_chk" CHECK ("nexus"."integrations"."server_instructions" IS NULL OR char_length("nexus"."integrations"."server_instructions") <= 4000);--> statement-breakpoint
ALTER TABLE "nexus"."integrations" ADD CONSTRAINT "integrations_derived_description_chk" CHECK ("nexus"."integrations"."derived_description" IS NULL OR char_length("nexus"."integrations"."derived_description") <= 160);
--> statement-breakpoint
-- spec 004 (data-model "Migration"): base_prompt_versions rows are immutable (seeded at boot from code)
CREATE OR REPLACE FUNCTION "nexus"."reject_base_prompt_mutation"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'base_prompt_versions is immutable (% rejected)', TG_OP
    USING ERRCODE = 'insufficient_privilege';
END;
$$;
--> statement-breakpoint
CREATE TRIGGER "base_prompt_versions_immutable"
  BEFORE UPDATE OR DELETE ON "nexus"."base_prompt_versions"
  FOR EACH ROW EXECUTE FUNCTION "nexus"."reject_base_prompt_mutation"();
--> statement-breakpoint
-- memory backfill: normalized content hash, then exact duplicates (oldest kept) are removed with an audit row each
UPDATE "nexus"."agent_memory_items"
  SET "content_norm_sha256" = encode(sha256(convert_to(lower(btrim(regexp_replace("content", '\s+', ' ', 'g'))), 'UTF8')), 'hex'),
      "updated_at" = "created_at",
      "last_confirmed_at" = "created_at";
--> statement-breakpoint
WITH dup AS (
  SELECT "id", "agent_id",
         row_number() OVER (PARTITION BY "agent_id", "content_norm_sha256" ORDER BY "created_at", "id") AS rn
  FROM "nexus"."agent_memory_items"
), gone AS (
  DELETE FROM "nexus"."agent_memory_items" m USING dup
  WHERE m."id" = dup."id" AND dup.rn > 1
  RETURNING m."id", m."agent_id"
)
INSERT INTO "nexus"."audit_records" ("id", "actor_kind", "action", "target_kind", "target_id", "outcome", "details")
SELECT gen_random_uuid(), 'platform', 'memory.item_removed', 'agent', "agent_id", 'success',
       jsonb_build_object('itemId', "id", 'reason', 'duplicate_at_migration')
FROM gone;
--> statement-breakpoint
UPDATE "nexus"."agent_memory_items" m
  SET "ref_no" = r.rn
  FROM (SELECT "id", row_number() OVER (PARTITION BY "agent_id" ORDER BY "created_at", "id") AS rn FROM "nexus"."agent_memory_items") r
  WHERE m."id" = r."id";
--> statement-breakpoint
UPDATE "nexus"."agents" a
  SET "memory_ref_seq" = COALESCE((SELECT max("ref_no") FROM "nexus"."agent_memory_items" m WHERE m."agent_id" = a."id"), 0);
--> statement-breakpoint
UPDATE "nexus"."agent_memory_items" m
  SET "origin_kind" = CASE
        WHEN m."source_execution_id" IS NULL THEN 'unknown'
        WHEN e."conversation_id" IS NOT NULL THEN 'conversation'
        ELSE 'execution' END,
      "origin_conversation_id" = e."conversation_id"
  FROM "nexus"."executions" e
  WHERE e."id" = m."source_execution_id";
--> statement-breakpoint
ALTER TABLE "nexus"."agent_memory_items" ALTER COLUMN "ref_no" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "nexus"."agent_memory_items" ALTER COLUMN "content_norm_sha256" SET NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "agent_memory_items_agent_ref_uq" ON "nexus"."agent_memory_items" USING btree ("agent_id","ref_no");--> statement-breakpoint
CREATE UNIQUE INDEX "agent_memory_items_agent_norm_uq" ON "nexus"."agent_memory_items" USING btree ("agent_id","content_norm_sha256");
