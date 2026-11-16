CREATE TABLE "nexus"."agent_memory_items" (
	"id" uuid PRIMARY KEY NOT NULL,
	"agent_id" uuid NOT NULL,
	"content" text NOT NULL,
	"source_execution_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "agent_memory_items_content_chk" CHECK (char_length("nexus"."agent_memory_items"."content") BETWEEN 1 AND 4000)
);
--> statement-breakpoint
ALTER TABLE "nexus"."agent_memory_items" ADD CONSTRAINT "agent_memory_items_agent_id_agents_id_fk" FOREIGN KEY ("agent_id") REFERENCES "nexus"."agents"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "nexus"."agent_memory_items" ADD CONSTRAINT "agent_memory_items_source_execution_id_executions_id_fk" FOREIGN KEY ("source_execution_id") REFERENCES "nexus"."executions"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "agent_memory_items_agent_idx" ON "nexus"."agent_memory_items" USING btree ("agent_id","created_at");