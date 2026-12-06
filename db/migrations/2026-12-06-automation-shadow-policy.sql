-- Automation shadow-only foundation. Apply to an isolated database first.
-- Generated seed from src/services/automation-policy.js; draft rules are NOT UCLM-approved.
-- No changes to existing business tables, workflow statuses, notifications or accounts.
BEGIN;
SET LOCAL lock_timeout = '5s';
CREATE TABLE IF NOT EXISTS "dbo"."MaintenancePolicyVersions" (
  "Version" text PRIMARY KEY,
  "Status" text NOT NULL CHECK ("Status" = 'DRAFT_UNVALIDATED'),
  "Rules" jsonb NOT NULL CHECK (jsonb_typeof("Rules") = 'array'),
  "CreatedAt" timestamptz NOT NULL DEFAULT now()
);
INSERT INTO "dbo"."MaintenancePolicyVersions" ("Version","Status","Rules")
VALUES ('uclm-maintenance-draft-1','DRAFT_UNVALIDATED',$rules$[
  {
    "id": "RT-000",
    "phase": "ROUTING",
    "when": {
      "assessmentComplete": false
    },
    "action": "WAIT_ASSESSMENT",
    "reason": "Assessment is incomplete."
  },
  {
    "id": "RT-001",
    "phase": "ROUTING",
    "when": {
      "assessmentComplete": true,
      "safetyReviewRequired": false,
      "authenticityPassed": true,
      "duplicateConfirmed": true,
      "duplicateTargetActive": true,
      "duplicateSameIncident": true
    },
    "action": "DUPLICATE",
    "reason": "Independently confirmed active incident; do not discard new risk evidence."
  },
  {
    "id": "RT-002",
    "phase": "ROUTING",
    "when": {
      "assessmentComplete": true,
      "safetyReviewRequired": false,
      "authenticityPassed": true,
      "duplicateConfirmed": false,
      "noActionVerified": true,
      "hiddenHazardExcluded": true
    },
    "action": "NO_ACTION",
    "reason": "Independent evidence supports no intervention."
  },
  {
    "id": "RT-003",
    "phase": "ROUTING",
    "when": {
      "assessmentComplete": true,
      "safetyReviewRequired": false,
      "authenticityPassed": true,
      "duplicateConfirmed": false,
      "facilityIssue": true,
      "requestReady": true,
      "procurementRequired": true
    },
    "action": "PROCUREMENT",
    "reason": "Approved policy requires procurement of materials or services."
  },
  {
    "id": "RT-004",
    "phase": "ROUTING",
    "when": {
      "assessmentComplete": true,
      "safetyReviewRequired": false,
      "authenticityPassed": true,
      "duplicateConfirmed": false,
      "facilityIssue": true,
      "requestReady": true,
      "procurementRequired": false,
      "internalCapabilityVerified": true
    },
    "action": "INTERNAL",
    "reason": "Approved internal scope and capability; worker availability is a separate dispatch gate."
  },
  {
    "id": "DP-001",
    "phase": "DISPATCH",
    "when": {
      "workOrderPending": true,
      "executionKind": "INTERNAL",
      "routeAuthorized": true,
      "workReady": true,
      "qualificationVerified": true,
      "availabilityVerified": true,
      "capacityReserved": true,
      "leadVerified": true
    },
    "action": "DISPATCH_INTERNAL",
    "reason": "Internal individual or crew has verified readiness and reserved capacity."
  },
  {
    "id": "DP-002",
    "phase": "DISPATCH",
    "when": {
      "workOrderPending": true,
      "executionKind": "INTERNAL",
      "routeAuthorized": true,
      "availabilityVerified": false
    },
    "action": "WAIT_WORKER",
    "reason": "No eligible available worker; remain queued."
  },
  {
    "id": "DP-003",
    "phase": "DISPATCH",
    "when": {
      "workOrderPending": true,
      "executionKind": "EXTERNAL",
      "routeAuthorized": true,
      "outcomeApproved": true,
      "workReady": true,
      "externalPartyVerified": true,
      "leadVerified": true,
      "systemOperatorVerified": true,
      "deliveryChannelVerified": true
    },
    "action": "DISPATCH_EXTERNAL",
    "reason": "Use the approved Procurement outcome, not an AI-selected provider."
  },
  {
    "id": "DP-004",
    "phase": "DISPATCH",
    "when": {
      "workOrderPending": true,
      "executionKind": "HYBRID",
      "routeAuthorized": true,
      "outcomeApproved": true,
      "workReady": true,
      "externalPartyVerified": true,
      "qualificationVerified": true,
      "availabilityVerified": true,
      "capacityReserved": true,
      "leadVerified": true,
      "systemOperatorVerified": true,
      "deliveryChannelVerified": true
    },
    "action": "DISPATCH_HYBRID",
    "reason": "Approved external party and reserved qualified internal crew."
  },
  {
    "id": "DP-005",
    "phase": "DISPATCH",
    "when": {
      "workOrderPending": true,
      "routeAuthorized": true,
      "workReady": false
    },
    "action": "WAIT_READINESS",
    "reason": "Material, access or authorization dependency remains."
  },
  {
    "id": "CP-001",
    "phase": "COMPLETION",
    "when": {
      "completionSubmitted": true,
      "assessmentComplete": true,
      "authenticityPassed": true,
      "evidenceComplete": true,
      "policyEligible": true,
      "technicalSignoffSatisfied": true,
      "visualResult": "RESOLVED",
      "contradictions": false
    },
    "action": "COMPLETE",
    "reason": "All completion policy gates and required verification are satisfied."
  },
  {
    "id": "CP-002",
    "phase": "COMPLETION",
    "when": {
      "completionSubmitted": true,
      "assessmentComplete": true,
      "authenticityPassed": true,
      "evidenceComplete": true,
      "policyEligible": true,
      "technicalSignoffSatisfied": true,
      "visualResult": "DEFECT_REMAINS",
      "contradictions": false
    },
    "action": "REWORK",
    "reason": "Verified routine evidence supports rework."
  },
  {
    "id": "CP-003",
    "phase": "COMPLETION",
    "when": {
      "completionSubmitted": true,
      "authenticityPassed": false
    },
    "action": "REVIEW_EVIDENCE",
    "reason": "Evidence screening has not passed."
  },
  {
    "id": "WF-001",
    "phase": "WORKFLOW",
    "when": {
      "dependencyPending": true
    },
    "action": "WAIT_DEPENDENCY",
    "reason": "Do not block or repeatedly claim this item."
  },
  {
    "id": "WF-002",
    "phase": "WORKFLOW",
    "when": {
      "dependencyPending": false,
      "transientFailure": true,
      "retryBudgetAvailable": true
    },
    "action": "RETRY_BACKOFF",
    "reason": "Retry a transient failure after bounded backoff."
  },
  {
    "id": "WF-003",
    "phase": "WORKFLOW",
    "when": {
      "dependencyPending": false,
      "transientFailure": false,
      "jobReady": true
    },
    "action": "CLAIM_ELIGIBLE",
    "reason": "Claim the highest priority eligible task; execute with a fenced transaction."
  }
]$rules$::jsonb)
ON CONFLICT ("Version") DO NOTHING;
CREATE TABLE IF NOT EXISTS "dbo"."AutomationShadowDecisions" (
  "Id" bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  "EntityId" uuid NOT NULL,
  "ReferenceNo" text NOT NULL,
  "Phase" text NOT NULL CHECK ("Phase" IN ('ROUTING','DISPATCH','COMPLETION','WORKFLOW')),
  "PolicyVersion" text NOT NULL REFERENCES "dbo"."MaintenancePolicyVersions"("Version"),
  "Facts" jsonb NOT NULL CHECK (jsonb_typeof("Facts") = 'object'),
  "FactHash" text NOT NULL,
  "Action" text NOT NULL,
  "RuleIds" jsonb NOT NULL CHECK (jsonb_typeof("RuleIds") = 'array'),
  "Reason" text NOT NULL,
  "Priority" integer,
  "CreatedAt" timestamptz NOT NULL DEFAULT now(),
  UNIQUE ("Phase","EntityId","PolicyVersion","FactHash")
);
CREATE INDEX IF NOT EXISTS "IX_AutomationShadowDecisions_Recent"
  ON "dbo"."AutomationShadowDecisions" ("CreatedAt" DESC,"Id" DESC);

-- Evaluate one highest-priority eligible snapshot at a time. A lock and unique
-- key ensure that overlapping workers cannot create duplicate decisions.
-- Unknown facts are omitted. No detector or worker capability is inferred from AI text.
CREATE OR REPLACE FUNCTION "dbo"."AutomationRunShadowOnce"()
RETURNS integer LANGUAGE plpgsql AS $fn$
DECLARE n integer;
BEGIN
  IF NOT pg_try_advisory_xact_lock(83731003) THEN RETURN 0; END IF;
  WITH candidates AS (
    SELECT r."Id" AS id, r."ReportNo"::text AS ref, 'ROUTING'::text AS phase,
      p."LivePriorityScore"::integer AS priority, r."CreatedAt" AS created,
      jsonb_strip_nulls(jsonb_build_object(
        'assessmentComplete',true,
        'facilityIssue',r."ScopeDecision"='Facility Issue',
        'requestReady',EXISTS (SELECT 1 FROM "dbo"."MaintenanceRequests" m WHERE m."ReportId"=r."Id" AND m."Status"='DRAFT'),
        'safetyReviewRequired',CASE WHEN r."AiNeedsReview" OR r."AiRecommendedUrgency"='Critical'
          OR r."RiskImmediateDanger" OR r."RiskElectricalExposure" OR r."RiskFireOrSmokeIndicator"
          OR r."RiskStructuralInstabilityIndicator" OR r."RiskActiveFlooding" OR r."RiskBlockedAccessOrExit" THEN true ELSE NULL END,
        'observedCategory',r."AiCategory", 'observedUrgency',r."AiRecommendedUrgency",
        'observedScope',r."ScopeDecision", 'assessmentAttempt',r."AgentAttemptCount"
      )) AS facts
    FROM "dbo"."Reports" r LEFT JOIN "dbo"."v_ReportPriorityLive" p ON p."Id"=r."Id"
    WHERE r."Status"='PENDING_REVIEW' AND r."AgentStatus"='COMPLETED'
    UNION ALL
    SELECT w."Id",w."WorkOrderNo"::text,'DISPATCH',p."LivePriorityScore"::integer,w."CreatedAt",
      jsonb_strip_nulls(jsonb_build_object(
        'workOrderPending',true,
        'executionKind',CASE WHEN w."ExecutionType"='INTERNAL' THEN 'INTERNAL'
          WHEN w."ExecutionType" IN ('AGENCY','CONTRACTOR','INDIVIDUAL','GROUP') AND w."ProcurementOutcomeId" IS NOT NULL THEN 'EXTERNAL' ELSE NULL END,
        'observedRoute',w."RouteType",'observedExecutionType',w."ExecutionType",
        'hasOutcome',w."ProcurementOutcomeId" IS NOT NULL,'hasLead',w."ResponsibleLeadUserId" IS NOT NULL OR NULLIF(btrim(w."ResponsibleLeadName"),'') IS NOT NULL
      ))
    FROM "dbo"."WorkOrders" w LEFT JOIN "dbo"."v_ReportPriorityLive" p ON p."Id"=w."ReportId"
    WHERE w."Status"='PENDING_ASSIGNMENT'
    UNION ALL
    SELECT w."Id",w."WorkOrderNo"::text,'COMPLETION',p."LivePriorityScore"::integer,w."CreatedAt",
      jsonb_strip_nulls(jsonb_build_object('completionSubmitted',true,'assessmentComplete',true,
        'observedVisualResult',w."CompletionVisualResult",'assessmentAttempt',w."CompletionAgentAttemptCount"))
    FROM "dbo"."WorkOrders" w LEFT JOIN "dbo"."v_ReportPriorityLive" p ON p."Id"=w."ReportId"
    WHERE w."Status"='COMPLETION_SUBMITTED' AND w."CompletionAgentStatus"='COMPLETED'
  ), next_item AS (
    SELECT c.*,v."Version" AS version,v."Rules" AS rules,md5(c.facts::text) AS fingerprint
    FROM candidates c CROSS JOIN "dbo"."MaintenancePolicyVersions" v
    WHERE v."Version"='uclm-maintenance-draft-1'
      AND NOT EXISTS (SELECT 1 FROM "dbo"."AutomationShadowDecisions" d
        WHERE d."EntityId"=c.id AND d."Phase"=c.phase AND d."PolicyVersion"=v."Version" AND d."FactHash"=md5(c.facts::text))
    ORDER BY c.priority DESC NULLS LAST,c.created,c.id,c.phase
    LIMIT 1
  ), evaluated AS (
    SELECT i.*,m.actions,m.ids,m.reason,m.action_count
    FROM next_item i CROSS JOIN LATERAL (
      SELECT count(DISTINCT x.rule->>'action') AS action_count,
        min(x.rule->>'action') AS actions,
        COALESCE(jsonb_agg(x.rule->>'id' ORDER BY x.ordinality),'[]'::jsonb) AS ids,
        CASE WHEN count(DISTINCT x.rule->>'action')>1 THEN 'Conflicting policy matches.'
          WHEN count(*)=0 THEN 'No complete policy match; missing or uncertain facts require review.'
          ELSE (array_agg(x.rule->>'reason' ORDER BY x.ordinality))[1] END AS reason
      FROM jsonb_array_elements(i.rules) WITH ORDINALITY x(rule,ordinality)
      WHERE x.rule->>'phase'=i.phase AND i.facts @> (x.rule->'when')
    ) m
  )
  INSERT INTO "dbo"."AutomationShadowDecisions" ("EntityId","ReferenceNo","Phase","PolicyVersion","Facts","FactHash","Action","RuleIds","Reason","Priority")
    SELECT id,ref,phase,version,facts,fingerprint,
      CASE WHEN action_count=1 THEN actions ELSE 'HUMAN_REVIEW' END,ids,reason,priority
    FROM evaluated
  ON CONFLICT ("Phase","EntityId","PolicyVersion","FactHash") DO NOTHING;
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END;
$fn$;
COMMIT;
