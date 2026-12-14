-- No direct internal start trigger exists. Preserve historical and procurement readiness data.
BEGIN;
COMMENT ON TABLE dbo."DispatchReadiness" IS 'Procurement, scoped legacy dispatch and historical readiness facts. Not required for ordinary direct internal assignment or start.';
COMMENT ON COLUMN dbo."WorkOrders"."ResponsibleLeadUserId" IS 'Registered responsible lead; starting work records workflow progress and does not grant site or safety authorization.';
COMMIT;
