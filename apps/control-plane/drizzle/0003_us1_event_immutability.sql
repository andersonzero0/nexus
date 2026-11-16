-- execution_events and transcript_entries are insert-only (data-model). Rows are removed only by the
-- ON DELETE CASCADE of their execution (retention / explicit deletion), never edited in place.
CREATE OR REPLACE FUNCTION "nexus"."reject_row_update"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION '% is insert-only (UPDATE rejected)', TG_TABLE_NAME
    USING ERRCODE = 'insufficient_privilege';
END;
$$;
--> statement-breakpoint
CREATE TRIGGER "execution_events_no_update"
  BEFORE UPDATE ON "nexus"."execution_events"
  FOR EACH ROW EXECUTE FUNCTION "nexus"."reject_row_update"();
--> statement-breakpoint
CREATE TRIGGER "transcript_entries_no_update"
  BEFORE UPDATE ON "nexus"."transcript_entries"
  FOR EACH ROW EXECUTE FUNCTION "nexus"."reject_row_update"();
