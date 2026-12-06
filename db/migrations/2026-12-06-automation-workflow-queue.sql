-- Durable Automation job state only. No business actions are enabled by this migration.
BEGIN;
SET LOCAL lock_timeout = '5s';
CREATE TABLE IF NOT EXISTS dbo."AutomationWorkflowJobs" (
 "Id" bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
 "TaskType" text NOT NULL CHECK ("TaskType" IN ('ROUTING','DISPATCH','COMPLETION')),
 "EntityId" uuid NOT NULL,
 "RevisionKey" text NOT NULL CHECK (length(btrim("RevisionKey")) BETWEEN 1 AND 200),
 "Priority" integer NOT NULL DEFAULT 0,
 "Status" text NOT NULL DEFAULT 'PENDING' CHECK ("Status" IN ('PENDING','PROCESSING','WAITING_DEPENDENCY','RETRY_SCHEDULED','HUMAN_REVIEW_REQUIRED','COMPLETED','FAILED','CANCELLED')),
 "AvailableAt" timestamptz NOT NULL DEFAULT now(),
 "Attempts" integer NOT NULL DEFAULT 0 CHECK ("Attempts">=0),
 "MaxAttempts" integer NOT NULL DEFAULT 3 CHECK ("MaxAttempts" BETWEEN 1 AND 10),
 "LeaseOwner" text,
 "LeaseUntil" timestamptz,
 "LastReason" text,
 "CreatedAt" timestamptz NOT NULL DEFAULT now(),
 "UpdatedAt" timestamptz NOT NULL DEFAULT now(),
 UNIQUE ("TaskType","EntityId","RevisionKey"),
 CHECK ("Attempts"<="MaxAttempts"),
 CHECK (("Status"='PROCESSING' AND "LeaseOwner" IS NOT NULL AND "LeaseUntil" IS NOT NULL) OR
 ("Status"<>'PROCESSING' AND "LeaseOwner" IS NULL AND "LeaseUntil" IS NULL))
);
CREATE INDEX IF NOT EXISTS "IX_AutomationWorkflowJobs_Claim" ON dbo."AutomationWorkflowJobs" ("Priority" DESC,"AvailableAt","CreatedAt","Id") WHERE "Status" IN ('PENDING','RETRY_SCHEDULED');
CREATE INDEX IF NOT EXISTS "IX_AutomationWorkflowJobs_Expired" ON dbo."AutomationWorkflowJobs" ("LeaseUntil") WHERE "Status"='PROCESSING';
-- The attempt counter is a fencing token. Reclaim expired jobs before selecting eligible work.
CREATE OR REPLACE FUNCTION dbo."AutomationClaimWorkflowJob"(owner_id text, lease_seconds integer)
RETURNS SETOF dbo."AutomationWorkflowJobs" LANGUAGE plpgsql AS $fn$
BEGIN
 IF owner_id IS NULL OR length(btrim(owner_id)) NOT BETWEEN 1 AND 150 OR lease_seconds IS NULL OR lease_seconds NOT BETWEEN 5 AND 900 THEN
  RAISE EXCEPTION 'Invalid workflow lease arguments';
 END IF;
 -- Recover one bounded batch per claim; skip rows locked by a finishing worker.
 WITH expired AS (
  SELECT "Id" FROM dbo."AutomationWorkflowJobs" WHERE "Status"='PROCESSING' AND "LeaseUntil"<=clock_timestamp()
  ORDER BY "LeaseUntil","Id" LIMIT 100 FOR UPDATE SKIP LOCKED
 )
 UPDATE dbo."AutomationWorkflowJobs" j SET "Status"=CASE WHEN j."Attempts">=j."MaxAttempts" THEN 'FAILED' ELSE 'RETRY_SCHEDULED' END,
 "AvailableAt"=clock_timestamp()+make_interval(secs=>least(300,5*(2^greatest(j."Attempts"-1,0))::integer)),
 "LeaseOwner"=NULL,"LeaseUntil"=NULL,"LastReason"='Previous lease expired',"UpdatedAt"=clock_timestamp()
 FROM expired e WHERE j."Id"=e."Id";
 RETURN QUERY
 WITH candidate AS (
  SELECT "Id" FROM dbo."AutomationWorkflowJobs"
  WHERE "Status" IN ('PENDING','RETRY_SCHEDULED') AND "AvailableAt"<=clock_timestamp() AND "Attempts"<"MaxAttempts"
  ORDER BY "Priority" DESC,"CreatedAt","Id" LIMIT 1 FOR UPDATE SKIP LOCKED
 )
 UPDATE dbo."AutomationWorkflowJobs" j SET "Status"='PROCESSING',"Attempts"=j."Attempts"+1,
 "LeaseOwner"=owner_id,"LeaseUntil"=clock_timestamp()+make_interval(secs=>lease_seconds),"UpdatedAt"=clock_timestamp()
 FROM candidate c WHERE j."Id"=c."Id" RETURNING j.*;
END;
$fn$;
-- Only the current unexpired lease can record a queue result. This is not a
-- transaction that authorizes routing, dispatch, closure, or external delivery.
CREATE OR REPLACE FUNCTION dbo."AutomationFinishWorkflowJob"(job_id bigint, owner_id text, fencing_attempt integer, outcome text, reason_text text)
RETURNS boolean LANGUAGE plpgsql AS $fn$
DECLARE n integer;
BEGIN
 IF outcome IS NULL OR outcome NOT IN ('COMPLETED','WAITING_DEPENDENCY','HUMAN_REVIEW_REQUIRED','RETRY_SCHEDULED','FAILED') OR reason_text IS NULL OR length(btrim(reason_text)) NOT BETWEEN 1 AND 1000 THEN
  RAISE EXCEPTION 'Invalid workflow result';
 END IF;
 UPDATE dbo."AutomationWorkflowJobs" SET
 "Status"=CASE WHEN outcome IN ('RETRY_SCHEDULED','WAITING_DEPENDENCY') AND "Attempts">="MaxAttempts" THEN 'HUMAN_REVIEW_REQUIRED' ELSE outcome END,
 "AvailableAt"=CASE WHEN outcome='RETRY_SCHEDULED' THEN clock_timestamp()+make_interval(secs=>least(300,5*(2^greatest("Attempts"-1,0))::integer)) ELSE "AvailableAt" END,
 "LeaseOwner"=NULL,"LeaseUntil"=NULL,"LastReason"=reason_text,"UpdatedAt"=clock_timestamp()
 WHERE "Id"=job_id AND "Status"='PROCESSING' AND "LeaseOwner"=owner_id AND "Attempts"=fencing_attempt AND "LeaseUntil">clock_timestamp();
 GET DIAGNOSTICS n=ROW_COUNT;
 RETURN n=1;
END;
$fn$;
COMMIT;
