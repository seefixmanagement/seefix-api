-- Extend the disposable contract fixture for shared business mutations.
-- These minimal trigger models reproduce the workflow contracts exercised by the API.
-- They do NOT replace a rehearsal against the actual production schema.
ALTER TABLE dbo."Reports" ADD COLUMN "PriorityScore" integer,ADD COLUMN "ParentReportId" uuid,ADD COLUMN "ResolvedAt" timestamptz; -- ReviewedBy/ReviewedAt now provided by the operational fixture.
ALTER TABLE dbo."MaintenanceRequests" ADD COLUMN "RequestNo" text DEFAULT ('MR-'||gen_random_uuid()::text),ADD COLUMN "EffectiveUrgency" text,ADD COLUMN "SafetyRequirements" text,ADD COLUMN "PreliminaryMaterialsNotes" text,ADD COLUMN "EstimatedLaborHoursMax" numeric,ADD COLUMN "TargetStartAt" timestamptz,ADD COLUMN "DesiredCompletionAt" timestamptz,ADD COLUMN "CurrentRevisionNo" integer DEFAULT 0,ADD COLUMN "LastRevisedAt" timestamptz,ADD COLUMN "UpdatedAt" timestamptz DEFAULT now();
ALTER TABLE dbo."MaintenanceReviews" ALTER COLUMN "Id" SET DEFAULT gen_random_uuid(),ADD COLUMN "ReportId" uuid,ADD COLUMN "MaintenanceRequestId" uuid,ADD COLUMN "FinalCategory" text,ADD COLUMN "PriorityScoreAtReview" integer,ADD COLUMN "OverrideReason" text,ADD COLUMN "DecisionReason" text,ADD COLUMN "Notes" text,ADD COLUMN "ReviewedBy" uuid,ADD COLUMN "ReviewedAt" timestamptz;
CREATE UNIQUE INDEX "UX_FixtureReviewReport" ON dbo."MaintenanceReviews"("ReportId");
ALTER TABLE dbo."WorkOrders" ALTER COLUMN "Id" SET DEFAULT gen_random_uuid(),ALTER COLUMN "WorkOrderNo" SET DEFAULT ('WO-'||gen_random_uuid()::text),ADD COLUMN "Deadline" timestamptz,ADD COLUMN "PlannedDurationDays" numeric,ADD COLUMN "Instructions" text,ADD COLUMN "SafetyRequirements" text,ADD COLUMN "ProcurementReferenceNo" text,ADD COLUMN "PlanningVarianceJson" jsonb,ADD COLUMN "CreatedBy" uuid,ADD COLUMN "CompletedBy" uuid,ADD COLUMN "ResolvedAt" timestamptz;
ALTER TABLE dbo."ProcurementHandoffs" ALTER COLUMN "Id" SET DEFAULT gen_random_uuid(),ADD COLUMN "HandoffNo" text DEFAULT ('PH-'||gen_random_uuid()::text),ADD COLUMN "MaintenanceRequestId" uuid,ADD COLUMN "SubmittedRevisionId" uuid,ADD COLUMN "ToEmails" text[],ADD COLUMN "CcEmails" text[],ADD COLUMN "EmailSubject" text,ADD COLUMN "EmailMessage" text,ADD COLUMN "PackageGeneratedAt" timestamptz,ADD COLUMN "RequestSnapshotJson" jsonb,ADD COLUMN "SubmittedBy" uuid,ADD COLUMN "SubmittedAt" timestamptz DEFAULT now(),ADD COLUMN "ExpectedResponseAt" timestamptz,ADD COLUMN "NextFollowUpAt" timestamptz,ADD COLUMN "UpdatedAt" timestamptz DEFAULT now();
CREATE UNIQUE INDEX "UX_FixtureHandoffRequest" ON dbo."ProcurementHandoffs"("MaintenanceRequestId");
ALTER TABLE dbo."Reports" ADD COLUMN "Building" text,ADD COLUMN "Floor" text,ADD COLUMN "RoomOrArea" text;
CREATE TABLE dbo."SystemSettings" ("Key" text PRIMARY KEY,"Value" jsonb);
CREATE TABLE dbo."MaintenanceRequestRevisions" ("Id" uuid DEFAULT gen_random_uuid() PRIMARY KEY,"MaintenanceRequestId" uuid,"RevisionNo" integer,"Reason" text,"SnapshotJson" jsonb,"CreatedBy" uuid);
CREATE TABLE dbo."MaintenanceRequestMaterials" ("MaintenanceRequestId" uuid,"MaterialId" uuid,"MaterialName" text,"Unit" text,"QuantityMin" numeric,"QuantityMax" numeric,"Notes" text);
CREATE TABLE dbo."WorkOrderMaterials" ("WorkOrderId" uuid,"Stage" text,"MaterialId" uuid,"MaterialName" text,"Unit" text,"Quantity" numeric,"Notes" text,"RecordedBy" uuid);
CREATE TABLE dbo."WorkOrderUpdates" ("Id" uuid DEFAULT gen_random_uuid() PRIMARY KEY,"WorkOrderId" uuid,"UpdateType" text,"StatusSnapshot" text,"Message" text,"CreatedBy" uuid,"CreatedAt" timestamptz DEFAULT now());
CREATE FUNCTION dbo.fixture_review_sync() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 UPDATE dbo."Reports" SET "Status"=CASE WHEN NEW."Decision" IN ('NO_ACTION','DUPLICATE') THEN NEW."Decision" ELSE 'REVIEWED' END,"ReviewedBy"=NEW."ReviewedBy","ReviewedAt"=NEW."ReviewedAt","UpdatedAt"=now() WHERE "Id"=NEW."ReportId";
 UPDATE dbo."MaintenanceRequests" SET "Status"='REVIEWED' WHERE "Id"=NEW."MaintenanceRequestId";
 RETURN NEW;
END $$;
CREATE TRIGGER fixture_review_sync AFTER INSERT OR UPDATE ON dbo."MaintenanceReviews" FOR EACH ROW EXECUTE FUNCTION dbo.fixture_review_sync();
CREATE FUNCTION dbo.fixture_work_sync() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF NEW."Status"='COMPLETED' THEN UPDATE dbo."Reports" SET "Status"='RESOLVED',"ResolvedAt"=NEW."ResolvedAt","UpdatedAt"=now() WHERE "Id"=NEW."ReportId"; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER fixture_work_sync AFTER UPDATE OF "Status" ON dbo."WorkOrders" FOR EACH ROW EXECUTE FUNCTION dbo.fixture_work_sync();
