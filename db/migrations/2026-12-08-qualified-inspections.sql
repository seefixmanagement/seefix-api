-- Additive inspection assignment lifecycle and proposed trade catalog.
-- Never grants a worker a qualification, site access, or repair authorization.
BEGIN;
SET LOCAL lock_timeout='5s';
CREATE TABLE IF NOT EXISTS dbo."InspectionCategorySkills" (
 "CategoryId" uuid PRIMARY KEY REFERENCES dbo."DamageCategories"("Id"),
 "SkillId" uuid NOT NULL REFERENCES dbo."Skills"("Id"),
 "MinimumProficiencyLevel" smallint NOT NULL CHECK ("MinimumProficiencyLevel" BETWEEN 1 AND 5)
);
CREATE TABLE IF NOT EXISTS dbo."InspectionAssignments" (
 "Id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 "ReportId" uuid NOT NULL REFERENCES dbo."Reports"("Id"),
 "AssignedUserId" uuid NOT NULL REFERENCES dbo."Users"("Id"),
 "SourceRevision" text NOT NULL,
 "Status" text NOT NULL DEFAULT 'ASSIGNED' CHECK ("Status" IN ('ASSIGNED','SUBMITTED','CANCELLED')),
 "RequiredSkills" jsonb NOT NULL,
 "PlannedStartAt" timestamptz NOT NULL,
 "PlannedEndAt" timestamptz NOT NULL,
 "CreatedAt" timestamptz NOT NULL DEFAULT now(),
 "AssignedBy" uuid NOT NULL REFERENCES dbo."Users"("Id"),
 "Findings" text,
 "AccessReference" text,
 "FinishedAt" timestamptz,
 "FinishedBy" uuid REFERENCES dbo."Users"("Id"),
 CHECK ("PlannedEndAt">"PlannedStartAt"),
 CHECK (("Status"='ASSIGNED' AND "FinishedAt" IS NULL) OR ("Status"<>'ASSIGNED' AND "FinishedAt" IS NOT NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS "UX_InspectionAssignments_ActiveReport" ON dbo."InspectionAssignments"("ReportId") WHERE "Status"='ASSIGNED';
CREATE UNIQUE INDEX IF NOT EXISTS "UX_InspectionAssignments_ActiveInspector" ON dbo."InspectionAssignments"("AssignedUserId") WHERE "Status"='ASSIGNED';
CREATE INDEX IF NOT EXISTS "IX_InspectionAssignments_Report" ON dbo."InspectionAssignments"("ReportId","CreatedAt" DESC);
INSERT INTO dbo."Skills" ("Code","Name","Description")
SELECT 'INSPECT_'||d."Code",'Inspection: '||d."Name",'Non-invasive condition assessment and coordination only. Qualifications must be independently verified. No repair, hazardous entry or certification authority.'
FROM dbo."DamageCategories" d WHERE d."Code" IN ('ACCESS_SAFETY','ELECTRICAL_FIRE','FIXTURES_EQUIPMENT','OTHER_UNCERTAIN','PLUMBING_WATER','ROADS_GROUNDS','SANITATION_ENVIRONMENTAL','STRUCTURAL_SURFACE')
ON CONFLICT DO NOTHING;
INSERT INTO dbo."InspectionCategorySkills" ("CategoryId","SkillId","MinimumProficiencyLevel")
SELECT d."Id",s."Id",2 FROM dbo."DamageCategories" d JOIN dbo."Skills" s ON s."Code"='INSPECT_'||d."Code" AND s."IsActive"
WHERE d."Code" IN ('ACCESS_SAFETY','ELECTRICAL_FIRE','FIXTURES_EQUIPMENT','OTHER_UNCERTAIN','PLUMBING_WATER','ROADS_GROUNDS','SANITATION_ENVIRONMENTAL','STRUCTURAL_SURFACE')
ON CONFLICT DO NOTHING;
-- Repair trade catalog is distinct from inspection. Keep existing administrator
-- mappings and all review requirements. Do not make safety/uncertain repair automatic.
INSERT INTO dbo."Skills" ("Code","Name","Description")
SELECT v.code,v.name,'Repair trade reference only; independent qualification and repair authorization required.'
FROM (VALUES ('TRADE_PLUMBING','Plumbing repair'),('TRADE_SURFACE','Building surface repair'),('TRADE_ELECTRICAL','Electrical and fire systems'),('TRADE_FIXTURES','Fixture and equipment repair'),('TRADE_GROUNDS','Grounds and walkway maintenance'),('TRADE_ACCESS','Access and hazard assessment'),('TRADE_TRIAGE','Maintenance technical triage'),('TRADE_SANITATION','Sanitation maintenance')) v(code,name)
ON CONFLICT DO NOTHING;
WITH mapping(category,skill,service,capability) AS (VALUES
 ('PLUMBING_WATER','TRADE_PLUMBING','Inspect plumbing and water-system defects','Plumbing repair'),
 ('STRUCTURAL_SURFACE','TRADE_SURFACE','Inspect damaged building surfaces and supports','Building surface repair'),
 ('ELECTRICAL_FIRE','TRADE_ELECTRICAL','Qualified electrical and fire-system inspection','Electrical and fire systems'),
 ('FIXTURES_EQUIPMENT','TRADE_FIXTURES','Inspect and repair authorized fixture defects','Fixture and equipment repair'),
 ('ROADS_GROUNDS','TRADE_GROUNDS','Inspect roads, walkways and grounds','Grounds and walkway maintenance'),
 ('ACCESS_SAFETY','TRADE_ACCESS','Qualified access and hazard assessment','Access and hazard assessment'),
 ('OTHER_UNCERTAIN','TRADE_TRIAGE','Qualified maintenance triage','Maintenance technical triage'),
 ('SANITATION_ENVIRONMENTAL','TRADE_SANITATION','Inspect sanitation and environmental conditions','Sanitation maintenance')
)
INSERT INTO dbo."CategorySkillRequirements" ("CategoryId","SkillId","MinimumProficiencyLevel","IsRequired","IsLeadSkill","Notes")
SELECT d."Id",s."Id",2,true,true,'Baseline trade reference, not a worker qualification or repair authorization.'
FROM mapping m JOIN dbo."DamageCategories" d ON d."Code"=m.category JOIN dbo."Skills" s ON s."Code"=m.skill AND s."IsActive"
WHERE NOT EXISTS (SELECT 1 FROM dbo."CategorySkillRequirements" x WHERE x."CategoryId"=d."Id" AND (x."IsRequired" OR x."IsLeadSkill"))
ON CONFLICT DO NOTHING;
UPDATE dbo."DamageCategories" d SET
 "DefaultRequiredService"=COALESCE(NULLIF(btrim(d."DefaultRequiredService"),''),v.service),
 "DefaultRequiredCapability"=COALESCE(NULLIF(btrim(d."DefaultRequiredCapability"),''),v.capability)
FROM (VALUES ('PLUMBING_WATER','Inspect plumbing and water-system defects','Plumbing repair'),('STRUCTURAL_SURFACE','Inspect damaged building surfaces and supports','Building surface repair'),('ELECTRICAL_FIRE','Qualified electrical and fire-system inspection','Electrical and fire systems'),('FIXTURES_EQUIPMENT','Inspect and repair authorized fixture defects','Fixture and equipment repair'),('ROADS_GROUNDS','Inspect roads, walkways and grounds','Grounds and walkway maintenance'),('ACCESS_SAFETY','Qualified access and hazard assessment','Access and hazard assessment'),('OTHER_UNCERTAIN','Qualified maintenance triage','Maintenance technical triage'),('SANITATION_ENVIRONMENTAL','Inspect sanitation and environmental conditions','Sanitation maintenance')) v(category,service,capability)
WHERE d."Code"=v.category AND (NULLIF(btrim(d."DefaultRequiredService"),'') IS NULL OR NULLIF(btrim(d."DefaultRequiredCapability"),'') IS NULL);
CREATE OR REPLACE VIEW dbo."AutomationWorkflowCandidates" AS
WITH workforce AS (
 SELECT md5(jsonb_build_array(
   COALESCE((SELECT jsonb_agg(to_jsonb(q) ORDER BY q."UserId",q."SkillId") FROM dbo."WorkerQualifications" q),'[]'::jsonb),
   COALESCE((SELECT jsonb_agg(to_jsonb(a) ORDER BY a."Id") FROM dbo."WorkerAvailability" a),'[]'::jsonb),
   COALESCE((SELECT jsonb_agg(to_jsonb(l) ORDER BY l."Id") FROM dbo."WorkerLeave" l),'[]'::jsonb),
   COALESCE((SELECT jsonb_agg(jsonb_build_array(u."Id",u."Role",u."IsActive",u."DepartmentOrTrade") ORDER BY u."Id") FROM dbo."Users" u WHERE u."Role" IN ('WORKER','MAINTENANCE_STAFF','MAINTENANCE_SUPERVISOR','ADMIN')),'[]'::jsonb),
   COALESCE((SELECT jsonb_agg(jsonb_build_array(w."Id",w."Status",w."ResponsibleLeadUserId") ORDER BY w."Id") FROM dbo."WorkOrders" w WHERE w."Status" NOT IN ('COMPLETED','CANCELLED')),'[]'::jsonb),
   COALESCE((SELECT jsonb_agg(to_jsonb(p) ORDER BY p."WorkOrderId",p."UserId") FROM dbo."WorkOrderPeople" p JOIN dbo."WorkOrders" w ON w."Id"=p."WorkOrderId" WHERE w."Status" NOT IN ('COMPLETED','CANCELLED')),'[]'::jsonb)
   ,COALESCE((SELECT jsonb_agg(jsonb_build_array(i."Id",i."ReportId",i."AssignedUserId") ORDER BY i."Id") FROM dbo."InspectionAssignments" i WHERE i."Status"='ASSIGNED'),'[]'::jsonb)
 )::text) AS revision
), inspection_mapping AS (
 SELECT md5(COALESCE(jsonb_agg(jsonb_build_array(i."CategoryId",i."SkillId",i."MinimumProficiencyLevel",s."IsActive",d."IsActive") ORDER BY i."CategoryId"),'[]'::jsonb)::text) AS revision
 FROM dbo."InspectionCategorySkills" i JOIN dbo."Skills" s ON s."Id"=i."SkillId" JOIN dbo."DamageCategories" d ON d."Id"=i."CategoryId"
), candidates AS (
 SELECT 'ROUTING'::text AS task, r."Id" AS entity, r."ReportNo"::text AS reference, COALESCE(p."LivePriorityScore"::integer,0) AS priority,
 jsonb_strip_nulls(jsonb_build_object(
 'assessmentComplete',true,'facilityIssue',r."ScopeDecision"='Facility Issue',
 'requestReady',EXISTS(SELECT 1 FROM dbo."MaintenanceRequests" m WHERE m."ReportId"=r."Id" AND m."Status"='DRAFT'),
 'safetyReviewRequired',CASE WHEN r."AiNeedsReview" OR r."AiRecommendedUrgency"='Critical' OR r."RiskImmediateDanger" OR r."RiskElectricalExposure" OR r."RiskFireOrSmokeIndicator" OR r."RiskStructuralInstabilityIndicator" OR r."RiskActiveFlooding" OR r."RiskBlockedAccessOrExit" THEN true ELSE NULL END,
 'observedCategory',r."AiCategory",'observedUrgency',r."AiRecommendedUrgency",'observedScope',r."ScopeDecision",'assessmentAttempt',r."AgentAttemptCount",'sourceRevision',dbo."AutomationRoutingRevision"(r."Id"),
 'inspectionWorkforceRevision',CASE WHEN r."ScopeDecision"='Facility Issue' AND (r."AiNeedsReview" IS TRUE OR r."AiAnalysisCertainty"<>'High' OR r."AiCategory" NOT IN ('Building Fixtures and Equipment','Sanitation and Environmental')) THEN f.revision||im.revision ELSE NULL END
 )) AS facts
 FROM dbo."Reports" r LEFT JOIN dbo."v_ReportPriorityLive" p ON p."Id"=r."Id" CROSS JOIN workforce f CROSS JOIN inspection_mapping im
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
