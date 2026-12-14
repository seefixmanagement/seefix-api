-- Reconsider only pending direct internal orders blocked by the retired readiness gate.
-- Preserve attempt history, active leases and all work order data. Run after API deployment.
BEGIN;
SELECT pg_advisory_xact_lock(83731006);
UPDATE dbo."AutomationWorkflowJobs" j
SET "Status"='PENDING', "AvailableAt"=clock_timestamp(), "UpdatedAt"=clock_timestamp(),
    "LastReason"='Requeued after internal lead assignment policy revision',
    "MaxAttempts"=GREATEST(j."MaxAttempts",j."Attempts"+1)
FROM dbo."WorkOrders" w, dbo."AutomationWorkflowCandidates" c
WHERE j."EntityId"=w."Id" AND j."TaskType"='DISPATCH'
AND c.task='DISPATCH' AND c.entity=w."Id" AND c.revision=j."RevisionKey"
AND w."Status"='PENDING_ASSIGNMENT' AND w."RouteType"='INTERNAL' AND w."ExecutionType"='INTERNAL'
AND w."ResponsibleLeadUserId" IS NULL AND j."Status" IN ('WAITING_DEPENDENCY','HUMAN_REVIEW_REQUIRED')
AND j."LeaseOwner" IS NULL AND j."Attempts"<10
AND j."LastReason" IN ('Internal maintenance selected; awaiting verified work plan and dispatch readiness.','Internal maintenance selected; awaiting verified repair scope, plan and site clearance in dispatch readiness.','Verified work readiness is missing, stale or expires before scheduled work.');
COMMIT;
