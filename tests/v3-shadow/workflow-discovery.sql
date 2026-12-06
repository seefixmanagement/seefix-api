-- Disposable fixture only. Verify durable discovery, idempotency, stale snapshots and wake-up.
BEGIN;
DO $$
DECLARE j dbo."V3WorkflowJobs"%ROWTYPE; n integer; result text; id uuid:='50000000-0000-0000-0000-000000000001'; before_count integer;
BEGIN
 n:=dbo."V3DiscoverWorkflowJobs"();
 IF n<1 THEN RAISE EXCEPTION 'No candidates discovered'; END IF;
 IF dbo."V3DiscoverWorkflowJobs"()<>0 THEN RAISE EXCEPTION 'Duplicate discovery'; END IF;
 SELECT * INTO j FROM dbo."V3ClaimWorkflowJob"('discovery-fixture',60);
 IF j."Id" IS NULL THEN RAISE EXCEPTION 'No eligible claim'; END IF;
 IF dbo."V3EvaluateWorkflowJob"(j."Id",'wrong-owner',j."Attempts")<>'STALE_LEASE' THEN RAISE EXCEPTION 'Wrong owner accepted'; END IF;
 result:=dbo."V3EvaluateWorkflowJob"(j."Id",'discovery-fixture',j."Attempts");
 IF result<>'HUMAN_REVIEW_REQUIRED' THEN RAISE EXCEPTION 'Expected fail-closed shadow result, got %',result; END IF;
 IF dbo."V3EvaluateWorkflowJob"(j."Id",'discovery-fixture',j."Attempts")<>'STALE_LEASE' THEN RAISE EXCEPTION 'Repeated finish accepted'; END IF;
 -- Missing readiness is a dependency; changed facts produce a new revision without resetting old job history.
 SELECT count(*) INTO before_count FROM dbo."V3WorkflowJobs" WHERE "EntityId"=id;
 UPDATE dbo."V3WorkflowJobs" SET "Status"='WAITING_DEPENDENCY' WHERE "EntityId"=id AND "Status"='PENDING';
 UPDATE dbo."WorkOrders" SET "UpdatedAt"="UpdatedAt"+interval '2 seconds' WHERE "Id"=id;
 PERFORM dbo."V3DiscoverWorkflowJobs"();
 IF (SELECT count(*) FROM dbo."V3WorkflowJobs" WHERE "EntityId"=id)<=before_count THEN RAISE EXCEPTION 'Changed source did not wake dependency'; END IF;
 IF EXISTS(SELECT 1 FROM dbo."V3WorkflowJobs" WHERE "EntityId"=id AND "Status"='WAITING_DEPENDENCY') THEN RAISE EXCEPTION 'Old dependency not superseded'; END IF;
 IF (SELECT "Status" FROM dbo."WorkOrders" WHERE "Id"=id)<>'PENDING_ASSIGNMENT' THEN RAISE EXCEPTION 'Shadow mutated work order'; END IF;
END;
$$;
ROLLBACK;
