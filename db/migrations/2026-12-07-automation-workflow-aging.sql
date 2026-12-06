-- Additive scheduler upgrade: promote eligible jobs after 15 minutes of waiting.
-- No business data, approval, activation, or lease fence is changed.
BEGIN;
SET LOCAL lock_timeout='5s';
CREATE OR REPLACE FUNCTION dbo."AutomationWorkflowAgeRank"(available_at timestamptz, as_of timestamptz)
RETURNS integer LANGUAGE sql IMMUTABLE STRICT AS $$
 SELECT CASE WHEN available_at<=as_of-interval '15 minutes' THEN 0 ELSE 1 END
$$;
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
  ORDER BY dbo."AutomationWorkflowAgeRank"("AvailableAt",statement_timestamp()),
   CASE WHEN dbo."AutomationWorkflowAgeRank"("AvailableAt",statement_timestamp())=0 THEN "AvailableAt" END ASC NULLS LAST,
   "Priority" DESC,"CreatedAt","Id" LIMIT 1 FOR UPDATE SKIP LOCKED
 )
 UPDATE dbo."AutomationWorkflowJobs" j SET "Status"='PROCESSING',"Attempts"=j."Attempts"+1,
 "LeaseOwner"=owner_id,"LeaseUntil"=clock_timestamp()+make_interval(secs=>lease_seconds),"UpdatedAt"=clock_timestamp()
 FROM candidate c WHERE j."Id"=c."Id" RETURNING j.*;
END;
$fn$;
COMMIT;
