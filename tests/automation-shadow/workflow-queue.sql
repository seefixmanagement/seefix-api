-- Disposable fixture only; exercises queue state, not maintenance actions.
BEGIN;
DO $$
DECLARE a dbo."AutomationWorkflowJobs"%ROWTYPE; b dbo."AutomationWorkflowJobs"%ROWTYPE; hi bigint; lo bigint;
BEGIN
 INSERT INTO dbo."AutomationWorkflowJobs" ("TaskType","EntityId","RevisionKey","Priority") VALUES ('ROUTING','90000000-0000-0000-0000-000000000001','fixture',10) RETURNING "Id" INTO lo;
 INSERT INTO dbo."AutomationWorkflowJobs" ("TaskType","EntityId","RevisionKey","Priority") VALUES ('DISPATCH','90000000-0000-0000-0000-000000000002','fixture',90) RETURNING "Id" INTO hi;
 INSERT INTO dbo."AutomationWorkflowJobs" ("TaskType","EntityId","RevisionKey","Priority") VALUES ('DISPATCH','90000000-0000-0000-0000-000000000002','fixture',90) ON CONFLICT DO NOTHING;
 IF (SELECT count(*) FROM dbo."AutomationWorkflowJobs")<>2 THEN RAISE EXCEPTION 'Deduplication failed'; END IF;
 SELECT * INTO a FROM dbo."AutomationClaimWorkflowJob"('fixture-a',30);
 IF a."Id" IS DISTINCT FROM hi OR a."Attempts"<>1 THEN RAISE EXCEPTION 'Priority claim failed'; END IF;
 IF dbo."AutomationFinishWorkflowJob"(hi,'wrong',1,'COMPLETED','fixture') THEN RAISE EXCEPTION 'Foreign lease accepted'; END IF;
 IF dbo."AutomationFinishWorkflowJob"(hi,'fixture-a',0,'COMPLETED','fixture') THEN RAISE EXCEPTION 'Stale fence accepted'; END IF;
 SELECT * INTO b FROM dbo."AutomationClaimWorkflowJob"('fixture-b',30);
 IF b."Id" IS DISTINCT FROM lo THEN RAISE EXCEPTION 'Second claim failed'; END IF;
 IF NOT dbo."AutomationFinishWorkflowJob"(lo,'fixture-b',1,'WAITING_DEPENDENCY','fixture dependency') THEN RAISE EXCEPTION 'Wait transition failed'; END IF;
 IF EXISTS(SELECT 1 FROM dbo."AutomationClaimWorkflowJob"('fixture-c',30)) THEN RAISE EXCEPTION 'Waiting job was reclaimed'; END IF;
 UPDATE dbo."AutomationWorkflowJobs" SET "LeaseUntil"=clock_timestamp()-interval '1 second' WHERE "Id"=hi;
 IF dbo."AutomationFinishWorkflowJob"(hi,'fixture-a',1,'COMPLETED','expired fixture') THEN RAISE EXCEPTION 'Expired lease accepted'; END IF;
 PERFORM dbo."AutomationClaimWorkflowJob"('fixture-c',30);
 UPDATE dbo."AutomationWorkflowJobs" SET "AvailableAt"=clock_timestamp()-interval '1 second' WHERE "Id"=hi AND "Status"='RETRY_SCHEDULED';
 SELECT * INTO a FROM dbo."AutomationClaimWorkflowJob"('fixture-c',30);
 IF a."Id" IS DISTINCT FROM hi OR a."Attempts"<>2 THEN RAISE EXCEPTION 'Recovery claim failed'; END IF;
 IF NOT dbo."AutomationFinishWorkflowJob"(hi,'fixture-c',2,'COMPLETED','fixture result') THEN RAISE EXCEPTION 'Finish failed'; END IF;
 -- A long-waiting eligible routine job must beat a fresh high-priority job,
 -- but a delayed retry must never become eligible merely due to creation age.
 INSERT INTO dbo."AutomationWorkflowJobs" ("TaskType","EntityId","RevisionKey","Priority","AvailableAt","CreatedAt")
 VALUES ('ROUTING','90000000-0000-0000-0000-000000000003','aged',1,now()-interval '16 minutes',now()-interval '16 minutes') RETURNING "Id" INTO lo;
 INSERT INTO dbo."AutomationWorkflowJobs" ("TaskType","EntityId","RevisionKey","Priority") VALUES ('DISPATCH','90000000-0000-0000-0000-000000000004','fresh',100) RETURNING "Id" INTO hi;
 INSERT INTO dbo."AutomationWorkflowJobs" ("TaskType","EntityId","RevisionKey","Priority","AvailableAt","CreatedAt","Status") VALUES ('ROUTING','90000000-0000-0000-0000-000000000005','delayed',1000,now()+interval '1 hour',now()-interval '1 day','RETRY_SCHEDULED');
 SELECT * INTO a FROM dbo."AutomationClaimWorkflowJob"('aged-worker',30);
 IF a."Id" IS DISTINCT FROM lo THEN RAISE EXCEPTION 'Aged eligible job starved'; END IF;
 SELECT * INTO b FROM dbo."AutomationClaimWorkflowJob"('fresh-worker',30);
 IF b."Id" IS DISTINCT FROM hi THEN RAISE EXCEPTION 'Fresh priority or retry eligibility failed'; END IF;
 IF EXISTS(SELECT 1 FROM dbo."AutomationClaimWorkflowJob"('none',30)) THEN RAISE EXCEPTION 'Delayed retry claimed'; END IF;
END;
$$;
ROLLBACK;
