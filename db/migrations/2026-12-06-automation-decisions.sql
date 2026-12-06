-- Routing and completion policy facts. No approval or live automation seeded.
BEGIN;
SET LOCAL lock_timeout='5s';
ALTER TABLE dbo."AutomationControl" ADD COLUMN IF NOT EXISTS "RoutingEnabled" boolean NOT NULL DEFAULT false;
ALTER TABLE dbo."AutomationControl" ADD COLUMN IF NOT EXISTS "CompletionEnabled" boolean NOT NULL DEFAULT false;
ALTER TABLE dbo."CapabilityPolicies" ADD COLUMN IF NOT EXISTS "ExactScopeOfWork" text;
DO $$ BEGIN
 IF NOT EXISTS(SELECT 1 FROM pg_constraint WHERE conrelid='dbo."AutomationControl"'::regclass AND conname='CK_AutomationDecisionApproval') THEN
 ALTER TABLE dbo."AutomationControl" ADD CONSTRAINT "CK_AutomationDecisionApproval" CHECK(NOT ("RoutingEnabled" OR "CompletionEnabled") OR ("Mode"='AUTONOMOUS' AND "ApprovalReference" IS NOT NULL AND length(btrim("ApprovalReference")) BETWEEN 1 AND 500 AND "ApprovedBy" IS NOT NULL AND "ExpiresAt" IS NOT NULL));
 END IF;
END $$;
CREATE TABLE IF NOT EXISTS dbo."RoutingEvidence" (
 "ReportId" uuid PRIMARY KEY REFERENCES dbo."Reports"("Id"),
 "SourceRevision" text NOT NULL,
 "Kind" text NOT NULL CHECK("Kind" IN ('SCOPE_CONFIRMED','NO_ACTION_VERIFIED','DUPLICATE_VERIFIED')),
 "DuplicateTargetId" uuid REFERENCES dbo."Reports"("Id"),
 "EvidenceReference" text NOT NULL CHECK(length(btrim("EvidenceReference")) BETWEEN 1 AND 500),
 "VerifiedBy" uuid NOT NULL REFERENCES dbo."Users"("Id"),
 "VerifiedAt" timestamptz NOT NULL DEFAULT clock_timestamp(),
 "ExpiresAt" timestamptz NOT NULL,
 CHECK("ExpiresAt">"VerifiedAt"),
 CHECK(("Kind"='DUPLICATE_VERIFIED')=("DuplicateTargetId" IS NOT NULL)),
 CHECK("DuplicateTargetId" IS NULL OR "DuplicateTargetId"<>"ReportId")
);
CREATE TABLE IF NOT EXISTS dbo."CompletionPolicies" (
 "Id" bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
 "CapabilityPolicyId" bigint NOT NULL REFERENCES dbo."CapabilityPolicies"("Id"),
 "VerificationMode" text NOT NULL CHECK("VerificationMode" IN ('VISUAL_ROUTINE','QUALIFIED_SIGNOFF')),
 "MinimumImages" integer NOT NULL CHECK("MinimumImages" BETWEEN 1 AND 5),
 "AllowRoutineRework" boolean NOT NULL DEFAULT false,
 "EvidenceReference" text NOT NULL CHECK(length(btrim("EvidenceReference")) BETWEEN 1 AND 500),
 "ApprovedBy" uuid NOT NULL REFERENCES dbo."Users"("Id"),
 "ApprovedAt" timestamptz NOT NULL DEFAULT clock_timestamp(),
 "RevokedAt" timestamptz,
 "RevokedBy" uuid REFERENCES dbo."Users"("Id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "UX_AutomationCompletionPolicy" ON dbo."CompletionPolicies"("CapabilityPolicyId") WHERE "RevokedAt" IS NULL;
CREATE TABLE IF NOT EXISTS dbo."CompletionSignoffs" (
 "WorkOrderId" uuid PRIMARY KEY REFERENCES dbo."WorkOrders"("Id"),
 "SourceRevision" text NOT NULL,
 "PolicyId" bigint NOT NULL REFERENCES dbo."CompletionPolicies"("Id"),
 "InspectorUserId" uuid NOT NULL REFERENCES dbo."Users"("Id"),
 "Outcome" text NOT NULL CHECK("Outcome" IN ('ACCEPTABLE','DEFECT_REMAINS')),
 "EvidenceReference" text NOT NULL CHECK(length(btrim("EvidenceReference")) BETWEEN 1 AND 500),
 "VerifiedBy" uuid NOT NULL REFERENCES dbo."Users"("Id"),
 "VerifiedAt" timestamptz NOT NULL DEFAULT clock_timestamp(),
 "ExpiresAt" timestamptz NOT NULL,
 CHECK("ExpiresAt">"VerifiedAt")
);
CREATE OR REPLACE FUNCTION dbo."AutomationRoutingRevision"(report_id uuid) RETURNS text LANGUAGE sql STABLE AS $fn$
 SELECT md5(jsonb_build_array(to_jsonb(r),
  COALESCE((SELECT jsonb_agg(to_jsonb(m) ORDER BY m."Id") FROM dbo."MaintenanceRequests" m WHERE m."ReportId"=r."Id"),'[]'::jsonb),
  COALESCE((SELECT jsonb_agg(to_jsonb(i) ORDER BY i."Id") FROM dbo."ReportImages" i WHERE i."ReportId"=r."Id"),'[]'::jsonb),
  COALESCE((SELECT jsonb_agg(jsonb_build_array(to_jsonb(d),t."Status",t."UpdatedAt") ORDER BY d."Id") FROM dbo."ReportDuplicateCandidates" d JOIN dbo."Reports" t ON t."Id"=d."CandidateReportId" WHERE d."SourceReportId"=r."Id"),'[]'::jsonb)
 )::text) FROM dbo."Reports" r WHERE r."Id"=report_id;
$fn$;
CREATE OR REPLACE FUNCTION dbo."AutomationCompletionRevision"(order_id uuid) RETURNS text LANGUAGE sql STABLE AS $fn$
 SELECT md5(jsonb_build_array(to_jsonb(w),to_jsonb(r),
 COALESCE((SELECT jsonb_agg(to_jsonb(i) ORDER BY i."Id") FROM dbo."WorkOrderImages" i WHERE i."WorkOrderId"=w."Id" AND i."ImageType"='COMPLETION' AND i."CreatedAt">=w."CompletionSubmittedAt"),'[]'::jsonb),
 COALESCE((SELECT jsonb_agg(to_jsonb(i) ORDER BY i."Id") FROM dbo."ReportImages" i WHERE i."ReportId"=w."ReportId"),'[]'::jsonb),
 COALESCE((SELECT jsonb_agg(to_jsonb(m) ORDER BY m."Id") FROM dbo."MaintenanceRequests" m WHERE m."Id"=w."MaintenanceRequestId"),'[]'::jsonb)
 )::text) FROM dbo."WorkOrders" w JOIN dbo."Reports" r ON r."Id"=w."ReportId" WHERE w."Id"=order_id;
$fn$;
CREATE OR REPLACE VIEW dbo."AutomationWorkflowCandidates" AS
WITH workforce AS (
 SELECT md5(jsonb_build_array(
   COALESCE((SELECT jsonb_agg(to_jsonb(q) ORDER BY q."UserId",q."SkillId") FROM dbo."WorkerQualifications" q),'[]'::jsonb),
   COALESCE((SELECT jsonb_agg(to_jsonb(a) ORDER BY a."Id") FROM dbo."WorkerAvailability" a),'[]'::jsonb),
   COALESCE((SELECT jsonb_agg(to_jsonb(l) ORDER BY l."Id") FROM dbo."WorkerLeave" l),'[]'::jsonb),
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
 'observedCategory',r."AiCategory",'observedUrgency',r."AiRecommendedUrgency",'observedScope',r."ScopeDecision",'assessmentAttempt',r."AgentAttemptCount",'sourceRevision',dbo."AutomationRoutingRevision"(r."Id")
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
 'readinessRevision',(SELECT md5(to_jsonb(d)::text) FROM dbo."DispatchReadiness" d WHERE d."WorkOrderId"=w."Id"),
 'coordinationRevision',(SELECT md5(to_jsonb(e)::text) FROM dbo."ExternalCoordination" e WHERE e."WorkOrderId"=w."Id"),
 'outcomeRevision',(SELECT md5(to_jsonb(o)::text) FROM dbo."ProcurementOutcomes" o WHERE o."Id"=w."ProcurementOutcomeId"),
 'skillsRevision',(SELECT md5(COALESCE(jsonb_agg(to_jsonb(s) ORDER BY to_jsonb(s)::text),'[]'::jsonb)::text) FROM dbo."MaintenanceRequestSkills" s WHERE s."MaintenanceRequestId"=w."MaintenanceRequestId")
 ))
 FROM dbo."WorkOrders" w LEFT JOIN dbo."v_ReportPriorityLive" p ON p."Id"=w."ReportId" CROSS JOIN workforce f
 WHERE w."Status"='PENDING_ASSIGNMENT'
 UNION ALL
 SELECT 'COMPLETION',w."Id",w."WorkOrderNo"::text,COALESCE(p."LivePriorityScore"::integer,0),
 jsonb_strip_nulls(jsonb_build_object('completionSubmitted',true,'assessmentComplete',true,'observedVisualResult',w."CompletionVisualResult",'assessmentAttempt',w."CompletionAgentAttemptCount",'orderRevision',w."UpdatedAt",'sourceRevision',dbo."AutomationCompletionRevision"(w."Id")))
 FROM dbo."WorkOrders" w LEFT JOIN dbo."v_ReportPriorityLive" p ON p."Id"=w."ReportId"
 WHERE w."Status"='COMPLETION_SUBMITTED' AND w."CompletionAgentStatus"='COMPLETED'
)
SELECT task,entity,reference,priority,
 facts||jsonb_build_object('automationRevision',control."Revision") AS facts,
 md5((facts||jsonb_build_object('automationRevision',control."Revision"))::text) AS revision
 FROM candidates CROSS JOIN dbo."AutomationControl" control WHERE control."Id"=1;
COMMIT;
