-- audit_records is append-only (research R5, FR-056).
-- Defence in depth: (1) a trigger rejects UPDATE/DELETE/TRUNCATE for every role including the owner;
-- (2) privileges are revoked from PUBLIC and from the migrating role.
CREATE OR REPLACE FUNCTION "nexus"."audit_records_reject_mutation"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'audit_records is append-only (% rejected)', TG_OP
    USING ERRCODE = 'insufficient_privilege';
END;
$$;
--> statement-breakpoint
CREATE TRIGGER "audit_records_no_update_delete"
  BEFORE UPDATE OR DELETE ON "nexus"."audit_records"
  FOR EACH ROW EXECUTE FUNCTION "nexus"."audit_records_reject_mutation"();
--> statement-breakpoint
CREATE TRIGGER "audit_records_no_truncate"
  BEFORE TRUNCATE ON "nexus"."audit_records"
  FOR EACH STATEMENT EXECUTE FUNCTION "nexus"."audit_records_reject_mutation"();
--> statement-breakpoint
REVOKE UPDATE, DELETE, TRUNCATE ON "nexus"."audit_records" FROM PUBLIC;
--> statement-breakpoint
DO $$
BEGIN
  EXECUTE format('REVOKE UPDATE, DELETE, TRUNCATE ON "nexus"."audit_records" FROM %I', current_user);
END
$$;
