-- Retire separate inspection scheduling; retain historical assignments and qualifications.
-- Pause automatic execution during the cutover. No report status or repair authority is invented.
BEGIN;
SET LOCAL lock_timeout='5s';
SELECT pg_advisory_xact_lock(83731006);
WITH previous AS (SELECT * FROM dbo."AutomationControl" WHERE "Id"=1 FOR UPDATE), changed AS (UPDATE dbo."AutomationControl" SET "Mode"='MANUAL',"RoutingEnabled"=false,"InternalDispatchEnabled"=false,"ExternalDispatchEnabled"=false,"HybridDispatchEnabled"=false,"CompletionEnabled"=false,"ApprovalReference"=NULL,"ApprovedBy"=NULL,"ExpiresAt"=NULL,"TestExecution"=NULL,"Revision"="Revision"+1,"UpdatedAt"=now() WHERE "Id"=1 AND "Mode"<>'MANUAL' RETURNING *) INSERT INTO dbo."AuditLogs" ("ActorUserId","ActorType","Action","EntityType","OldData","NewData","Metadata") SELECT 'f3000000-0000-4000-8000-000000000001','SYSTEM','AUTOMATION_MIGRATION_PAUSE','AUTOMATION',to_jsonb(p),to_jsonb(c),jsonb_build_object('reason','Retire separate inspection workflow before deployment') FROM previous p JOIN changed c ON c."Id"=p."Id";
WITH cancelled AS (UPDATE dbo."InspectionAssignments" SET "Status"='CANCELLED',"FinishedAt"=now(),"FinishedBy"='f3000000-0000-4000-8000-000000000001',"Findings"='Separate qualified inspection workflow retired. Do not proceed with this assignment; maintenance report remains open.' WHERE "Status"='ASSIGNED' RETURNING *), logged AS (INSERT INTO dbo."AuditLogs" ("ActorUserId","ActorType","Action","EntityType","EntityId","Metadata") SELECT 'f3000000-0000-4000-8000-000000000001','SYSTEM','INSPECTION_CANCELLED','REPORT',"ReportId",jsonb_build_object('inspectionId',"Id",'reason',"Findings") FROM cancelled), notices AS (INSERT INTO dbo."Notifications" ("UserId","Type","Title","Message","EntityType","EntityId","Payload") SELECT "AssignedUserId",'INSPECTION_CANCELLED','Inspection assignment cancelled',"Findings",'REPORT',"ReportId",jsonb_build_object('deduplicationKey','inspection:'||"Id"||':cancelled') FROM cancelled RETURNING *) INSERT INTO dbo."OutboxEvents" ("AggregateType","AggregateId","Transport","RecipientUserId","EventName","Payload","DeduplicationKey") SELECT 'NOTIFICATION',"Id",'PUSHER',"UserId",'notification.created',jsonb_build_object('notificationId',"Id",'type',"Type",'entityType',"EntityType",'entityId',"EntityId"),'notification:'||"Id"||':created' FROM notices;
UPDATE dbo."Skills" s SET "IsActive"=false WHERE s."Code" IN ('INSPECT_ACCESS_SAFETY','INSPECT_ELECTRICAL_FIRE','INSPECT_FIXTURES_EQUIPMENT','INSPECT_OTHER_UNCERTAIN','INSPECT_PLUMBING_WATER','INSPECT_ROADS_GROUNDS','INSPECT_SANITATION_ENVIRONMENTAL','INSPECT_STRUCTURAL_SURFACE') AND NOT EXISTS(SELECT 1 FROM dbo."CategorySkillRequirements" c WHERE c."SkillId"=s."Id") AND NOT EXISTS(SELECT 1 FROM dbo."MaintenanceRequestSkills" m WHERE m."SkillId"=s."Id");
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
 'observedCategory',r."AiCategory",'observedUrgency',r."AiRecommendedUrgency",'observedScope',r."ScopeDecision",'assessmentAttempt',r."AgentAttemptCount",'sourceRevision',dbo."AutomationRoutingRevision"(r."Id"),
 'workforceRevision', f.revision
 )) AS facts
 FROM dbo."Reports" r LEFT JOIN dbo."v_ReportPriorityLive" p ON p."Id"=r."Id" CROSS JOIN workforce f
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
ALTER TABLE dbo."InspectionAssignments" ADD CONSTRAINT "CK_InspectionAssignments_Retired" CHECK ("Status" <> 'ASSIGNED');
ALTER TABLE dbo."MaintenanceReviews" ADD COLUMN IF NOT EXISTS "DecisionSource" varchar(30), ADD COLUMN IF NOT EXISTS "AgentRecommendationJson" jsonb, ADD COLUMN IF NOT EXISTS "SourceRevision" text, ADD COLUMN IF NOT EXISTS "AgentPromptVersion" varchar(100);
COMMIT;
