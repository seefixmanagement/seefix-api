-- Disposable CI only. Independent historical knowledge test input, not live evidence.
BEGIN;
UPDATE dbo."MaintenanceRequests" SET "EffectiveCategory"='Fixture historical maintenance' WHERE "Id"='40000000-0000-0000-0000-000000000001';
UPDATE dbo."WorkOrders" SET "Status"='COMPLETED',"ResolvedAt"=clock_timestamp(),"CompletedBy"='10000000-0000-0000-0000-000000000002' WHERE "Id"='50000000-0000-0000-0000-000000000001';
COMMIT;
