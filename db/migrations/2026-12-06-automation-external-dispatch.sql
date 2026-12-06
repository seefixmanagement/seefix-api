-- External assignment and explicit delivery evidence. Disabled by default.
BEGIN;
SET LOCAL lock_timeout='5s';
ALTER TABLE dbo."AutomationControl" ADD COLUMN IF NOT EXISTS "ExternalDispatchEnabled" boolean NOT NULL DEFAULT false;
DO $$ BEGIN
 IF NOT EXISTS(SELECT 1 FROM pg_constraint WHERE conrelid='dbo."AutomationControl"'::regclass AND conname='CK_AutomationExternalApproval') THEN
 ALTER TABLE dbo."AutomationControl" ADD CONSTRAINT "CK_AutomationExternalApproval" CHECK(NOT "ExternalDispatchEnabled" OR ("Mode"='AUTONOMOUS' AND "ApprovalReference" IS NOT NULL AND length(btrim("ApprovalReference")) BETWEEN 1 AND 500 AND "ApprovedBy" IS NOT NULL AND "ExpiresAt" IS NOT NULL));
 END IF;
END $$;
CREATE TABLE IF NOT EXISTS dbo."ExternalDispatches" (
 "Id" bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
 "WorkOrderId" uuid NOT NULL REFERENCES dbo."WorkOrders"("Id"),
 "ProcurementOutcomeId" uuid NOT NULL REFERENCES dbo."ProcurementOutcomes"("Id"),
 "JobId" bigint NOT NULL UNIQUE REFERENCES dbo."AutomationWorkflowJobs"("Id"),
 "CoordinatorUserId" uuid NOT NULL REFERENCES dbo."Users"("Id"),
 "AssignedAt" timestamptz NOT NULL,
 "DeliveryChannel" text NOT NULL CHECK("DeliveryChannel" IN ('EMAIL','DOCUMENT','DIRECT_COORDINATION')),
 "Status" text NOT NULL DEFAULT 'PENDING_DELIVERY' CHECK("Status" IN ('PENDING_DELIVERY','DELIVERED','ACKNOWLEDGED')),
 "DeliveryReference" text,
 "DeliveredBy" uuid REFERENCES dbo."Users"("Id"),
 "DeliveredAt" timestamptz,
 "AcknowledgmentReference" text,
 "AcknowledgedBy" uuid REFERENCES dbo."Users"("Id"),
 "AcknowledgedAt" timestamptz,
 UNIQUE("WorkOrderId","AssignedAt"),
 CHECK("Status"='PENDING_DELIVERY' OR ("DeliveredAt" IS NOT NULL AND "DeliveredBy" IS NOT NULL AND "DeliveryReference" IS NOT NULL AND length(btrim("DeliveryReference")) BETWEEN 1 AND 500)),
 CHECK("Status"<>'ACKNOWLEDGED' OR ("AcknowledgedAt" IS NOT NULL AND "AcknowledgedBy" IS NOT NULL AND "AcknowledgmentReference" IS NOT NULL AND length(btrim("AcknowledgmentReference")) BETWEEN 1 AND 500))
);
CREATE INDEX IF NOT EXISTS "IX_AutomationExternalDispatchCoordinator" ON dbo."ExternalDispatches"("CoordinatorUserId","WorkOrderId");
-- Even administrators cannot start an automatically assigned external job
-- before the actual recipient acknowledgment has been recorded.
CREATE OR REPLACE FUNCTION dbo."AutomationRequireExternalAcknowledgment"() RETURNS trigger LANGUAGE plpgsql AS $fn$
BEGIN
 IF OLD."Status"='ASSIGNED' AND NEW."Status"='IN_PROGRESS' AND EXISTS(
 SELECT 1 FROM dbo."ExternalDispatches" d WHERE d."WorkOrderId"=OLD."Id" AND d."AssignedAt"=OLD."AssignedAt" AND d."Status"<>'ACKNOWLEDGED'
 ) THEN RAISE EXCEPTION 'External work requires recorded delivery and acknowledgment' USING ERRCODE='23514',CONSTRAINT='CK_AutomationExternalAcknowledgment'; END IF;
 RETURN NEW;
END;
$fn$;
DROP TRIGGER IF EXISTS "TR_AutomationRequireExternalAcknowledgment" ON dbo."WorkOrders";
CREATE TRIGGER "TR_AutomationRequireExternalAcknowledgment" BEFORE UPDATE OF "Status" ON dbo."WorkOrders" FOR EACH ROW EXECUTE FUNCTION dbo."AutomationRequireExternalAcknowledgment"();
COMMIT;
