-- Apply before deploying the API and Agent draft-job code. Safe to run again.
BEGIN;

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
  CONSTRAINT "CK_MaintenanceRequestDraftJobs_Attempt" CHECK ("AttemptCount" >= 0)
);

CREATE UNIQUE INDEX IF NOT EXISTS "UX_MaintenanceRequestDraftJobs_Active"
  ON "dbo"."MaintenanceRequestDraftJobs" ("ReportId")
  WHERE "Status" IN ('PENDING','PROCESSING');
CREATE INDEX IF NOT EXISTS "IX_MaintenanceRequestDraftJobs_Queue"
  ON "dbo"."MaintenanceRequestDraftJobs" ("CreatedAt", "Id")
  WHERE "Status" = 'PENDING';
CREATE INDEX IF NOT EXISTS "IX_MaintenanceRequestDraftJobs_Report"
  ON "dbo"."MaintenanceRequestDraftJobs" ("ReportId", "CreatedAt" DESC);

DO $$ BEGIN
  CREATE TRIGGER "TR_MaintenanceRequestDraftJobs_UpdatedAt"
    BEFORE UPDATE ON "dbo"."MaintenanceRequestDraftJobs"
    FOR EACH ROW EXECUTE FUNCTION "dbo"."SetUpdatedAt"();
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

COMMIT;
