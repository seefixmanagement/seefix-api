-- Run only after fixture and migration in a disposable database.
DO $$
DECLARE n integer;
BEGIN
 SELECT dbo."V3RunShadowOnce"() INTO n;
 IF n <> 1 OR (SELECT "ReferenceNo" FROM dbo."V3ShadowDecisions" ORDER BY "Id" LIMIT 1) <> 'RPT-HIGH' THEN
   RAISE EXCEPTION 'Priority order incorrect';
 END IF;
 PERFORM dbo."V3RunShadowOnce"();
 PERFORM dbo."V3RunShadowOnce"();
 PERFORM dbo."V3RunShadowOnce"();
 IF dbo."V3RunShadowOnce"() <> 0 THEN RAISE EXCEPTION 'Replayed snapshot'; END IF;
 IF (SELECT count(*) FROM dbo."V3ShadowDecisions") <> 4 THEN RAISE EXCEPTION 'Expected four eligible snapshots'; END IF;
 IF EXISTS (SELECT 1 FROM dbo."V3ShadowDecisions" WHERE "Action" <> 'HUMAN_REVIEW') THEN RAISE EXCEPTION 'Missing facts must fail closed'; END IF;
 IF NOT EXISTS (SELECT 1 FROM dbo."V3ShadowDecisions" WHERE "ReferenceNo"='RPT-HIGH' AND "Facts" @> '{"safetyReviewRequired":true}'::jsonb) THEN RAISE EXCEPTION 'Critical risk missing'; END IF;
 IF NOT EXISTS (SELECT 1 FROM dbo."V3ShadowDecisions" WHERE "ReferenceNo"='WO-EXTERNAL' AND "Facts" @> '{"executionKind":"EXTERNAL"}'::jsonb) THEN RAISE EXCEPTION 'External route missing'; END IF;
 IF (SELECT "Status" FROM dbo."WorkOrders" WHERE "WorkOrderNo"='WO-COMPLETE') <> 'COMPLETION_SUBMITTED'
 OR (SELECT "Status" FROM dbo."WorkOrders" WHERE "WorkOrderNo"='WO-EXTERNAL') <> 'PENDING_ASSIGNMENT'
 OR (SELECT "Status" FROM dbo."Reports" WHERE "ReportNo"='RPT-HIGH') <> 'PENDING_REVIEW' THEN
 RAISE EXCEPTION 'Shadow job altered business status'; END IF;
 UPDATE dbo."Reports" SET "AgentAttemptCount"=2 WHERE "ReportNo"='RPT-HIGH';
 IF dbo."V3RunShadowOnce"() <> 1 THEN RAISE EXCEPTION 'New evidence did not create evaluation'; END IF;
END;
$$;
