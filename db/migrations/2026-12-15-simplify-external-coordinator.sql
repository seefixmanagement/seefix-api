-- Keep all historical delivery and acknowledgment evidence. A manual assignment has no automation job.
BEGIN;
ALTER TABLE dbo."ExternalDispatches" ADD COLUMN IF NOT EXISTS "AdministrativeOnly" boolean NOT NULL DEFAULT false;
ALTER TABLE dbo."ExternalDispatches" ALTER COLUMN "JobId" DROP NOT NULL;
-- Retain the existing trigger identity for compatibility; replace only its gate.
CREATE OR REPLACE FUNCTION dbo."AutomationRequireExternalAcknowledgment"()
RETURNS trigger LANGUAGE plpgsql AS $function$
DECLARE coordinator uuid;
BEGIN
 IF OLD."Status"='ASSIGNED' AND NEW."Status"='IN_PROGRESS' THEN
  SELECT d."CoordinatorUserId" INTO coordinator FROM dbo."ExternalDispatches" d
  WHERE d."WorkOrderId"=OLD."Id" AND d."AssignedAt"=OLD."AssignedAt" AND d."ProcurementOutcomeId"=OLD."ProcurementOutcomeId" AND d."ResetAt" IS NULL;
  IF coordinator IS NOT NULL AND (
   NEW."StartedBy" IS DISTINCT FROM coordinator OR NEW."StartedAt" IS NULL
   OR current_setting('app.external_start_work_order',true) IS DISTINCT FROM OLD."Id"::text
   OR length(btrim(COALESCE(current_setting('app.external_start_reference',true),''))) NOT BETWEEN 1 AND 500
  ) THEN RAISE EXCEPTION 'Assigned coordinator must record actual authorized external work commencement' USING ERRCODE='23514',CONSTRAINT='CK_AutomationExternalStartConfirmation'; END IF;
 END IF;
 RETURN NEW;
END;
$function$;
COMMIT;
