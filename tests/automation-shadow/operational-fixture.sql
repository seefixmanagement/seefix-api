-- Extends the disposable shadow fixture only. Never apply to an operational DB.
ALTER TABLE dbo."MaintenanceRequests" ADD COLUMN "Id" uuid;
CREATE TABLE dbo."Users" ("Id" uuid PRIMARY KEY,"Role" text,"IsActive" boolean,"PasswordHash" text);
CREATE TABLE dbo."Skills" ("Id" uuid PRIMARY KEY,"IsActive" boolean);
CREATE TABLE dbo."DamageCategories" ("Id" uuid PRIMARY KEY,"Name" text,"IsActive" boolean,"DefaultRequiredService" text,"DefaultRequiredCapability" text);
CREATE TABLE dbo."CategorySkillRequirements" ("CategoryId" uuid,"SkillId" uuid,"MinimumProficiencyLevel" smallint,"IsRequired" boolean,"IsLeadSkill" boolean);
CREATE TABLE dbo."MaintenanceReviews" ("Id" uuid PRIMARY KEY,"Status" text,"Decision" text,"FinalUrgency" text);
CREATE TABLE dbo."MaintenanceRequestSkills" ("MaintenanceRequestId" uuid,"SkillId" uuid,"MinimumProficiencyLevel" smallint,"IsRequired" boolean,"IsLeadSkill" boolean);
CREATE TABLE dbo."ProcurementHandoffs" ("Id" uuid PRIMARY KEY,"MaintenanceReviewId" uuid,"Status" text);
CREATE TABLE dbo."ProcurementOutcomes" ("Id" uuid PRIMARY KEY,"MaintenanceRequestId" uuid,"ProcurementHandoffId" uuid,"ExecutionType" text,"AssignedPartyName" text,"ResponsibleLeadUserId" uuid,"ResponsibleLeadName" text,"ResponsibleLeadEmail" text);
CREATE TABLE dbo."WorkOrderPeople" ("WorkOrderId" uuid,"UserId" uuid);
ALTER TABLE dbo."WorkOrders" ADD COLUMN "AssignedAt" timestamptz,ADD COLUMN "MaintenanceReviewId" uuid,ADD COLUMN "MaintenanceRequestId" uuid,ADD COLUMN "UpdatedAt" timestamptz DEFAULT now(),ADD COLUMN "PlannedStartAt" timestamptz,ADD COLUMN "PlannedLaborHours" numeric,ADD COLUMN "PlannedCrewSize" integer;
INSERT INTO dbo."Users" ("Id","Role","IsActive") VALUES ('10000000-0000-0000-0000-000000000001','WORKER',true),('10000000-0000-0000-0000-000000000002','MAINTENANCE_SUPERVISOR',true),('10000000-0000-0000-0000-000000000003','WORKER',true);
INSERT INTO dbo."Skills" VALUES ('20000000-0000-0000-0000-000000000001',true);
INSERT INTO dbo."MaintenanceReviews" VALUES ('30000000-0000-0000-0000-000000000001','COMPLETED','INTERNAL','Low'),('30000000-0000-0000-0000-000000000002','COMPLETED','PROCUREMENT','Low');
INSERT INTO dbo."MaintenanceRequestSkills" VALUES ('40000000-0000-0000-0000-000000000001','20000000-0000-0000-0000-000000000001',3,true,true);
ALTER TABLE dbo."Reports" ADD COLUMN "RiskPublicAccessExposure" boolean;
UPDATE dbo."Reports" SET "RiskPublicAccessExposure"=false,"AiNeedsReview"=false,"RiskImmediateDanger"=false,"RiskElectricalExposure"=false,"RiskFireOrSmokeIndicator"=false,"RiskStructuralInstabilityIndicator"=false,"RiskActiveFlooding"=false,"RiskBlockedAccessOrExit"=false WHERE "ReportNo"='RPT-LOW';
INSERT INTO dbo."WorkOrders" ("Id","WorkOrderNo","ReportId","Status","ExecutionType","RouteType","MaintenanceReviewId","MaintenanceRequestId","PlannedStartAt","PlannedLaborHours","PlannedCrewSize")
VALUES ('50000000-0000-0000-0000-000000000001','WO-FIXTURE-INTERNAL','00000000-0000-0000-0000-000000000001','PENDING_ASSIGNMENT','INTERNAL','INTERNAL','30000000-0000-0000-0000-000000000001','40000000-0000-0000-0000-000000000001',now()+interval '1 hour',2,1);
INSERT INTO dbo."ProcurementHandoffs" VALUES ('60000000-0000-0000-0000-000000000001','30000000-0000-0000-0000-000000000002','COMPLETED');
INSERT INTO dbo."ProcurementOutcomes" VALUES ('70000000-0000-0000-0000-000000000001','40000000-0000-0000-0000-000000000002','60000000-0000-0000-0000-000000000001','CONTRACTOR','Fixture Contractor',NULL,'Fixture External Lead','external@example.invalid');
INSERT INTO dbo."WorkOrders" ("Id","WorkOrderNo","ReportId","Status","ExecutionType","RouteType","MaintenanceReviewId","MaintenanceRequestId","ProcurementOutcomeId","PlannedStartAt","PlannedLaborHours","PlannedCrewSize")
VALUES ('50000000-0000-0000-0000-000000000002','WO-FIXTURE-EXTERNAL','00000000-0000-0000-0000-000000000001','PENDING_ASSIGNMENT','CONTRACTOR','PROCUREMENT','30000000-0000-0000-0000-000000000002','40000000-0000-0000-0000-000000000002','70000000-0000-0000-0000-000000000001',now()+interval '1 hour',2,1);

-- Current-schema decision columns used by the Automation decision revision functions.
ALTER TABLE dbo."Reports" ADD COLUMN "Description" text,ADD COLUMN "UpdatedAt" timestamptz DEFAULT now(),ADD COLUMN "AssessmentJson" jsonb,ADD COLUMN "LocationId" uuid,ADD COLUMN "AiAnalysisCertainty" text;
ALTER TABLE dbo."MaintenanceRequests" ADD COLUMN "EffectiveCategory" text,ADD COLUMN "RequiredService" text,ADD COLUMN "RequiredCapability" text,ADD COLUMN "ScopeOfWork" text;
ALTER TABLE dbo."WorkOrders" ADD COLUMN "CompletionSubmittedAt" timestamptz,ADD COLUMN "CompletionSubmittedBy" uuid,ADD COLUMN "CompletionAgentCompletedAt" timestamptz,ADD COLUMN "CompletionAssessmentJson" jsonb;
CREATE TABLE dbo."ReportImages" ("Id" uuid DEFAULT gen_random_uuid() PRIMARY KEY,"ReportId" uuid,"CloudinaryAssetId" text,"PublicId" text,"Version" bigint,"CreatedAt" timestamptz DEFAULT now());
CREATE TABLE dbo."WorkOrderImages" ("Id" uuid DEFAULT gen_random_uuid() PRIMARY KEY,"WorkOrderId" uuid,"ImageType" text,"CloudinaryAssetId" text,"PublicId" text,"Version" bigint,"CreatedAt" timestamptz DEFAULT now());
CREATE TABLE dbo."ReportDuplicateCandidates" ("Id" uuid DEFAULT gen_random_uuid() PRIMARY KEY,"SourceReportId" uuid,"CandidateReportId" uuid,"Status" text);

-- Historical evidence inventory uses these existing live-schema fields.
-- They are fixture-only; no operational database migration is required.
CREATE TABLE dbo."Buildings" ("Id" uuid PRIMARY KEY,"IsActive" boolean);
CREATE TABLE dbo."FacilityLocations" ("Id" uuid PRIMARY KEY,"IsActive" boolean);
ALTER TABLE dbo."Reports" ADD COLUMN "AiProcessingTimeMs" integer, ADD COLUMN "AiPromptVersion" text, ADD COLUMN "FinalCategory" text, ADD COLUMN "FinalUrgency" text, ADD COLUMN "ReviewedAt" timestamptz, ADD COLUMN "ReviewedBy" uuid;
ALTER TABLE dbo."WorkOrders" ADD COLUMN "CompletionAiProcessingTimeMs" integer;

-- External coordinator fixtures reflect the live schema without changing production.
ALTER TABLE dbo."Skills" ADD COLUMN IF NOT EXISTS "Code" text;
UPDATE dbo."Skills" SET "Code"='FIXTURE_TECHNICAL' WHERE "Id"='20000000-0000-0000-0000-000000000001';
INSERT INTO dbo."Skills" ("Id","IsActive","Code") VALUES ('20000000-0000-0000-0000-000000000011',true,'COORD_EXTERNAL_MAINTENANCE'),('20000000-0000-0000-0000-000000000012',true,'COORD_WORK_ORDER_MANAGEMENT');
ALTER TABLE dbo."ProcurementOutcomes" ADD COLUMN IF NOT EXISTS "ResponsibleLeadContact" text;
ALTER TABLE dbo."WorkOrders" ADD COLUMN IF NOT EXISTS "StartedBy" uuid,ADD COLUMN IF NOT EXISTS "StartedAt" timestamptz;
-- Coordinator matching uses the actual reporter identity to distinguish production and regression scope.
ALTER TABLE dbo."Reports" ADD COLUMN IF NOT EXISTS "ReporterId" uuid;
UPDATE dbo."Reports" SET "ReporterId"='10000000-0000-0000-0000-000000000003' WHERE "ReporterId" IS NULL;
