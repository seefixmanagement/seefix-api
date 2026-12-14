-- Preserve existing readiness facts for execution and procurement; assignment uses existing nullable planning columns.
BEGIN;
COMMENT ON TABLE dbo."DispatchReadiness" IS 'Physical execution clearance and procurement readiness; not a prerequisite for direct automatic internal lead assignment.';
COMMENT ON COLUMN dbo."WorkOrders"."ResponsibleLeadUserId" IS 'Registered responsible lead; assignment alone is not physical execution authorization.';
COMMIT;
