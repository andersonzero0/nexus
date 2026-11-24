ALTER TABLE "nexus"."visual_captures" ALTER COLUMN "resource_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "nexus"."visual_captures" ADD COLUMN "source" text DEFAULT 'screenshot' NOT NULL;--> statement-breakpoint
ALTER TABLE "nexus"."visual_captures" ADD CONSTRAINT "visual_captures_source_chk" CHECK ("nexus"."visual_captures"."source" IN ('screenshot','tool_result','mcp','upload'));