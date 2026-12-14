-- Coordinator skill catalog and shift-aware external dispatch discovery.
-- No user qualification or existing assignment is modified.
BEGIN;
INSERT INTO dbo."Skills" ("Code","Name","Description","IsActive") VALUES
('COORD_EXTERNAL_MAINTENANCE','External Maintenance Coordination','Coordinate outsourced maintenance activities.',true),
('COORD_CONTRACTOR_MANAGEMENT','Contractor Management','Monitor contractors and their work progress.',true),
('COORD_WORK_ORDER_MANAGEMENT','Maintenance Work Order Management','Manage work orders, updates and documentation.',true),
('COORD_COMPLETION_DOCUMENTATION','Maintenance Completion Documentation','Prepare and submit completion evidence.',true),
('COORD_MAINTENANCE_SAFETY','Maintenance Safety Coordination','Coordinate applicable safe-work requirements.',true)
ON CONFLICT DO NOTHING;
CREATE OR REPLACE VIEW dbo."AutomationWorkflowCandidates" AS  WITH workforce AS (
         SELECT md5(jsonb_build_array(COALESCE(( SELECT jsonb_agg(to_jsonb(q.*) ORDER BY q."UserId", q."SkillId") AS jsonb_agg
                   FROM dbo."WorkerQualifications" q), '[]'::jsonb), COALESCE(( SELECT jsonb_agg(to_jsonb(a.*) ORDER BY a."Id") AS jsonb_agg
                   FROM dbo."WorkerAvailability" a), '[]'::jsonb), COALESCE(( SELECT jsonb_agg(to_jsonb(l.*) ORDER BY l."Id") AS jsonb_agg
                   FROM dbo."WorkerLeave" l), '[]'::jsonb), COALESCE(( SELECT jsonb_agg(jsonb_build_array(u."Id", u."Role", u."IsActive", u."DepartmentOrTrade") ORDER BY u."Id") AS jsonb_agg
                   FROM dbo."Users" u
                  WHERE u."Role"::text = ANY (ARRAY['WORKER'::character varying, 'MAINTENANCE_STAFF'::character varying, 'MAINTENANCE_SUPERVISOR'::character varying, 'ADMIN'::character varying]::text[])), '[]'::jsonb), COALESCE(( SELECT jsonb_agg(jsonb_build_array(w."Id", w."Status", w."ResponsibleLeadUserId") ORDER BY w."Id") AS jsonb_agg
                   FROM dbo."WorkOrders" w
                  WHERE w."Status"::text <> ALL (ARRAY['COMPLETED'::character varying, 'CANCELLED'::character varying]::text[])), '[]'::jsonb), COALESCE(( SELECT jsonb_agg(to_jsonb(p.*) ORDER BY p."WorkOrderId", p."UserId") AS jsonb_agg
                   FROM dbo."WorkOrderPeople" p
                     JOIN dbo."WorkOrders" w ON w."Id" = p."WorkOrderId"
                  WHERE w."Status"::text <> ALL (ARRAY['COMPLETED'::character varying, 'CANCELLED'::character varying]::text[])), '[]'::jsonb))::text) AS revision
        ), coordinator_state AS (
 SELECT md5(jsonb_build_array(
 COALESCE((SELECT jsonb_agg(jsonb_build_array(s."Id",s."Code",s."IsActive") ORDER BY s."Id") FROM dbo."Skills" s WHERE s."Code" IN ('COORD_EXTERNAL_MAINTENANCE','COORD_WORK_ORDER_MANAGEMENT','COORD_CONTRACTOR_MANAGEMENT','COORD_COMPLETION_DOCUMENTATION','COORD_MAINTENANCE_SAFETY')),'[]'::jsonb),
 COALESCE((SELECT jsonb_agg(jsonb_build_array(q."UserId",q."SkillId",q."RevokedAt" IS NULL AND q."ExpiresAt">now()) ORDER BY q."UserId",q."SkillId") FROM dbo."WorkerQualifications" q JOIN dbo."Skills" s ON s."Id"=q."SkillId" WHERE s."Code" LIKE 'COORD_%'),'[]'::jsonb),
 COALESCE((SELECT jsonb_agg(jsonb_build_array(a."Id",a."RevokedAt" IS NULL AND a."AvailableFrom"<=now() AND a."AvailableUntil">now()) ORDER BY a."Id") FROM dbo."WorkerAvailability" a WHERE EXISTS(SELECT 1 FROM dbo."WorkerQualifications" q JOIN dbo."Skills" s ON s."Id"=q."SkillId" WHERE q."UserId"=a."UserId" AND s."Code" LIKE 'COORD_%')),'[]'::jsonb),
 COALESCE((SELECT jsonb_agg(jsonb_build_array(l."Id",l."RevokedAt" IS NULL AND l."LeaveFrom"<=now() AND l."LeaveUntil">now()) ORDER BY l."Id") FROM dbo."WorkerLeave" l WHERE EXISTS(SELECT 1 FROM dbo."WorkerQualifications" q JOIN dbo."Skills" s ON s."Id"=q."SkillId" WHERE q."UserId"=l."UserId" AND s."Code" LIKE 'COORD_%')),'[]'::jsonb),
 COALESCE((SELECT jsonb_agg(jsonb_build_array(d."Id",d."CoordinatorUserId",w."Status") ORDER BY d."Id") FROM dbo."ExternalDispatches" d JOIN dbo."WorkOrders" w ON w."Id"=d."WorkOrderId" AND w."AssignedAt"=d."AssignedAt" AND w."ProcurementOutcomeId"=d."ProcurementOutcomeId" WHERE w."Status" NOT IN ('COMPLETED','CANCELLED')),'[]'::jsonb)
 )::text) AS revision
 ), candidates AS (
         SELECT 'ROUTING'::text AS task,
            r."Id" AS entity,
            r."ReportNo"::text AS reference,
            COALESCE(p."LivePriorityScore", 0) AS priority,
            jsonb_strip_nulls(jsonb_build_object('assessmentComplete', true, 'facilityIssue', r."ScopeDecision"::text = 'Facility Issue'::text, 'requestReady', (EXISTS ( SELECT 1
                   FROM dbo."MaintenanceRequests" m
                  WHERE m."ReportId" = r."Id" AND m."Status"::text = 'DRAFT'::text)), 'safetyReviewRequired',
                CASE
                    WHEN r."AiNeedsReview" OR r."AiRecommendedUrgency"::text = 'Critical'::text OR r."RiskImmediateDanger" OR r."RiskElectricalExposure" OR r."RiskFireOrSmokeIndicator" OR r."RiskStructuralInstabilityIndicator" OR r."RiskActiveFlooding" OR r."RiskBlockedAccessOrExit" THEN true
                    ELSE NULL::boolean
                END, 'observedCategory', r."AiCategory", 'observedUrgency', r."AiRecommendedUrgency", 'observedScope', r."ScopeDecision", 'assessmentAttempt', r."AgentAttemptCount", 'sourceRevision', dbo."AutomationRoutingRevision"(r."Id"), 'workforceRevision', f.revision)) AS facts
           FROM dbo."Reports" r
             LEFT JOIN dbo."v_ReportPriorityLive" p ON p."Id" = r."Id"
             CROSS JOIN workforce f
          WHERE r."Status"::text = 'PENDING_REVIEW'::text AND r."AgentStatus"::text = 'COMPLETED'::text
        UNION ALL
         SELECT 'DISPATCH'::text,
            w."Id",
            w."WorkOrderNo"::text AS "WorkOrderNo",
            COALESCE(p."LivePriorityScore", 0) AS "coalesce",
            jsonb_strip_nulls(jsonb_build_object('workOrderPending', true, 'executionKind',
                CASE
                    WHEN w."ExecutionType"::text = 'INTERNAL'::text THEN 'INTERNAL'::text
                    WHEN (w."ExecutionType"::text = ANY (ARRAY['AGENCY'::character varying, 'CONTRACTOR'::character varying, 'INDIVIDUAL'::character varying, 'GROUP'::character varying]::text[])) AND w."ProcurementOutcomeId" IS NOT NULL THEN 'EXTERNAL'::text
                    ELSE NULL::text
                END, 'observedRoute', w."RouteType", 'observedExecutionType', w."ExecutionType", 'hasOutcome', w."ProcurementOutcomeId" IS NOT NULL, 'hasLead', w."ResponsibleLeadUserId" IS NOT NULL OR NULLIF(btrim(w."ResponsibleLeadName"::text), ''::text) IS NOT NULL, 'orderRevision', w."UpdatedAt", 'workforceRevision', f.revision, 'coordinatorRevision', CASE WHEN w."RouteType"='PROCUREMENT' AND w."ExecutionType" IN ('AGENCY','CONTRACTOR','INDIVIDUAL','GROUP') THEN (SELECT revision FROM coordinator_state) ELSE NULL END, 'readinessRevision', ( SELECT md5(to_jsonb(d.*)::text) AS md5
                   FROM dbo."DispatchReadiness" d
                  WHERE d."WorkOrderId" = w."Id"), 'coordinationRevision', ( SELECT md5(to_jsonb(e.*)::text) AS md5
                   FROM dbo."ExternalCoordination" e
                  WHERE e."WorkOrderId" = w."Id"), 'outcomeRevision', ( SELECT md5(to_jsonb(o.*)::text) AS md5
                   FROM dbo."ProcurementOutcomes" o
                  WHERE o."Id" = w."ProcurementOutcomeId"), 'skillsRevision', ( SELECT md5(COALESCE(jsonb_agg(to_jsonb(s.*) ORDER BY (to_jsonb(s.*)::text)), '[]'::jsonb)::text) AS md5
                   FROM dbo."MaintenanceRequestSkills" s
                  WHERE s."MaintenanceRequestId" = w."MaintenanceRequestId"))) AS jsonb_strip_nulls
           FROM dbo."WorkOrders" w
             LEFT JOIN dbo."v_ReportPriorityLive" p ON p."Id" = w."ReportId"
             CROSS JOIN workforce f
          WHERE w."Status"::text = 'PENDING_ASSIGNMENT'::text
        UNION ALL
         SELECT 'COMPLETION'::text,
            w."Id",
            w."WorkOrderNo"::text AS "WorkOrderNo",
            COALESCE(p."LivePriorityScore", 0) AS "coalesce",
            jsonb_strip_nulls(jsonb_build_object('completionSubmitted', true, 'assessmentComplete', true, 'observedVisualResult', w."CompletionVisualResult", 'assessmentAttempt', w."CompletionAgentAttemptCount", 'orderRevision', w."UpdatedAt", 'sourceRevision', dbo."AutomationCompletionRevision"(w."Id"))) AS jsonb_strip_nulls
           FROM dbo."WorkOrders" w
             LEFT JOIN dbo."v_ReportPriorityLive" p ON p."Id" = w."ReportId"
          WHERE w."Status"::text = 'COMPLETION_SUBMITTED'::text AND w."CompletionAgentStatus"::text = 'COMPLETED'::text
        )
 SELECT candidates.task,
    candidates.entity,
    candidates.reference,
    candidates.priority,
    candidates.facts || jsonb_build_object('automationRevision', control."Revision") AS facts,
    md5((candidates.facts || jsonb_build_object('automationRevision', control."Revision"))::text) AS revision
   FROM candidates
     CROSS JOIN dbo."AutomationControl" control
  WHERE control."Id" = 1;
COMMIT;
