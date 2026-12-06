-- Disposable CI database only. Minimal columns from the October 17 schema contract.
CREATE SCHEMA dbo;
CREATE TABLE dbo."Reports" (
 "Id" uuid PRIMARY KEY,"ReportNo" text,"Status" text,"AgentStatus" text,"ScopeDecision" text,"CreatedAt" timestamptz DEFAULT now(),
 "AiNeedsReview" boolean,"AiRecommendedUrgency" text,"AiCategory" text,"AgentAttemptCount" integer,
 "RiskImmediateDanger" boolean,"RiskElectricalExposure" boolean,"RiskFireOrSmokeIndicator" boolean,"RiskStructuralInstabilityIndicator" boolean,
 "RiskActiveFlooding" boolean,"RiskBlockedAccessOrExit" boolean
);
CREATE TABLE dbo."MaintenanceRequests" ("ReportId" uuid,"Status" text);
CREATE TABLE dbo."WorkOrders" (
 "Id" uuid PRIMARY KEY,"WorkOrderNo" text,"ReportId" uuid,"CreatedAt" timestamptz DEFAULT now(),"Status" text,
 "ExecutionType" text,"RouteType" text,"ProcurementOutcomeId" uuid,"ResponsibleLeadUserId" uuid,"ResponsibleLeadName" text,
 "CompletionAgentStatus" text,"CompletionVisualResult" text,"CompletionAgentAttemptCount" integer
);
CREATE TABLE dbo."v_ReportPriorityLive" ("Id" uuid PRIMARY KEY,"LivePriorityScore" integer);
INSERT INTO dbo."Reports" ("Id","ReportNo","Status","AgentStatus","ScopeDecision","AiRecommendedUrgency","AgentAttemptCount") VALUES
 ('00000000-0000-0000-0000-000000000001','RPT-LOW','PENDING_REVIEW','COMPLETED','Facility Issue','Low',1),
 ('00000000-0000-0000-0000-000000000002','RPT-HIGH','PENDING_REVIEW','COMPLETED','Facility Issue','Critical',1),
 ('00000000-0000-0000-0000-000000000003','RPT-NOT-READY','SUBMITTED','PENDING',NULL,NULL,0);
INSERT INTO dbo."v_ReportPriorityLive" VALUES
 ('00000000-0000-0000-0000-000000000001',25),('00000000-0000-0000-0000-000000000002',100);
INSERT INTO dbo."WorkOrders" ("Id","WorkOrderNo","ReportId","Status","ExecutionType","RouteType","ResponsibleLeadName","ProcurementOutcomeId") VALUES
 ('00000000-0000-0000-0000-000000000004','WO-EXTERNAL','00000000-0000-0000-0000-000000000001','PENDING_ASSIGNMENT','CONTRACTOR','PROCUREMENT','External lead','00000000-0000-0000-0000-000000000005');
INSERT INTO dbo."WorkOrders" ("Id","WorkOrderNo","ReportId","Status","CompletionAgentStatus","CompletionVisualResult","CompletionAgentAttemptCount") VALUES
 ('00000000-0000-0000-0000-000000000006','WO-COMPLETE','00000000-0000-0000-0000-000000000001','COMPLETION_SUBMITTED','COMPLETED','RESOLVED',1);
