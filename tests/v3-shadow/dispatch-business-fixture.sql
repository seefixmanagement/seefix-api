-- Additional business workflow tables for the disposable execution acceptance test.
ALTER TABLE dbo."Reports" ADD COLUMN "ReporterId" uuid;
UPDATE dbo."Reports" SET "ReporterId"='10000000-0000-0000-0000-000000000003';
ALTER TABLE dbo."WorkOrders" ADD COLUMN "AssignedPartyName" text,ADD COLUMN "ResponsibleLeadContact" text,ADD COLUMN "ResponsibleLeadEmail" text,ADD COLUMN "AssignedBy" uuid,ADD COLUMN "AssignedAt" timestamptz;
ALTER TABLE dbo."WorkOrderPeople" ADD COLUMN "FullName" text,ADD COLUMN "RoleOrTrade" text,ADD COLUMN "Contact" text,ADD COLUMN "IsLead" boolean,ADD COLUMN "Notes" text;
ALTER TABLE dbo."AuditLogs" ADD COLUMN "Metadata" jsonb;
CREATE TABLE dbo."WorkOrderAssignments" ("Id" uuid DEFAULT gen_random_uuid() PRIMARY KEY,"WorkOrderId" uuid,"AssignedPartyName" text,"ResponsibleLeadUserId" uuid,"ResponsibleLeadName" text,"ResponsibleLeadContact" text,"ResponsibleLeadEmail" text,"AssignedBy" uuid,"AssignedAt" timestamptz,"Reason" text);
CREATE TABLE dbo."WorkflowActionItems" ("EntityType" text,"EntityId" uuid,"ActionType" text,"Status" text,"CompletedBy" uuid,"CompletedAt" timestamptz,"UpdatedAt" timestamptz);
CREATE TABLE dbo."Notifications" ("Id" uuid DEFAULT gen_random_uuid() PRIMARY KEY,"UserId" uuid,"Type" text,"Title" text,"Message" text,"EntityType" text,"EntityId" uuid,"Payload" jsonb,"IsRead" boolean DEFAULT false,"ReadAt" timestamptz,"CreatedAt" timestamptz,"UpdatedAt" timestamptz);
CREATE TABLE dbo."OutboxEvents" ("AggregateType" text,"AggregateId" uuid,"Transport" text,"RecipientUserId" uuid,"ChannelName" text,"Destination" text,"EventName" text,"Payload" jsonb,"DeduplicationKey" text);
CREATE UNIQUE INDEX "UX_FixtureOutboxDedupe" ON dbo."OutboxEvents" ("DeduplicationKey") WHERE "DeduplicationKey" IS NOT NULL;
INSERT INTO dbo."MaintenanceRequests" ("Id","ReportId","Status") VALUES ('40000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000001','AUTHORIZED');
INSERT INTO dbo."WorkflowActionItems" ("EntityType","EntityId","ActionType","Status") VALUES ('WORK_ORDER','50000000-0000-0000-0000-000000000001','ASSIGN_WORK_ORDER','OPEN');
