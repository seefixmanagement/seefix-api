-- SEEFIX production DDL: durable Maintenance Request draft regeneration jobs.
-- Apply to the NEW production PostgreSQL database before deploying the updated
-- seefix-agents, seefix-api, and Web Admin code. This script contains all DDL
-- needed for this feature; it does not change existing reports or requests.
--
-- Run with psql -X -v ON_ERROR_STOP=1 -f <this-file> after taking a production
-- backup. Confirm the connection target before running. Safe to run again.

BEGIN;
SET LOCAL lock_timeout = '10s';
SET LOCAL statement_timeout = '120s';

DO $preflight$
BEGIN
  IF to_regnamespace('dbo') IS NULL
     OR to_regclass('dbo."Reports"') IS NULL
     OR to_regclass('dbo."Users"') IS NULL
     OR to_regclass('dbo."MaintenanceRequests"') IS NULL
     OR to_regclass('dbo."MaintenanceReviews"') IS NULL
     OR to_regprocedure('dbo."SetUpdatedAt"()') IS NULL THEN
    RAISE EXCEPTION 'SEEFIX base dbo schema is missing; no draft-job DDL was applied';
  END IF;
END
$preflight$;

CREATE TABLE IF NOT EXISTS "dbo"."MaintenanceRequestDraftJobs" (
  "Id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "ReportId" uuid NOT NULL REFERENCES "dbo"."Reports"("Id") ON DELETE CASCADE,
  "RequestedBy" uuid NULL REFERENCES "dbo"."Users"("Id") ON DELETE SET NULL,
  "Status" varchar(20) NOT NULL DEFAULT 'PENDING',
  "AttemptCount" integer NOT NULL DEFAULT 0,
  "ClaimedAt" timestamptz NULL,
  "ClaimedBy" varchar(150) NULL,
  "FinishedAt" timestamptz NULL,
  "LastError" text NULL,
  "CreatedAt" timestamptz NOT NULL DEFAULT now(),
  "UpdatedAt" timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "CK_MaintenanceRequestDraftJobs_Status"
    CHECK ("Status" IN ('PENDING','PROCESSING','COMPLETED','FAILED','SUPERSEDED')),
  CONSTRAINT "CK_MaintenanceRequestDraftJobs_Attempt"
    CHECK ("AttemptCount" >= 0)
);

CREATE UNIQUE INDEX IF NOT EXISTS "UX_MaintenanceRequestDraftJobs_Active"
  ON "dbo"."MaintenanceRequestDraftJobs" ("ReportId")
  WHERE "Status" IN ('PENDING','PROCESSING');
CREATE INDEX IF NOT EXISTS "IX_MaintenanceRequestDraftJobs_Queue"
  ON "dbo"."MaintenanceRequestDraftJobs" ("CreatedAt", "Id")
  WHERE "Status" = 'PENDING';
CREATE INDEX IF NOT EXISTS "IX_MaintenanceRequestDraftJobs_Report"
  ON "dbo"."MaintenanceRequestDraftJobs" ("ReportId", "CreatedAt" DESC);

DO $trigger$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_trigger t
    WHERE t.tgrelid = 'dbo."MaintenanceRequestDraftJobs"'::regclass
      AND t.tgname = 'TR_MaintenanceRequestDraftJobs_UpdatedAt'
      AND NOT t.tgisinternal
  ) THEN
    CREATE TRIGGER "TR_MaintenanceRequestDraftJobs_UpdatedAt"
      BEFORE UPDATE ON "dbo"."MaintenanceRequestDraftJobs"
      FOR EACH ROW EXECUTE FUNCTION "dbo"."SetUpdatedAt"();
  END IF;
END
$trigger$;

-- Reject an existing object with an incompatible shape instead of silently
-- treating CREATE IF NOT EXISTS as a successful upgrade.
DO $verify$
DECLARE
  required_columns text[] := ARRAY[
    'Id','ReportId','RequestedBy','Status','AttemptCount','ClaimedAt',
    'ClaimedBy','FinishedAt','LastError','CreatedAt','UpdatedAt'
  ];
  missing_columns text[];
  index_count integer;
BEGIN
  SELECT array_agg(name) INTO missing_columns
  FROM unnest(required_columns) AS name
  WHERE NOT EXISTS (
    SELECT 1 FROM information_schema.columns c
    WHERE c.table_schema = 'dbo'
      AND c.table_name = 'MaintenanceRequestDraftJobs'
      AND c.column_name = name
  );
  IF missing_columns IS NOT NULL THEN
    RAISE EXCEPTION 'Draft-job table is missing columns: %', missing_columns;
  END IF;

  SELECT count(*) INTO index_count FROM pg_indexes
  WHERE schemaname = 'dbo' AND tablename = 'MaintenanceRequestDraftJobs'
    AND indexname IN (
      'UX_MaintenanceRequestDraftJobs_Active',
      'IX_MaintenanceRequestDraftJobs_Queue',
      'IX_MaintenanceRequestDraftJobs_Report'
    );
  IF index_count <> 3 THEN
    RAISE EXCEPTION 'Draft-job indexes are incomplete: found % of 3', index_count;
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_trigger t
    WHERE t.tgrelid = 'dbo."MaintenanceRequestDraftJobs"'::regclass
      AND t.tgname = 'TR_MaintenanceRequestDraftJobs_UpdatedAt'
      AND NOT t.tgisinternal
  ) THEN
    RAISE EXCEPTION 'Draft-job UpdatedAt trigger is missing';
  END IF;
END
$verify$;

COMMIT;

SELECT current_database() AS "Database",
       current_setting('server_version') AS "PostgreSQLVersion",
       'dbo.MaintenanceRequestDraftJobs' AS "UpdatedObject",
       'READY' AS "Result";
