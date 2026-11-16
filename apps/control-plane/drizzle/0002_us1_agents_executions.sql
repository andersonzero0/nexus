CREATE TABLE "nexus"."model_catalog_entries" (
	"id" uuid PRIMARY KEY NOT NULL,
	"provider_credential_id" uuid NOT NULL,
	"model_id" text NOT NULL,
	"display_name" text NOT NULL,
	"available" boolean DEFAULT true NOT NULL,
	"context_window" integer,
	"max_output_tokens" integer,
	"price_input_per_mtok" numeric(10, 4),
	"price_output_per_mtok" numeric(10, 4),
	"price_cache_read_per_mtok" numeric(10, 4),
	"price_source" text DEFAULT 'none' NOT NULL,
	"refreshed_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "model_catalog_credential_model_uq" UNIQUE("provider_credential_id","model_id"),
	CONSTRAINT "model_catalog_price_source_chk" CHECK ("nexus"."model_catalog_entries"."price_source" IN ('published','user','none'))
);
--> statement-breakpoint
CREATE TABLE "nexus"."provider_credentials" (
	"id" uuid PRIMARY KEY NOT NULL,
	"owner_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"label" text NOT NULL,
	"base_url" text,
	"secret_ciphertext" "bytea",
	"key_version" integer,
	"secret_hint" text,
	"sends_data_externally" boolean NOT NULL,
	"status" text DEFAULT 'unverified' NOT NULL,
	"status_reason" text,
	"last_verified_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "provider_credentials_owner_label_uq" UNIQUE("owner_id","label"),
	CONSTRAINT "provider_credentials_status_chk" CHECK ("nexus"."provider_credentials"."status" IN ('unverified','valid','invalid')),
	CONSTRAINT "provider_credentials_label_chk" CHECK (char_length("nexus"."provider_credentials"."label") BETWEEN 1 AND 80),
	CONSTRAINT "provider_credentials_secret_pair_chk" CHECK (("nexus"."provider_credentials"."secret_ciphertext" IS NULL) = ("nexus"."provider_credentials"."key_version" IS NULL))
);
--> statement-breakpoint
CREATE TABLE "nexus"."agent_tool_assignments" (
	"agent_id" uuid NOT NULL,
	"tool_id" uuid NOT NULL,
	CONSTRAINT "agent_tool_assignments_agent_id_tool_id_pk" PRIMARY KEY("agent_id","tool_id")
);
--> statement-breakpoint
CREATE TABLE "nexus"."agents" (
	"id" uuid PRIMARY KEY NOT NULL,
	"owner_id" uuid NOT NULL,
	"name" text NOT NULL,
	"description" text DEFAULT '' NOT NULL,
	"instructions" text DEFAULT '' NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"status" text NOT NULL,
	"status_reasons" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"provider_credential_id" uuid,
	"model_id" text,
	"model_settings" jsonb NOT NULL,
	"memory_mode" text DEFAULT 'none' NOT NULL,
	"limit_max_steps" integer DEFAULT 50 NOT NULL,
	"limit_max_duration_s" integer DEFAULT 1800 NOT NULL,
	"limit_max_spend_usd" numeric(10, 4),
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "agents_status_chk" CHECK ("nexus"."agents"."status" IN ('enabled','disabled','misconfigured')),
	CONSTRAINT "agents_memory_mode_chk" CHECK ("nexus"."agents"."memory_mode" IN ('none','persistent')),
	CONSTRAINT "agents_name_chk" CHECK (char_length("nexus"."agents"."name") BETWEEN 1 AND 80),
	CONSTRAINT "agents_description_chk" CHECK (char_length("nexus"."agents"."description") <= 2000),
	CONSTRAINT "agents_instructions_chk" CHECK (char_length("nexus"."agents"."instructions") <= 100000),
	CONSTRAINT "agents_limit_steps_chk" CHECK ("nexus"."agents"."limit_max_steps" BETWEEN 1 AND 500),
	CONSTRAINT "agents_limit_duration_chk" CHECK ("nexus"."agents"."limit_max_duration_s" BETWEEN 10 AND 86400),
	CONSTRAINT "agents_limit_spend_chk" CHECK ("nexus"."agents"."limit_max_spend_usd" IS NULL OR "nexus"."agents"."limit_max_spend_usd" > 0)
);
--> statement-breakpoint
CREATE TABLE "nexus"."tools" (
	"id" uuid PRIMARY KEY NOT NULL,
	"key" text NOT NULL,
	"name" text NOT NULL,
	"description" text NOT NULL,
	"kind" text NOT NULL,
	"resource_type" text,
	"capability_key" text,
	"integration_id" uuid,
	"input_schema" jsonb NOT NULL,
	"output_schema" jsonb,
	"sensitive_params" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"safe_to_retry" boolean DEFAULT false NOT NULL,
	"produces_visual" boolean DEFAULT false NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	CONSTRAINT "tools_key_unique" UNIQUE("key"),
	CONSTRAINT "tools_kind_chk" CHECK ("nexus"."tools"."kind" IN ('global','resource','mcp')),
	CONSTRAINT "tools_resource_type_chk" CHECK ("nexus"."tools"."resource_type" IS NULL OR "nexus"."tools"."resource_type" IN ('desktop','browser','terminal','filesystem','host_filesystem','host_terminal','mcp_server')),
	CONSTRAINT "tools_resource_binding_chk" CHECK (("nexus"."tools"."kind" = 'global') = ("nexus"."tools"."resource_type" IS NULL))
);
--> statement-breakpoint
CREATE TABLE "nexus"."resources" (
	"id" uuid PRIMARY KEY NOT NULL,
	"owner_id" uuid NOT NULL,
	"type" text NOT NULL,
	"origin_kind" text NOT NULL,
	"origin_id" uuid,
	"name" text NOT NULL,
	"status" text DEFAULT 'unavailable' NOT NULL,
	"exclusive" boolean DEFAULT false NOT NULL,
	"capabilities" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"config" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "resources_type_chk" CHECK ("nexus"."resources"."type" IN ('desktop','browser','terminal','filesystem','host_filesystem','host_terminal','mcp_server')),
	CONSTRAINT "resources_origin_kind_chk" CHECK ("nexus"."resources"."origin_kind" IN ('environment','host','integration','manual')),
	CONSTRAINT "resources_status_chk" CHECK ("nexus"."resources"."status" IN ('available','unavailable','disconnected','unauthorized'))
);
--> statement-breakpoint
CREATE TABLE "nexus"."permission_grants" (
	"id" uuid PRIMARY KEY NOT NULL,
	"owner_id" uuid NOT NULL,
	"agent_id" uuid NOT NULL,
	"target_kind" text NOT NULL,
	"resource_id" uuid,
	"tool_id" uuid,
	"capabilities" jsonb NOT NULL,
	"restrictions" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"granted_at" timestamp with time zone DEFAULT now() NOT NULL,
	"revoked_at" timestamp with time zone,
	"granted_by" text DEFAULT 'user' NOT NULL,
	"revoked_by" text,
	CONSTRAINT "permission_grants_target_kind_chk" CHECK ("nexus"."permission_grants"."target_kind" IN ('resource','tool')),
	CONSTRAINT "permission_grants_target_chk" CHECK (("nexus"."permission_grants"."target_kind" = 'resource' AND "nexus"."permission_grants"."resource_id" IS NOT NULL AND "nexus"."permission_grants"."tool_id" IS NULL) OR ("nexus"."permission_grants"."target_kind" = 'tool' AND "nexus"."permission_grants"."tool_id" IS NOT NULL AND "nexus"."permission_grants"."resource_id" IS NULL)),
	CONSTRAINT "permission_grants_caps_chk" CHECK (jsonb_typeof("nexus"."permission_grants"."capabilities") = 'array' AND jsonb_array_length("nexus"."permission_grants"."capabilities") > 0),
	CONSTRAINT "permission_grants_granted_by_chk" CHECK ("nexus"."permission_grants"."granted_by" = 'user'),
	CONSTRAINT "permission_grants_revoked_by_chk" CHECK ("nexus"."permission_grants"."revoked_by" IS NULL OR "nexus"."permission_grants"."revoked_by" = 'user')
);
--> statement-breakpoint
CREATE TABLE "nexus"."execution_events" (
	"id" uuid PRIMARY KEY NOT NULL,
	"execution_id" uuid NOT NULL,
	"seq" bigint NOT NULL,
	"type" text NOT NULL,
	"at" timestamp with time zone DEFAULT now() NOT NULL,
	"actor" text NOT NULL,
	"payload" jsonb NOT NULL,
	"step_id" uuid,
	"tool_invocation_id" uuid,
	"resource_id" uuid,
	"visual_capture_id" uuid,
	"approval_request_id" uuid,
	"trace_id" text,
	CONSTRAINT "execution_events_execution_seq_uq" UNIQUE("execution_id","seq"),
	CONSTRAINT "execution_events_actor_chk" CHECK ("nexus"."execution_events"."actor" IN ('user','platform','runtime','agent')),
	CONSTRAINT "execution_events_seq_chk" CHECK ("nexus"."execution_events"."seq" > 0)
);
--> statement-breakpoint
CREATE TABLE "nexus"."execution_steps" (
	"id" uuid PRIMARY KEY NOT NULL,
	"execution_id" uuid NOT NULL,
	"index" integer NOT NULL,
	"status" text DEFAULT 'running' NOT NULL,
	"model_id" text NOT NULL,
	"provider_kind" text NOT NULL,
	"stop_reason" text,
	"usage" jsonb DEFAULT '{"inputTokens":0,"outputTokens":0}'::jsonb NOT NULL,
	"est_cost_usd" numeric(12, 6),
	"retries" integer DEFAULT 0 NOT NULL,
	"capture_blob_id" uuid,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"ended_at" timestamp with time zone,
	CONSTRAINT "execution_steps_execution_index_uq" UNIQUE("execution_id","index"),
	CONSTRAINT "execution_steps_status_chk" CHECK ("nexus"."execution_steps"."status" IN ('running','completed','failed','cancelled'))
);
--> statement-breakpoint
CREATE TABLE "nexus"."executions" (
	"id" uuid PRIMARY KEY NOT NULL,
	"owner_id" uuid NOT NULL,
	"agent_id" uuid NOT NULL,
	"agent_snapshot" jsonb NOT NULL,
	"task" text NOT NULL,
	"state" text DEFAULT 'queued' NOT NULL,
	"state_reason" text,
	"activity" text DEFAULT 'idle' NOT NULL,
	"resource_scope" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"limits" jsonb NOT NULL,
	"result" text,
	"error" jsonb,
	"last_seq" bigint DEFAULT 0 NOT NULL,
	"step_count" integer DEFAULT 0 NOT NULL,
	"usage" jsonb NOT NULL,
	"runner_id" text,
	"runner_lease_expires_at" timestamp with time zone,
	"execution_token_hash" text,
	"cancel_requested_at" timestamp with time zone,
	"pause_requested_at" timestamp with time zone,
	"transcript_version" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"started_at" timestamp with time zone,
	"ended_at" timestamp with time zone,
	"delete_after" timestamp with time zone,
	CONSTRAINT "executions_state_chk" CHECK ("nexus"."executions"."state" IN ('queued','initializing','running','waiting_for_approval','paused','completed','failed','cancelled','interrupted')),
	CONSTRAINT "executions_activity_chk" CHECK ("nexus"."executions"."activity" IN ('idle','thinking','requesting_tool','executing','waiting_for_approval','waiting_for_resource','held_by_user','finished')),
	CONSTRAINT "executions_task_chk" CHECK (char_length("nexus"."executions"."task") BETWEEN 1 AND 20000)
);
--> statement-breakpoint
CREATE TABLE "nexus"."tool_invocations" (
	"id" uuid PRIMARY KEY NOT NULL,
	"execution_id" uuid NOT NULL,
	"step_id" uuid NOT NULL,
	"tool_call_id" text NOT NULL,
	"idempotency_key" text NOT NULL,
	"tool_id" uuid,
	"tool_key" text NOT NULL,
	"resource_id" uuid,
	"capability_key" text,
	"params" jsonb NOT NULL,
	"params_blob_id" uuid,
	"decision" text,
	"decision_reason" text,
	"grant_id" uuid,
	"policy_id" uuid,
	"approval_request_id" uuid,
	"status" text DEFAULT 'requested' NOT NULL,
	"result_summary" jsonb,
	"truncated" boolean DEFAULT false NOT NULL,
	"result_blob_id" uuid,
	"error" jsonb,
	"safe_to_retry" boolean DEFAULT false NOT NULL,
	"requested_at" timestamp with time zone DEFAULT now() NOT NULL,
	"started_at" timestamp with time zone,
	"ended_at" timestamp with time zone,
	CONSTRAINT "tool_invocations_idempotency_key_unique" UNIQUE("idempotency_key"),
	CONSTRAINT "tool_invocations_status_chk" CHECK ("nexus"."tool_invocations"."status" IN ('requested','denied','awaiting_approval','held','executing','succeeded','failed','outcome_unknown','cancelled','rejected')),
	CONSTRAINT "tool_invocations_decision_chk" CHECK ("nexus"."tool_invocations"."decision" IS NULL OR "nexus"."tool_invocations"."decision" IN ('allowed','denied','approval_required','held'))
);
--> statement-breakpoint
CREATE TABLE "nexus"."transcript_entries" (
	"execution_id" uuid NOT NULL,
	"version" integer NOT NULL,
	"role" text NOT NULL,
	"content" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "transcript_entries_execution_id_version_pk" PRIMARY KEY("execution_id","version"),
	CONSTRAINT "transcript_entries_role_chk" CHECK ("nexus"."transcript_entries"."role" IN ('system','user','assistant','tool')),
	CONSTRAINT "transcript_entries_version_chk" CHECK ("nexus"."transcript_entries"."version" > 0)
);
--> statement-breakpoint
ALTER TABLE "nexus"."model_catalog_entries" ADD CONSTRAINT "model_catalog_entries_provider_credential_id_provider_credentials_id_fk" FOREIGN KEY ("provider_credential_id") REFERENCES "nexus"."provider_credentials"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "nexus"."provider_credentials" ADD CONSTRAINT "provider_credentials_owner_id_local_users_id_fk" FOREIGN KEY ("owner_id") REFERENCES "nexus"."local_users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "nexus"."agent_tool_assignments" ADD CONSTRAINT "agent_tool_assignments_agent_id_agents_id_fk" FOREIGN KEY ("agent_id") REFERENCES "nexus"."agents"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "nexus"."agent_tool_assignments" ADD CONSTRAINT "agent_tool_assignments_tool_id_tools_id_fk" FOREIGN KEY ("tool_id") REFERENCES "nexus"."tools"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "nexus"."agents" ADD CONSTRAINT "agents_owner_id_local_users_id_fk" FOREIGN KEY ("owner_id") REFERENCES "nexus"."local_users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "nexus"."agents" ADD CONSTRAINT "agents_provider_credential_id_provider_credentials_id_fk" FOREIGN KEY ("provider_credential_id") REFERENCES "nexus"."provider_credentials"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "nexus"."resources" ADD CONSTRAINT "resources_owner_id_local_users_id_fk" FOREIGN KEY ("owner_id") REFERENCES "nexus"."local_users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "nexus"."permission_grants" ADD CONSTRAINT "permission_grants_owner_id_local_users_id_fk" FOREIGN KEY ("owner_id") REFERENCES "nexus"."local_users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "nexus"."permission_grants" ADD CONSTRAINT "permission_grants_agent_id_agents_id_fk" FOREIGN KEY ("agent_id") REFERENCES "nexus"."agents"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "nexus"."permission_grants" ADD CONSTRAINT "permission_grants_resource_id_resources_id_fk" FOREIGN KEY ("resource_id") REFERENCES "nexus"."resources"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "nexus"."permission_grants" ADD CONSTRAINT "permission_grants_tool_id_tools_id_fk" FOREIGN KEY ("tool_id") REFERENCES "nexus"."tools"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "nexus"."execution_events" ADD CONSTRAINT "execution_events_execution_id_executions_id_fk" FOREIGN KEY ("execution_id") REFERENCES "nexus"."executions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "nexus"."execution_steps" ADD CONSTRAINT "execution_steps_execution_id_executions_id_fk" FOREIGN KEY ("execution_id") REFERENCES "nexus"."executions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "nexus"."execution_steps" ADD CONSTRAINT "execution_steps_capture_blob_id_blobs_id_fk" FOREIGN KEY ("capture_blob_id") REFERENCES "nexus"."blobs"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "nexus"."executions" ADD CONSTRAINT "executions_owner_id_local_users_id_fk" FOREIGN KEY ("owner_id") REFERENCES "nexus"."local_users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "nexus"."executions" ADD CONSTRAINT "executions_agent_id_agents_id_fk" FOREIGN KEY ("agent_id") REFERENCES "nexus"."agents"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "nexus"."tool_invocations" ADD CONSTRAINT "tool_invocations_execution_id_executions_id_fk" FOREIGN KEY ("execution_id") REFERENCES "nexus"."executions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "nexus"."tool_invocations" ADD CONSTRAINT "tool_invocations_step_id_execution_steps_id_fk" FOREIGN KEY ("step_id") REFERENCES "nexus"."execution_steps"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "nexus"."tool_invocations" ADD CONSTRAINT "tool_invocations_tool_id_tools_id_fk" FOREIGN KEY ("tool_id") REFERENCES "nexus"."tools"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "nexus"."tool_invocations" ADD CONSTRAINT "tool_invocations_resource_id_resources_id_fk" FOREIGN KEY ("resource_id") REFERENCES "nexus"."resources"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "nexus"."tool_invocations" ADD CONSTRAINT "tool_invocations_params_blob_id_blobs_id_fk" FOREIGN KEY ("params_blob_id") REFERENCES "nexus"."blobs"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "nexus"."tool_invocations" ADD CONSTRAINT "tool_invocations_result_blob_id_blobs_id_fk" FOREIGN KEY ("result_blob_id") REFERENCES "nexus"."blobs"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "nexus"."transcript_entries" ADD CONSTRAINT "transcript_entries_execution_id_executions_id_fk" FOREIGN KEY ("execution_id") REFERENCES "nexus"."executions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "provider_credentials_owner_idx" ON "nexus"."provider_credentials" USING btree ("owner_id");--> statement-breakpoint
CREATE INDEX "agent_tool_assignments_tool_idx" ON "nexus"."agent_tool_assignments" USING btree ("tool_id");--> statement-breakpoint
CREATE UNIQUE INDEX "agents_owner_name_live_uq" ON "nexus"."agents" USING btree ("owner_id","name") WHERE "nexus"."agents"."deleted_at" IS NULL;--> statement-breakpoint
CREATE INDEX "agents_owner_idx" ON "nexus"."agents" USING btree ("owner_id");--> statement-breakpoint
CREATE INDEX "agents_provider_credential_idx" ON "nexus"."agents" USING btree ("provider_credential_id");--> statement-breakpoint
CREATE INDEX "resources_owner_idx" ON "nexus"."resources" USING btree ("owner_id");--> statement-breakpoint
CREATE INDEX "resources_origin_idx" ON "nexus"."resources" USING btree ("origin_kind","origin_id");--> statement-breakpoint
CREATE INDEX "permission_grants_agent_idx" ON "nexus"."permission_grants" USING btree ("agent_id");--> statement-breakpoint
CREATE INDEX "permission_grants_resource_idx" ON "nexus"."permission_grants" USING btree ("resource_id");--> statement-breakpoint
CREATE UNIQUE INDEX "permission_grants_active_resource_uq" ON "nexus"."permission_grants" USING btree ("agent_id","resource_id") WHERE "nexus"."permission_grants"."revoked_at" IS NULL AND "nexus"."permission_grants"."target_kind" = 'resource';--> statement-breakpoint
CREATE UNIQUE INDEX "permission_grants_active_tool_uq" ON "nexus"."permission_grants" USING btree ("agent_id","tool_id") WHERE "nexus"."permission_grants"."revoked_at" IS NULL AND "nexus"."permission_grants"."target_kind" = 'tool';--> statement-breakpoint
CREATE INDEX "executions_owner_created_idx" ON "nexus"."executions" USING btree ("owner_id","created_at");--> statement-breakpoint
CREATE INDEX "executions_agent_idx" ON "nexus"."executions" USING btree ("agent_id");--> statement-breakpoint
CREATE INDEX "executions_state_idx" ON "nexus"."executions" USING btree ("state");--> statement-breakpoint
CREATE INDEX "tool_invocations_execution_idx" ON "nexus"."tool_invocations" USING btree ("execution_id");--> statement-breakpoint
CREATE INDEX "tool_invocations_step_idx" ON "nexus"."tool_invocations" USING btree ("step_id");