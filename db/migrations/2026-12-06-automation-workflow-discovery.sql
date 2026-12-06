-- Durable orchestration discovery, dependency wake-up, and fenced shadow execution.
-- Deliberately no changes to maintenance business statuses.
BEGIN;
SET LOCAL lock_timeout='5s';
ALTER TABLE dbo."AutomationWorkflowJobs" ADD COLUMN IF NOT EXISTS "Facts" jsonb NOT NULL DEFAULT '{}'::jsonb CHECK(jsonb_typeof("Facts")='object');
-- A fact change yields a new job revision; prior waiting work is superseded.
-- Global workforce fingerprint captures qualification, availability and active assignment changes
-- without using wall-clock time as a revision key. Time-bound eligibility is checked when executing.
CREATE OR REPLACE VIEW dbo."AutomationWorkflowCandidates" AS
WITH workforce AS (
 SELECT md5(jsonb_build_array(
   COALESCE((SELECT jsonb_agg(to_jsonb(q) ORDER BY q."UserId",q."SkillId") FROM dbo."WorkerQualifications" q),'[]'::jsonb),
   COALESCE((SELECT jsonb_agg(to_jsonb(a) ORDER BY a."Id") FROM dbo."WorkerAvailability" a),'[]'::jsonb),
   COALESCE((SELECT jsonb_agg(jsonb_build_array(u."Id",u."Role",u."IsActive") ORDER BY u."Id") FROM dbo."Users" u WHERE u."Role" IN ('WORKER','MAINTENANCE_STAFF','MAINTENANCE_SUPERVISOR','ADMIN')),'[]'::jsonb),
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
 'readinessRevision',(SELECT md5(to_jsonb(d)::text) FROM dbo."DispatchReadiness" d WHERE d."WorkOrderId"=w."Id"),
 'coordinationRevision',(SELECT md5(to_jsonb(e)::text) FROM dbo."ExternalCoordination" e WHERE e."WorkOrderId"=w."Id"),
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
SELECT task,entity,reference,priority,facts,md5(facts::text) AS revision FROM candidates;
-- Serialize discovery, not the independent claim/finish operations.
CREATE OR REPLACE FUNCTION dbo."AutomationDiscoverWorkflowJobs"()
RETURNS integer LANGUAGE plpgsql AS $fn$
DECLARE n integer;
BEGIN
 IF NOT pg_try_advisory_xact_lock(83731005) THEN RETURN 0; END IF;
 WITH candidates AS MATERIALIZED (SELECT * FROM dbo."AutomationWorkflowCandidates"),
 cancelled AS (
  UPDATE dbo."AutomationWorkflowJobs" j SET "Status"='CANCELLED',"LastReason"='Source changed or no longer eligible',"UpdatedAt"=clock_timestamp()
  WHERE j."Status" IN ('PENDING','RETRY_SCHEDULED','WAITING_DEPENDENCY','HUMAN_REVIEW_REQUIRED')
   AND NOT EXISTS(SELECT 1 FROM candidates c WHERE c.task=j."TaskType" AND c.entity=j."EntityId" AND c.revision=j."RevisionKey")
  RETURNING j."Id"
 )
 INSERT INTO dbo."AutomationWorkflowJobs" ("TaskType","EntityId","RevisionKey","Priority","Facts")
 SELECT task,entity,revision,priority,facts FROM candidates c
 WHERE NOT EXISTS(SELECT 1 FROM dbo."AutomationWorkflowJobs" j WHERE j."TaskType"=c.task AND j."EntityId"=c.entity AND j."RevisionKey"=c.revision)
 ORDER BY priority DESC,entity,task LIMIT 100
 ON CONFLICT ("TaskType","EntityId","RevisionKey") DO NOTHING;
 GET DIAGNOSTICS n=ROW_COUNT;
 UPDATE dbo."AutomationWorkflowJobs" j SET "Priority"=c.priority,"UpdatedAt"=clock_timestamp()
 FROM dbo."AutomationWorkflowCandidates" c WHERE j."TaskType"=c.task AND j."EntityId"=c.entity AND j."RevisionKey"=c.revision
 AND j."Status" IN ('PENDING','RETRY_SCHEDULED') AND j."Priority"<>c.priority;
 RETURN n;
END;
$fn$;
-- Advisory processing is atomic with result recording and lease fencing.
-- Actual maintenance execution will require separately authorized API services.
CREATE OR REPLACE FUNCTION dbo."AutomationEvaluateWorkflowJob"(job_id bigint,owner_id text,fencing_attempt integer)
RETURNS text LANGUAGE plpgsql AS $fn$
DECLARE j dbo."AutomationWorkflowJobs"%ROWTYPE; c record; v dbo."MaintenancePolicyVersions"%ROWTYPE; ids jsonb; action text; actions integer; why text; outcome text;
BEGIN
 SELECT * INTO j FROM dbo."AutomationWorkflowJobs" WHERE "Id"=job_id AND "Status"='PROCESSING'
 AND "LeaseOwner"=owner_id AND "Attempts"=fencing_attempt AND "LeaseUntil">clock_timestamp() FOR UPDATE;
 IF NOT FOUND THEN RETURN 'STALE_LEASE'; END IF;
 SELECT * INTO c FROM dbo."AutomationWorkflowCandidates" WHERE task=j."TaskType" AND entity=j."EntityId" AND revision=j."RevisionKey";
 IF NOT FOUND THEN
  IF NOT dbo."AutomationFinishWorkflowJob"(job_id,owner_id,fencing_attempt,'COMPLETED','Source superseded; no business action performed.') THEN RAISE EXCEPTION 'Lease expired'; END IF;
  RETURN 'SUPERSEDED';
 END IF;
 SELECT * INTO v FROM dbo."MaintenancePolicyVersions" WHERE "Version"='uclm-maintenance-draft-1' AND "Status"='DRAFT_UNVALIDATED';
 IF NOT FOUND THEN RAISE EXCEPTION 'Draft policy unavailable'; END IF;
 SELECT COALESCE(jsonb_agg(x.rule->>'id' ORDER BY x.ordinality),'[]'::jsonb),min(x.rule->>'action'),count(DISTINCT x.rule->>'action'),
 CASE WHEN count(DISTINCT x.rule->>'action')>1 THEN 'Conflicting policy matches.' WHEN count(*)=0 THEN 'Missing or uncertain facts require review.' ELSE (array_agg(x.rule->>'reason' ORDER BY x.ordinality))[1] END
 INTO ids,action,actions,why FROM jsonb_array_elements(v."Rules") WITH ORDINALITY x(rule,ordinality)
 WHERE x.rule->>'phase'=j."TaskType" AND c.facts @> (x.rule->'when');
 IF actions<>1 THEN action='HUMAN_REVIEW'; END IF;
 INSERT INTO dbo."AutomationShadowDecisions" ("EntityId","ReferenceNo","Phase","PolicyVersion","Facts","FactHash","Action","RuleIds","Reason","Priority")
 VALUES(j."EntityId",c.reference,j."TaskType",v."Version",c.facts,c.revision,action,ids,why,c.priority)
 ON CONFLICT ("Phase","EntityId","PolicyVersion","FactHash") DO NOTHING;
 outcome=CASE WHEN action LIKE 'WAIT_%' THEN 'WAITING_DEPENDENCY' WHEN action='HUMAN_REVIEW' THEN 'HUMAN_REVIEW_REQUIRED' ELSE 'COMPLETED' END;
 IF NOT dbo."AutomationFinishWorkflowJob"(job_id,owner_id,fencing_attempt,outcome,'Shadow only: '||why) THEN RAISE EXCEPTION 'Lease expired'; END IF;
 RETURN outcome;
END;
$fn$;
COMMIT;
