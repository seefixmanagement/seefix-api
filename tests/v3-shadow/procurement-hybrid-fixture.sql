-- Disposable fixture for the real Procurement outcome endpoint.
ALTER TABLE dbo."ProcurementOutcomes" ALTER COLUMN "Id" SET DEFAULT gen_random_uuid(),ADD COLUMN "ProcurementReferenceNo" text,ADD COLUMN "ResponsibleLeadContact" text,ADD COLUMN "PlannedStartAt" timestamptz,ADD COLUMN "AgreedDurationDays" numeric,ADD COLUMN "PlannedDeadlineAt" timestamptz,ADD COLUMN "PlannedCrewSize" integer,ADD COLUMN "ReferenceDocumentId" uuid,ADD COLUMN "Notes" text,ADD COLUMN "RecordedBy" uuid;
ALTER TABLE dbo."ProcurementHandoffs" ADD COLUMN "CompletedBy" uuid,ADD COLUMN "CompletedAt" timestamptz,ADD COLUMN "ExternalSystemReference" text;
CREATE TABLE dbo."ProcurementClarifications" ("Id" uuid DEFAULT gen_random_uuid() PRIMARY KEY,"ProcurementHandoffId" uuid,"Status" text);
CREATE TABLE dbo."ProcurementDocuments" ("Id" uuid DEFAULT gen_random_uuid() PRIMARY KEY,"ProcurementHandoffId" uuid);
UPDATE dbo."ProcurementHandoffs" SET "Status"='IN_PROCESS' WHERE "Status" IS NULL;
