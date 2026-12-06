-- Hybrid is an approved external outcome plus separately verified internal support.
BEGIN;
SET LOCAL lock_timeout='5s';
ALTER TABLE dbo."AutomationControl" ADD COLUMN IF NOT EXISTS "HybridDispatchEnabled" boolean NOT NULL DEFAULT false;
DO $$ BEGIN
 IF NOT EXISTS(SELECT 1 FROM pg_constraint WHERE conrelid='dbo."AutomationControl"'::regclass AND conname='CK_AutomationHybridApproval') THEN
 ALTER TABLE dbo."AutomationControl" ADD CONSTRAINT "CK_AutomationHybridApproval" CHECK(NOT "HybridDispatchEnabled" OR ("Mode"='AUTONOMOUS' AND "ApprovalReference" IS NOT NULL AND length(btrim("ApprovalReference")) BETWEEN 1 AND 500 AND "ApprovedBy" IS NOT NULL AND "ExpiresAt" IS NOT NULL));
 END IF;
END $$;
CREATE TABLE IF NOT EXISTS dbo."HybridDispatchPlans" (
 "WorkOrderId" uuid PRIMARY KEY REFERENCES dbo."WorkOrders"("Id"),
 "ProcurementOutcomeId" uuid NOT NULL REFERENCES dbo."ProcurementOutcomes"("Id"),
 "WorkOrderUpdatedAt" timestamptz NOT NULL,
 "InternalCrewSize" integer NOT NULL CHECK("InternalCrewSize" BETWEEN 1 AND 8),
 "RequiredDepartment" varchar(180),
 "EvidenceReference" text NOT NULL CHECK(length(btrim("EvidenceReference")) BETWEEN 1 AND 500),
 "VerifiedBy" uuid NOT NULL REFERENCES dbo."Users"("Id"),
 "VerifiedAt" timestamptz NOT NULL DEFAULT clock_timestamp(),
 "ExpiresAt" timestamptz NOT NULL CHECK("ExpiresAt">"VerifiedAt")
);
ALTER TABLE dbo."ExternalDispatches" ADD COLUMN IF NOT EXISTS "InternalLeadUserId" uuid REFERENCES dbo."Users"("Id");
ALTER TABLE dbo."ExternalDispatches" ADD COLUMN IF NOT EXISTS "ResetAt" timestamptz;
ALTER TABLE dbo."ExternalDispatches" ADD COLUMN IF NOT EXISTS "ResetBy" uuid REFERENCES dbo."Users"("Id");
ALTER TABLE dbo."ExternalDispatches" ADD COLUMN IF NOT EXISTS "ResetReason" text;
COMMIT;
