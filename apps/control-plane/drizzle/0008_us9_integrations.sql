CREATE TABLE "nexus"."integrations" (
	"id" uuid PRIMARY KEY NOT NULL,
	"owner_id" uuid NOT NULL,
	"name" text NOT NULL,
	"kind" text DEFAULT 'mcp_streamable_http' NOT NULL,
	"url" text NOT NULL,
	"auth_ciphertext" "bytea",
	"key_version" integer,
	"status" text DEFAULT 'disconnected' NOT NULL,
	"status_reason" text,
	"last_checked_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "integrations_kind_chk" CHECK ("nexus"."integrations"."kind" IN ('mcp_streamable_http')),
	CONSTRAINT "integrations_status_chk" CHECK ("nexus"."integrations"."status" IN ('connected','disconnected','unauthorized','error')),
	CONSTRAINT "integrations_auth_chk" CHECK (("nexus"."integrations"."auth_ciphertext" IS NULL) = ("nexus"."integrations"."key_version" IS NULL))
);
--> statement-breakpoint
ALTER TABLE "nexus"."approval_policies" DROP CONSTRAINT "approval_policies_target_chk";--> statement-breakpoint
DROP INDEX "nexus"."approval_policies_type_uq";--> statement-breakpoint
ALTER TABLE "nexus"."approval_policies" ADD COLUMN "tool_id" uuid;--> statement-breakpoint
ALTER TABLE "nexus"."integrations" ADD CONSTRAINT "integrations_owner_id_local_users_id_fk" FOREIGN KEY ("owner_id") REFERENCES "nexus"."local_users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "integrations_owner_name_uq" ON "nexus"."integrations" USING btree ("owner_id","name");--> statement-breakpoint
CREATE INDEX "integrations_owner_idx" ON "nexus"."integrations" USING btree ("owner_id");--> statement-breakpoint
ALTER TABLE "nexus"."tools" ADD CONSTRAINT "tools_integration_id_integrations_id_fk" FOREIGN KEY ("integration_id") REFERENCES "nexus"."integrations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "nexus"."approval_policies" ADD CONSTRAINT "approval_policies_tool_id_tools_id_fk" FOREIGN KEY ("tool_id") REFERENCES "nexus"."tools"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "approval_policies_tool_uq" ON "nexus"."approval_policies" USING btree ("owner_id","capability_key","tool_id") WHERE "nexus"."approval_policies"."tool_id" IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "approval_policies_type_uq" ON "nexus"."approval_policies" USING btree ("owner_id","capability_key","resource_type") WHERE "nexus"."approval_policies"."resource_id" IS NULL AND "nexus"."approval_policies"."tool_id" IS NULL;--> statement-breakpoint
ALTER TABLE "nexus"."approval_policies" ADD CONSTRAINT "approval_policies_target_chk" CHECK (("nexus"."approval_policies"."resource_type" IS NOT NULL)::int + ("nexus"."approval_policies"."resource_id" IS NOT NULL)::int + ("nexus"."approval_policies"."tool_id" IS NOT NULL)::int = 1);