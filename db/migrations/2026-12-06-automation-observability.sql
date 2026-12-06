-- Operational observability, durable advice and independent safety alert lane.
BEGIN;
SET LOCAL lock_timeout='5s';
CREATE TABLE IF NOT EXISTS dbo."AutomationJobAdvice" (
 "JobId" bigint PRIMARY KEY REFERENCES dbo."AutomationWorkflowJobs"("Id"),
 "Mode" text NOT NULL CHECK("Mode" IN ('SHADOW','ASSISTED','AUTONOMOUS')),
 "Action" text NOT NULL,
 "Reason" text NOT NULL,
 "PolicyVersion" text NOT NULL,
 "RuleIds" jsonb NOT NULL DEFAULT '[]'::jsonb,
 "CreatedAt" timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE TABLE IF NOT EXISTS dbo."AutomationWorkerHeartbeats" (
 "WorkerId" text PRIMARY KEY,
 "Lane" text NOT NULL CHECK("Lane" IN ('WORKFLOW','SAFETY')),
 "LastSeenAt" timestamptz NOT NULL DEFAULT clock_timestamp(),
 "Status" text NOT NULL,
 "LastJobId" bigint,
 "DurationMs" integer CHECK("DurationMs">=0),
 "Passes" bigint NOT NULL DEFAULT 0,
 "Processed" bigint NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS dbo."SafetyEscalations" (
 "Id" bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
 "ReportId" uuid NOT NULL REFERENCES dbo."Reports"("Id"),
 "Signal" text NOT NULL CHECK("Signal" IN ('ASSESSMENT_CRITICAL','REPORTER_TEXT')),
 "Fingerprint" text NOT NULL,
 "CreatedAt" timestamptz NOT NULL DEFAULT clock_timestamp(),
 UNIQUE("ReportId","Signal","Fingerprint")
);
CREATE TABLE IF NOT EXISTS dbo."ImageEvidenceReviews" (
 "Id" bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
 "ImageCheckId" bigint NOT NULL REFERENCES dbo."ImageAuthenticityChecks"("Id"),
 "Disposition" text NOT NULL CHECK("Disposition" IN ('REPLACE_REQUIRED','PROVIDER_RETRY','REFER_TO_SUPERVISOR')),
 "EvidenceReference" text NOT NULL CHECK(length(btrim("EvidenceReference")) BETWEEN 1 AND 500),
 "ReviewedBy" uuid NOT NULL REFERENCES dbo."Users"("Id"),
 "ReviewedAt" timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX IF NOT EXISTS "IX_AutomationEvidenceReviewCheck" ON dbo."ImageEvidenceReviews"("ImageCheckId","Id" DESC);
COMMIT;
