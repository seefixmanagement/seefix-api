-- V3 autonomous internal dispatch: explicit disabled service principal, approval gate,
-- durable reservations and conflict protection. No automatic execution on migration.
BEGIN;
SET LOCAL lock_timeout='5s';
-- Install the constraint before inserting the service principal. A real
-- deployment can have deferred constraint triggers on Users, and PostgreSQL
-- rejects ALTER TABLE after an insert has queued such trigger events.
DO $$
BEGIN
 IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='dbo."Users"'::regclass AND conname='CK_V3SystemPrincipalDisabled') THEN
  ALTER TABLE dbo."Users" ADD CONSTRAINT "CK_V3SystemPrincipalDisabled"
  CHECK ("Id"<>'f3000000-0000-4000-8000-000000000001' OR ("IsActive" IS FALSE AND "Email"='seefix-v3-system@example.invalid' AND "PasswordHash"='!DISABLED-SYSTEM-PRINCIPAL!'));
 END IF;
END $$;
INSERT INTO dbo."Users" ("Id","FullName","Email","PasswordHash","Role","IsActive","EmailVerificationRequired")
VALUES ('f3000000-0000-4000-8000-000000000001','SEEFIX V3 Automation (system)','seefix-v3-system@example.invalid','!DISABLED-SYSTEM-PRINCIPAL!','WORKER',false,false)
ON CONFLICT ("Id") DO NOTHING;
DO $$
BEGIN
 IF NOT EXISTS (SELECT 1 FROM dbo."Users" WHERE "Id"='f3000000-0000-4000-8000-000000000001'
 AND "IsActive" IS FALSE AND "Email"='seefix-v3-system@example.invalid' AND "PasswordHash"='!DISABLED-SYSTEM-PRINCIPAL!') THEN
  RAISE EXCEPTION 'V3 system principal conflicts with an existing account';
 END IF;
END $$;
CREATE TABLE IF NOT EXISTS dbo."V3AutomationControl" (
 "Id" integer PRIMARY KEY CHECK ("Id"=1),
 "Mode" text NOT NULL DEFAULT 'SHADOW' CHECK ("Mode" IN ('MANUAL','SHADOW','ASSISTED','AUTONOMOUS')),
 "InternalDispatchEnabled" boolean NOT NULL DEFAULT false,
 "ApprovalReference" text,
 "ApprovedBy" uuid REFERENCES dbo."Users"("Id"),
 "ExpiresAt" timestamptz,
 "Revision" bigint NOT NULL DEFAULT 0,
 "UpdatedAt" timestamptz NOT NULL DEFAULT now(),
 CHECK (NOT "InternalDispatchEnabled" OR ("Mode"='AUTONOMOUS' AND "ApprovalReference" IS NOT NULL AND length(btrim("ApprovalReference")) BETWEEN 1 AND 500 AND "ApprovedBy" IS NOT NULL AND "ExpiresAt" IS NOT NULL))
);
INSERT INTO dbo."V3AutomationControl" ("Id") VALUES (1) ON CONFLICT DO NOTHING;
CREATE TABLE IF NOT EXISTS dbo."V3DispatchReservations" (
 "Id" bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
 "WorkOrderId" uuid NOT NULL REFERENCES dbo."WorkOrders"("Id"),
 "UserId" uuid NOT NULL REFERENCES dbo."Users"("Id"),
 "JobId" bigint NOT NULL REFERENCES dbo."V3WorkflowJobs"("Id"),
 "ReservedAt" timestamptz NOT NULL DEFAULT now(),
 "ReleasedAt" timestamptz,
 UNIQUE ("JobId","UserId")
);
CREATE UNIQUE INDEX IF NOT EXISTS "UX_V3ActiveWorkerReservation" ON dbo."V3DispatchReservations" ("UserId") WHERE "ReleasedAt" IS NULL;
CREATE INDEX IF NOT EXISTS "IX_V3ReservationWorkOrder" ON dbo."V3DispatchReservations" ("WorkOrderId") WHERE "ReleasedAt" IS NULL;
CREATE OR REPLACE FUNCTION dbo."V3ProtectWorkerReservation"()
RETURNS trigger LANGUAGE plpgsql AS $fn$
DECLARE member_id uuid; order_id uuid;
BEGIN
 -- Serialize writes that could introduce a conflicting assignment.
 PERFORM pg_advisory_xact_lock(83731006);
 IF TG_TABLE_NAME='WorkOrders' THEN
  member_id=NEW."ResponsibleLeadUserId"; order_id=NEW."Id";
  IF NEW."Status" IN ('COMPLETED','CANCELLED') THEN RETURN NEW; END IF;
 ELSE
  member_id=NEW."UserId"; order_id=NEW."WorkOrderId";
 END IF;
 IF member_id IS NOT NULL AND EXISTS (
  SELECT 1 FROM dbo."V3DispatchReservations" r WHERE r."UserId"=member_id AND r."ReleasedAt" IS NULL AND r."WorkOrderId"<>order_id
 ) THEN RAISE EXCEPTION 'Worker reserved for another active Work Order' USING ERRCODE='23514',CONSTRAINT='CK_V3WorkerReservation'; END IF;
 RETURN NEW;
END;
$fn$;
DROP TRIGGER IF EXISTS "TR_V3ProtectLeadReservation" ON dbo."WorkOrders";
CREATE TRIGGER "TR_V3ProtectLeadReservation" BEFORE INSERT OR UPDATE OF "ResponsibleLeadUserId","Status" ON dbo."WorkOrders"
FOR EACH ROW EXECUTE FUNCTION dbo."V3ProtectWorkerReservation"();
DROP TRIGGER IF EXISTS "TR_V3ProtectCrewReservation" ON dbo."WorkOrderPeople";
CREATE TRIGGER "TR_V3ProtectCrewReservation" BEFORE INSERT OR UPDATE OF "UserId","WorkOrderId" ON dbo."WorkOrderPeople"
FOR EACH ROW EXECUTE FUNCTION dbo."V3ProtectWorkerReservation"();
CREATE OR REPLACE FUNCTION dbo."V3ReleaseWorkerReservations"()
RETURNS trigger LANGUAGE plpgsql AS $fn$
BEGIN
 IF NEW."Status" IN ('COMPLETED','CANCELLED') AND OLD."Status" IS DISTINCT FROM NEW."Status" THEN
  UPDATE dbo."V3DispatchReservations" SET "ReleasedAt"=clock_timestamp() WHERE "WorkOrderId"=NEW."Id" AND "ReleasedAt" IS NULL;
 END IF;
 RETURN NEW;
END;
$fn$;
DROP TRIGGER IF EXISTS "TR_V3ReleaseWorkerReservations" ON dbo."WorkOrders";
CREATE TRIGGER "TR_V3ReleaseWorkerReservations" AFTER UPDATE OF "Status" ON dbo."WorkOrders"
FOR EACH ROW EXECUTE FUNCTION dbo."V3ReleaseWorkerReservations"();
-- Positive availability windows represent approved shifts; leave overrides them.
CREATE TABLE IF NOT EXISTS dbo."V3WorkerLeave" (
 "Id" bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
 "UserId" uuid NOT NULL REFERENCES dbo."Users"("Id"),
 "LeaveFrom" timestamptz NOT NULL,
 "LeaveUntil" timestamptz NOT NULL,
 "EvidenceReference" text NOT NULL CHECK(length(btrim("EvidenceReference")) BETWEEN 1 AND 500),
 "RecordedBy" uuid NOT NULL REFERENCES dbo."Users"("Id"),
 "RecordedAt" timestamptz NOT NULL DEFAULT now(),
 "RevokedAt" timestamptz,
 CHECK("LeaveUntil">"LeaveFrom"),
 UNIQUE("UserId","LeaveFrom","LeaveUntil")
);
CREATE INDEX IF NOT EXISTS "IX_V3WorkerLeave_User" ON dbo."V3WorkerLeave" ("UserId","LeaveFrom","LeaveUntil") WHERE "RevokedAt" IS NULL;
ALTER TABLE dbo."V3DispatchReadiness" ADD COLUMN IF NOT EXISTS "RequiredDepartment" varchar(180);
CREATE OR REPLACE VIEW dbo."V3WorkflowCandidates" AS
WITH workforce AS (
 SELECT md5(jsonb_build_array(
   COALESCE((SELECT jsonb_agg(to_jsonb(q) ORDER BY q."UserId",q."SkillId") FROM dbo."V3WorkerQualifications" q),'[]'::jsonb),
   COALESCE((SELECT jsonb_agg(to_jsonb(a) ORDER BY a."Id") FROM dbo."V3WorkerAvailability" a),'[]'::jsonb),
   COALESCE((SELECT jsonb_agg(to_jsonb(l) ORDER BY l."Id") FROM dbo."V3WorkerLeave" l),'[]'::jsonb),
   COALESCE((SELECT jsonb_agg(jsonb_build_array(u."Id",u."Role",u."IsActive",u."DepartmentOrTrade") ORDER BY u."Id") FROM dbo."Users" u WHERE u."Role" IN ('WORKER','MAINTENANCE_STAFF','MAINTENANCE_SUPERVISOR','ADMIN')),'[]'::jsonb),
   COALESCE((SELECT jsonb_agg(jsonb_build_array(w."Id",w."Status",w."ResponsibleLeadUserId") ORDER BY w."Id") FROM dbo."WorkOrders" w WHERE w."Status" NOT IN ('COMPLETED','CANCELLED')),'[]'::jsonb),
   COALESCE((SELECT jsonb_agg(to_jsonb(p) ORDER BY p."WorkOrderId",p."UserId") FROM dbo."WorkOrderPeople" p JOIN dbo."WorkOrders" w ON w."Id"=p."WorkOrderId" WHERE w."Status" NOT IN ('COMPLETED','CANCELLED')),'[]'::jsonb)
 )::text) AS revision
), candidates AS (
 SELECT 'ROUTING'::text AS task, r."Id" AS entity, r."ReportNo"::text AS reference, COALESCE(p."LivePriorityScore"::integer,0) AS priority,
 jsonb_strip_nulls(jsonb_build_object(
 'assessmentComplete',true,'facilityIssue',r."ScopeDecision"='Facility Issue',
 'requestReady',EXISTS(SELECT 1 FROM dbo."MaintenanceRequests" m WHERE m."ReportId"=r."Id" AND m."Status"='DRAFT'),
 'safetyReviewRequired',CASE WHEN r."AiNeedsReview" OR r."AiRecommendedUrgency"='Critical' OR r."RiskImmediateDanger" OR r."RiskElectricalExposure" OR r."RiskFireOrSmokeIndicator" OR r."RiskStructuralInstabilityIndicator" OR r."RiskActiveFlooding" OR r."RiskBlockedAccessOrExit" THEN true ELSE NULL END,
 'observedCategory',r."AiCategory",'observedUrgency',r."AiRecommendedUrgency",'observedScope',r."ScopeDecision",'assessmentAttempt',r."AgentAttemptCount"
 )) AS facts
 FROM dbo."Reports" r LEFT JOIN dbo."v_ReportPriorityLive" p ON p."Id"=r."Id"
 WHERE r."Status"='PENDING_REVIEW' AND r."AgentStatus"='COMPLETED'
 UNION ALL
 SELECT 'DISPATCH',w."Id",w."WorkOrderNo"::text,COALESCE(p."LivePriorityScore"::integer,0),
 jsonb_strip_nulls(jsonb_build_object(
 'workOrderPending',true,'executionKind',CASE WHEN w."ExecutionType"='INTERNAL' THEN 'INTERNAL' WHEN w."ExecutionType" IN ('AGENCY','CONTRACTOR','INDIVIDUAL','GROUP') AND w."ProcurementOutcomeId" IS NOT NULL THEN 'EXTERNAL' ELSE NULL END,
 'observedRoute',w."RouteType",'observedExecutionType',w."ExecutionType",'hasOutcome',w."ProcurementOutcomeId" IS NOT NULL,
 'hasLead',w."ResponsibleLeadUserId" IS NOT NULL OR NULLIF(btrim(w."ResponsibleLeadName"),'') IS NOT NULL,
 'orderRevision',w."UpdatedAt",'workforceRevision',f.revision,
 'readinessRevision',(SELECT md5(to_jsonb(d)::text) FROM dbo."V3DispatchReadiness" d WHERE d."WorkOrderId"=w."Id"),
 'coordinationRevision',(SELECT md5(to_jsonb(e)::text) FROM dbo."V3ExternalCoordination" e WHERE e."WorkOrderId"=w."Id"),
 'outcomeRevision',(SELECT md5(to_jsonb(o)::text) FROM dbo."ProcurementOutcomes" o WHERE o."Id"=w."ProcurementOutcomeId"),
 'skillsRevision',(SELECT md5(COALESCE(jsonb_agg(to_jsonb(s) ORDER BY to_jsonb(s)::text),'[]'::jsonb)::text) FROM dbo."MaintenanceRequestSkills" s WHERE s."MaintenanceRequestId"=w."MaintenanceRequestId")
 ))
 FROM dbo."WorkOrders" w LEFT JOIN dbo."v_ReportPriorityLive" p ON p."Id"=w."ReportId" CROSS JOIN workforce f
 WHERE w."Status"='PENDING_ASSIGNMENT'
 UNION ALL
 SELECT 'COMPLETION',w."Id",w."WorkOrderNo"::text,COALESCE(p."LivePriorityScore"::integer,0),
 jsonb_strip_nulls(jsonb_build_object('completionSubmitted',true,'assessmentComplete',true,'observedVisualResult',w."CompletionVisualResult",'assessmentAttempt',w."CompletionAgentAttemptCount",'orderRevision',w."UpdatedAt"))
 FROM dbo."WorkOrders" w LEFT JOIN dbo."v_ReportPriorityLive" p ON p."Id"=w."ReportId"
 WHERE w."Status"='COMPLETION_SUBMITTED' AND w."CompletionAgentStatus"='COMPLETED'
)
SELECT task,entity,reference,priority,
 facts||jsonb_build_object('automationRevision',control."Revision") AS facts,
 md5((facts||jsonb_build_object('automationRevision',control."Revision"))::text) AS revision
 FROM candidates CROSS JOIN dbo."V3AutomationControl" control WHERE control."Id"=1;

COMMIT;
