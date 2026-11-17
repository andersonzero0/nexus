CREATE TABLE "nexus"."approval_policies" (
	"id" uuid PRIMARY KEY NOT NULL,
	"owner_id" uuid NOT NULL,
	"resource_type" text,
	"resource_id" uuid,
	"capability_key" text NOT NULL,
	"requires_approval" boolean NOT NULL,
	"expiry_s" integer,
	"is_default" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "approval_policies_target_chk" CHECK (("nexus"."approval_policies"."resource_type" IS NULL) <> ("nexus"."approval_policies"."resource_id" IS NULL)),
	CONSTRAINT "approval_policies_type_chk" CHECK ("nexus"."approval_policies"."resource_type" IS NULL OR "nexus"."approval_policies"."resource_type" IN ('desktop','browser','terminal','filesystem','host_filesystem','host_terminal','mcp_server')),
	CONSTRAINT "approval_policies_expiry_chk" CHECK ("nexus"."approval_policies"."expiry_s" IS NULL OR "nexus"."approval_policies"."expiry_s" > 0)
);
--> statement-breakpoint
CREATE TABLE "nexus"."approval_requests" (
	"id" uuid PRIMARY KEY NOT NULL,
	"owner_id" uuid NOT NULL,
	"execution_id" uuid NOT NULL,
	"agent_id" uuid NOT NULL,
	"resource_id" uuid,
	"tool_invocation_id" uuid NOT NULL,
	"capability_key" text NOT NULL,
	"operation" text NOT NULL,
	"params_masked" jsonb NOT NULL,
	"input_ciphertext" "bytea",
	"input_key_version" integer,
	"policy_id" uuid,
	"status" text DEFAULT 'pending' NOT NULL,
	"requested_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone,
	"decided_at" timestamp with time zone,
	"decision_note" text,
	"outcome" text,
	CONSTRAINT "approval_requests_status_chk" CHECK ("nexus"."approval_requests"."status" IN ('pending','approved','rejected','expired','cancelled')),
	CONSTRAINT "approval_requests_outcome_chk" CHECK ("nexus"."approval_requests"."outcome" IS NULL OR "nexus"."approval_requests"."outcome" IN ('executed_succeeded','executed_failed','not_executed')),
	CONSTRAINT "approval_requests_decided_chk" CHECK (("nexus"."approval_requests"."status" = 'pending') = ("nexus"."approval_requests"."decided_at" IS NULL))
);
--> statement-breakpoint
ALTER TABLE "nexus"."approval_policies" ADD CONSTRAINT "approval_policies_owner_id_local_users_id_fk" FOREIGN KEY ("owner_id") REFERENCES "nexus"."local_users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "nexus"."approval_policies" ADD CONSTRAINT "approval_policies_resource_id_resources_id_fk" FOREIGN KEY ("resource_id") REFERENCES "nexus"."resources"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "nexus"."approval_requests" ADD CONSTRAINT "approval_requests_owner_id_local_users_id_fk" FOREIGN KEY ("owner_id") REFERENCES "nexus"."local_users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "nexus"."approval_requests" ADD CONSTRAINT "approval_requests_execution_id_executions_id_fk" FOREIGN KEY ("execution_id") REFERENCES "nexus"."executions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "nexus"."approval_requests" ADD CONSTRAINT "approval_requests_agent_id_agents_id_fk" FOREIGN KEY ("agent_id") REFERENCES "nexus"."agents"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "nexus"."approval_requests" ADD CONSTRAINT "approval_requests_resource_id_resources_id_fk" FOREIGN KEY ("resource_id") REFERENCES "nexus"."resources"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "nexus"."approval_requests" ADD CONSTRAINT "approval_requests_tool_invocation_id_tool_invocations_id_fk" FOREIGN KEY ("tool_invocation_id") REFERENCES "nexus"."tool_invocations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "nexus"."approval_requests" ADD CONSTRAINT "approval_requests_policy_id_approval_policies_id_fk" FOREIGN KEY ("policy_id") REFERENCES "nexus"."approval_policies"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "approval_policies_type_uq" ON "nexus"."approval_policies" USING btree ("owner_id","capability_key","resource_type") WHERE "nexus"."approval_policies"."resource_id" IS NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "approval_policies_resource_uq" ON "nexus"."approval_policies" USING btree ("owner_id","capability_key","resource_id") WHERE "nexus"."approval_policies"."resource_id" IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "approval_requests_invocation_uq" ON "nexus"."approval_requests" USING btree ("tool_invocation_id");--> statement-breakpoint
CREATE INDEX "approval_requests_execution_idx" ON "nexus"."approval_requests" USING btree ("execution_id");--> statement-breakpoint
CREATE INDEX "approval_requests_pending_idx" ON "nexus"."approval_requests" USING btree ("owner_id","requested_at") WHERE "nexus"."approval_requests"."status" = 'pending';