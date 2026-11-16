CREATE TABLE "nexus"."environment_templates" (
	"id" uuid PRIMARY KEY NOT NULL,
	"key" text NOT NULL,
	"name" text NOT NULL,
	"description" text DEFAULT '' NOT NULL,
	"image_ref" text NOT NULL,
	"image_digest" text DEFAULT '' NOT NULL,
	"manifest" jsonb NOT NULL,
	"image_status" text DEFAULT 'missing' NOT NULL,
	"image_error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "environment_templates_image_status_chk" CHECK ("nexus"."environment_templates"."image_status" IN ('missing','building','ready','failed'))
);
--> statement-breakpoint
CREATE TABLE "nexus"."environments" (
	"id" uuid PRIMARY KEY NOT NULL,
	"owner_id" uuid NOT NULL,
	"name" text NOT NULL,
	"template_id" uuid NOT NULL,
	"cpu_cores" numeric(4, 2) NOT NULL,
	"memory_mb" integer NOT NULL,
	"resolution" jsonb,
	"status" text NOT NULL,
	"status_reason" text,
	"container_id" text,
	"network_id" text,
	"env_agent_token_ciphertext" "bytea" NOT NULL,
	"stream_password_ciphertext" "bytea" NOT NULL,
	"stream_master_token_ciphertext" "bytea" NOT NULL,
	"key_version" integer NOT NULL,
	"last_started_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "environments_status_chk" CHECK ("nexus"."environments"."status" IN ('creating','running','stopping','stopped','starting','restarting','failed','deleting')),
	CONSTRAINT "environments_name_chk" CHECK (char_length("nexus"."environments"."name") BETWEEN 1 AND 80),
	CONSTRAINT "environments_cpu_chk" CHECK ("nexus"."environments"."cpu_cores" > 0),
	CONSTRAINT "environments_memory_chk" CHECK ("nexus"."environments"."memory_mb" > 0)
);
--> statement-breakpoint
CREATE TABLE "nexus"."resource_leases" (
	"id" uuid PRIMARY KEY NOT NULL,
	"resource_id" uuid NOT NULL,
	"holder_kind" text NOT NULL,
	"execution_id" uuid,
	"acquired_at" timestamp with time zone DEFAULT now() NOT NULL,
	"released_at" timestamp with time zone,
	CONSTRAINT "resource_leases_holder_chk" CHECK ("nexus"."resource_leases"."holder_kind" IN ('execution','user_control')),
	CONSTRAINT "resource_leases_execution_chk" CHECK (("nexus"."resource_leases"."holder_kind" = 'execution') = ("nexus"."resource_leases"."execution_id" IS NOT NULL))
);
--> statement-breakpoint
CREATE TABLE "nexus"."visual_captures" (
	"id" uuid PRIMARY KEY NOT NULL,
	"execution_id" uuid,
	"resource_id" uuid NOT NULL,
	"tool_invocation_id" uuid,
	"event_id" uuid,
	"phase" text NOT NULL,
	"blob_id" uuid NOT NULL,
	"width" integer NOT NULL,
	"height" integer NOT NULL,
	"captured_at" timestamp with time zone DEFAULT now() NOT NULL,
	"delete_after" timestamp with time zone NOT NULL,
	CONSTRAINT "visual_captures_phase_chk" CHECK ("nexus"."visual_captures"."phase" IN ('after_action','fallback_poll','manual')),
	CONSTRAINT "visual_captures_size_chk" CHECK ("nexus"."visual_captures"."width" > 0 AND "nexus"."visual_captures"."height" > 0)
);
--> statement-breakpoint
ALTER TABLE "nexus"."environments" ADD CONSTRAINT "environments_owner_id_local_users_id_fk" FOREIGN KEY ("owner_id") REFERENCES "nexus"."local_users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "nexus"."environments" ADD CONSTRAINT "environments_template_id_environment_templates_id_fk" FOREIGN KEY ("template_id") REFERENCES "nexus"."environment_templates"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "nexus"."resource_leases" ADD CONSTRAINT "resource_leases_resource_id_resources_id_fk" FOREIGN KEY ("resource_id") REFERENCES "nexus"."resources"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "nexus"."resource_leases" ADD CONSTRAINT "resource_leases_execution_id_executions_id_fk" FOREIGN KEY ("execution_id") REFERENCES "nexus"."executions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "nexus"."visual_captures" ADD CONSTRAINT "visual_captures_execution_id_executions_id_fk" FOREIGN KEY ("execution_id") REFERENCES "nexus"."executions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "nexus"."visual_captures" ADD CONSTRAINT "visual_captures_resource_id_resources_id_fk" FOREIGN KEY ("resource_id") REFERENCES "nexus"."resources"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "nexus"."visual_captures" ADD CONSTRAINT "visual_captures_tool_invocation_id_tool_invocations_id_fk" FOREIGN KEY ("tool_invocation_id") REFERENCES "nexus"."tool_invocations"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "nexus"."visual_captures" ADD CONSTRAINT "visual_captures_event_id_execution_events_id_fk" FOREIGN KEY ("event_id") REFERENCES "nexus"."execution_events"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "nexus"."visual_captures" ADD CONSTRAINT "visual_captures_blob_id_blobs_id_fk" FOREIGN KEY ("blob_id") REFERENCES "nexus"."blobs"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "environment_templates_key_uq" ON "nexus"."environment_templates" USING btree ("key");--> statement-breakpoint
CREATE UNIQUE INDEX "environments_owner_name_uq" ON "nexus"."environments" USING btree ("owner_id","name");--> statement-breakpoint
CREATE INDEX "environments_owner_idx" ON "nexus"."environments" USING btree ("owner_id");--> statement-breakpoint
CREATE UNIQUE INDEX "resource_leases_open_uq" ON "nexus"."resource_leases" USING btree ("resource_id") WHERE "nexus"."resource_leases"."released_at" IS NULL;--> statement-breakpoint
CREATE INDEX "resource_leases_execution_idx" ON "nexus"."resource_leases" USING btree ("execution_id");--> statement-breakpoint
CREATE INDEX "visual_captures_execution_idx" ON "nexus"."visual_captures" USING btree ("execution_id","captured_at");--> statement-breakpoint
CREATE INDEX "visual_captures_delete_after_idx" ON "nexus"."visual_captures" USING btree ("delete_after");