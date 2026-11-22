CREATE TABLE "nexus"."conversation_events" (
	"id" uuid PRIMARY KEY NOT NULL,
	"conversation_id" uuid NOT NULL,
	"seq" bigint NOT NULL,
	"type" text NOT NULL,
	"at" timestamp with time zone DEFAULT now() NOT NULL,
	"actor" text NOT NULL,
	"turn_id" uuid,
	"payload" jsonb NOT NULL,
	CONSTRAINT "conversation_events_conversation_seq_uq" UNIQUE("conversation_id","seq"),
	CONSTRAINT "conversation_events_actor_chk" CHECK ("nexus"."conversation_events"."actor" IN ('user','platform','agent')),
	CONSTRAINT "conversation_events_seq_chk" CHECK ("nexus"."conversation_events"."seq" > 0)
);
--> statement-breakpoint
CREATE TABLE "nexus"."conversation_handoffs" (
	"id" uuid PRIMARY KEY NOT NULL,
	"from_conversation_id" uuid NOT NULL,
	"mode" text NOT NULL,
	"turn_id" uuid,
	"status" text NOT NULL,
	"draft" text,
	"error" jsonb,
	"to_conversation_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"decided_at" timestamp with time zone,
	CONSTRAINT "conversation_handoffs_mode_chk" CHECK ("nexus"."conversation_handoffs"."mode" IN ('agent','manual')),
	CONSTRAINT "conversation_handoffs_status_chk" CHECK ("nexus"."conversation_handoffs"."status" IN ('generating','ready','failed','cancelled','confirmed')),
	CONSTRAINT "conversation_handoffs_draft_chk" CHECK ("nexus"."conversation_handoffs"."draft" IS NULL OR char_length("nexus"."conversation_handoffs"."draft") <= 20000)
);
--> statement-breakpoint
CREATE TABLE "nexus"."conversation_messages" (
	"id" uuid PRIMARY KEY NOT NULL,
	"conversation_id" uuid NOT NULL,
	"ordinal" integer NOT NULL,
	"client_message_id" uuid NOT NULL,
	"text" text NOT NULL,
	"status" text NOT NULL,
	"turn_id" uuid,
	"delivered_step_index" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"delivered_at" timestamp with time zone,
	"discarded_at" timestamp with time zone,
	CONSTRAINT "conversation_messages_client_uq" UNIQUE("conversation_id","client_message_id"),
	CONSTRAINT "conversation_messages_ordinal_uq" UNIQUE("conversation_id","ordinal"),
	CONSTRAINT "conversation_messages_status_chk" CHECK ("nexus"."conversation_messages"."status" IN ('pending','delivered','discarded')),
	CONSTRAINT "conversation_messages_text_chk" CHECK (char_length("nexus"."conversation_messages"."text") BETWEEN 1 AND 20000),
	CONSTRAINT "conversation_messages_pending_chk" CHECK ("nexus"."conversation_messages"."status" <> 'pending' OR ("nexus"."conversation_messages"."turn_id" IS NULL AND "nexus"."conversation_messages"."delivered_at" IS NULL)),
	CONSTRAINT "conversation_messages_delivered_chk" CHECK ("nexus"."conversation_messages"."status" <> 'delivered' OR ("nexus"."conversation_messages"."turn_id" IS NOT NULL AND "nexus"."conversation_messages"."delivered_at" IS NOT NULL)),
	CONSTRAINT "conversation_messages_discarded_chk" CHECK ("nexus"."conversation_messages"."status" <> 'discarded' OR "nexus"."conversation_messages"."discarded_at" IS NOT NULL)
);
--> statement-breakpoint
CREATE TABLE "nexus"."conversations" (
	"id" uuid PRIMARY KEY NOT NULL,
	"owner_id" uuid NOT NULL,
	"agent_id" uuid NOT NULL,
	"title" text NOT NULL,
	"title_source" text DEFAULT 'auto' NOT NULL,
	"seed_note" text,
	"continues_from_id" uuid,
	"continued_by_id" uuid,
	"active_turn_id" uuid,
	"next_turn_number" integer DEFAULT 1 NOT NULL,
	"context_tokens" integer DEFAULT 0 NOT NULL,
	"context_model_id" text,
	"tokens_per_char" numeric(8, 6),
	"cost_usd" numeric(12, 6) DEFAULT '0' NOT NULL,
	"cost_partial" boolean DEFAULT false NOT NULL,
	"tool_turns" integer DEFAULT 0 NOT NULL,
	"last_tool_turn_at" timestamp with time zone,
	"last_seq" bigint DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_activity_at" timestamp with time zone DEFAULT now() NOT NULL,
	"archived_at" timestamp with time zone,
	CONSTRAINT "conversations_title_chk" CHECK (char_length("nexus"."conversations"."title") BETWEEN 1 AND 120),
	CONSTRAINT "conversations_title_source_chk" CHECK ("nexus"."conversations"."title_source" IN ('auto','owner')),
	CONSTRAINT "conversations_seed_note_chk" CHECK ("nexus"."conversations"."seed_note" IS NULL OR char_length("nexus"."conversations"."seed_note") <= 20000),
	CONSTRAINT "conversations_context_tokens_chk" CHECK ("nexus"."conversations"."context_tokens" >= 0),
	CONSTRAINT "conversations_tokens_per_char_chk" CHECK ("nexus"."conversations"."tokens_per_char" IS NULL OR "nexus"."conversations"."tokens_per_char" > 0),
	CONSTRAINT "conversations_tool_turns_chk" CHECK ("nexus"."conversations"."tool_turns" >= 0),
	CONSTRAINT "conversations_continues_from_chk" CHECK ("nexus"."conversations"."continues_from_id" IS NULL OR "nexus"."conversations"."continues_from_id" <> "nexus"."conversations"."id")
);
--> statement-breakpoint
ALTER TABLE "nexus"."model_catalog_entries" ADD COLUMN "context_window_source" text;--> statement-breakpoint
ALTER TABLE "nexus"."executions" ADD COLUMN "conversation_id" uuid;--> statement-breakpoint
ALTER TABLE "nexus"."executions" ADD COLUMN "turn_number" integer;--> statement-breakpoint
ALTER TABLE "nexus"."executions" ADD COLUMN "turn_kind" text;--> statement-breakpoint
ALTER TABLE "nexus"."executions" ADD COLUMN "lease_mode" text DEFAULT 'upfront' NOT NULL;--> statement-breakpoint
ALTER TABLE "nexus"."executions" ADD COLUMN "excluded_from_context" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "nexus"."conversation_events" ADD CONSTRAINT "conversation_events_conversation_id_conversations_id_fk" FOREIGN KEY ("conversation_id") REFERENCES "nexus"."conversations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "nexus"."conversation_handoffs" ADD CONSTRAINT "conversation_handoffs_from_conversation_id_conversations_id_fk" FOREIGN KEY ("from_conversation_id") REFERENCES "nexus"."conversations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "nexus"."conversation_handoffs" ADD CONSTRAINT "conversation_handoffs_turn_id_executions_id_fk" FOREIGN KEY ("turn_id") REFERENCES "nexus"."executions"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "nexus"."conversation_handoffs" ADD CONSTRAINT "conversation_handoffs_to_conversation_id_conversations_id_fk" FOREIGN KEY ("to_conversation_id") REFERENCES "nexus"."conversations"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "nexus"."conversation_messages" ADD CONSTRAINT "conversation_messages_conversation_id_conversations_id_fk" FOREIGN KEY ("conversation_id") REFERENCES "nexus"."conversations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "nexus"."conversation_messages" ADD CONSTRAINT "conversation_messages_turn_id_executions_id_fk" FOREIGN KEY ("turn_id") REFERENCES "nexus"."executions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "nexus"."conversations" ADD CONSTRAINT "conversations_owner_id_local_users_id_fk" FOREIGN KEY ("owner_id") REFERENCES "nexus"."local_users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "nexus"."conversations" ADD CONSTRAINT "conversations_agent_id_agents_id_fk" FOREIGN KEY ("agent_id") REFERENCES "nexus"."agents"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "nexus"."conversations" ADD CONSTRAINT "conversations_continues_from_id_conversations_id_fk" FOREIGN KEY ("continues_from_id") REFERENCES "nexus"."conversations"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "nexus"."conversations" ADD CONSTRAINT "conversations_continued_by_id_conversations_id_fk" FOREIGN KEY ("continued_by_id") REFERENCES "nexus"."conversations"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "nexus"."conversations" ADD CONSTRAINT "conversations_active_turn_id_executions_id_fk" FOREIGN KEY ("active_turn_id") REFERENCES "nexus"."executions"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "conversation_handoffs_generating_uq" ON "nexus"."conversation_handoffs" USING btree ("from_conversation_id") WHERE "nexus"."conversation_handoffs"."status" = 'generating';--> statement-breakpoint
CREATE INDEX "conversation_handoffs_from_idx" ON "nexus"."conversation_handoffs" USING btree ("from_conversation_id");--> statement-breakpoint
CREATE INDEX "conversation_messages_pending_idx" ON "nexus"."conversation_messages" USING btree ("conversation_id","ordinal") WHERE "nexus"."conversation_messages"."status" = 'pending';--> statement-breakpoint
CREATE INDEX "conversations_owner_agent_activity_idx" ON "nexus"."conversations" USING btree ("owner_id","agent_id","last_activity_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "conversations_owner_tool_turn_idx" ON "nexus"."conversations" USING btree ("owner_id","last_tool_turn_at" DESC NULLS LAST) WHERE "nexus"."conversations"."tool_turns" > 0;--> statement-breakpoint
CREATE INDEX "conversations_activity_idx" ON "nexus"."conversations" USING btree ("last_activity_at");--> statement-breakpoint
CREATE INDEX "executions_conversation_turn_idx" ON "nexus"."executions" USING btree ("conversation_id","turn_number");--> statement-breakpoint
ALTER TABLE "nexus"."executions" ADD CONSTRAINT "executions_conversation_turn_uq" UNIQUE("conversation_id","turn_number");--> statement-breakpoint
ALTER TABLE "nexus"."model_catalog_entries" ADD CONSTRAINT "model_catalog_window_source_chk" CHECK ("nexus"."model_catalog_entries"."context_window_source" IS NULL OR "nexus"."model_catalog_entries"."context_window_source" IN ('provider','runtime_probe','assumed_default'));--> statement-breakpoint
ALTER TABLE "nexus"."model_catalog_entries" ADD CONSTRAINT "model_catalog_window_pair_chk" CHECK ("nexus"."model_catalog_entries"."context_window" IS NOT NULL OR "nexus"."model_catalog_entries"."context_window_source" IS NULL);--> statement-breakpoint
ALTER TABLE "nexus"."executions" ADD CONSTRAINT "executions_turn_kind_chk" CHECK ("nexus"."executions"."turn_kind" IS NULL OR "nexus"."executions"."turn_kind" IN ('reply','handoff'));--> statement-breakpoint
ALTER TABLE "nexus"."executions" ADD CONSTRAINT "executions_lease_mode_chk" CHECK ("nexus"."executions"."lease_mode" IN ('upfront','deferred'));--> statement-breakpoint
ALTER TABLE "nexus"."executions" ADD CONSTRAINT "executions_turn_columns_chk" CHECK (("nexus"."executions"."conversation_id" IS NULL) = ("nexus"."executions"."turn_number" IS NULL) AND ("nexus"."executions"."conversation_id" IS NULL) = ("nexus"."executions"."turn_kind" IS NULL));--> statement-breakpoint
ALTER TABLE "nexus"."executions" ADD CONSTRAINT "executions_turn_lease_chk" CHECK ("nexus"."executions"."turn_kind" IS NULL OR "nexus"."executions"."lease_mode" = 'deferred');--> statement-breakpoint
-- The circular foreign key is added by hand: conversations.ts imports executions.ts, so the Drizzle schema cannot reference
-- conversations from executions without an import cycle. Conversation deletion removes its turns first (research R12).
ALTER TABLE "nexus"."executions" ADD CONSTRAINT "executions_conversation_id_conversations_id_fk" FOREIGN KEY ("conversation_id") REFERENCES "nexus"."conversations"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
-- conversation_events is insert-only, like execution_events (the function comes from 0003).
CREATE TRIGGER "conversation_events_no_update"
  BEFORE UPDATE ON "nexus"."conversation_events"
  FOR EACH ROW EXECUTE FUNCTION "nexus"."reject_row_update"();
--> statement-breakpoint
-- Windows known before this feature were reported by the provider itself (Anthropic, scripted); the OpenAI-compatible verifier never reported one.
UPDATE "nexus"."model_catalog_entries" SET "context_window_source" = 'provider' WHERE "context_window" IS NOT NULL AND "context_window_source" IS NULL;
