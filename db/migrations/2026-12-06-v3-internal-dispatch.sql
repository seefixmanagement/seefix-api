-- V3 autonomous internal dispatch: explicit disabled service principal, approval gate,
-- durable reservations and conflict protection. No automatic execution on migration.
BEGIN;
SET LOCAL lock_timeout='5s';
INSERT INTO dbo."Users" ("Id","FullName","Email","PasswordHash","Role","IsActive","EmailVerificationRequired")
VALUES ('f3000000-0000-4000-8000-000000000001','SEEFIX V3 Automation (system)','seefix-v3-system@example.invalid','!DISABLED-SYSTEM-PRINCIPAL!','WORKER',false,false)
ON CONFLICT ("Id") DO NOTHING;
DO $$
BEGIN
 IF NOT EXISTS (SELECT 1 FROM dbo."Users" WHERE "Id"='f3000000-0000-4000-8000-000000000001'
 AND "IsActive" IS FALSE AND "Email"='seefix-v3-system@example.invalid' AND "PasswordHash"='!DISABLED-SYSTEM-PRINCIPAL!') THEN
  RAISE EXCEPTION 'V3 system principal conflicts with an existing account';
 END IF;
 IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='dbo."Users"'::regclass AND conname='CK_V3SystemPrincipalDisabled') THEN
  ALTER TABLE dbo."Users" ADD CONSTRAINT "CK_V3SystemPrincipalDisabled"
  CHECK ("Id"<>'f3000000-0000-4000-8000-000000000001' OR ("IsActive" IS FALSE AND "Email"='seefix-v3-system@example.invalid' AND "PasswordHash"='!DISABLED-SYSTEM-PRINCIPAL!'));
 END IF;
END $$;
CREATE TABLE IF NOT EXISTS dbo."V3AutomationControl" (
 "Id" integer PRIMARY KEY CHECK ("Id"=1),
 "Mode" text NOT NULL DEFAULT 'SHADOW' CHECK ("Mode" IN ('MANUAL','SHADOW','ASSISTED','AUTONOMOUS')),
 "InternalDispatchEnabled" boolean NOT NULL DEFAULT false,
 "ApprovalReference" text,
 "ApprovedBy" uuid REFERENCES dbo."Users"("Id"),
 "ExpiresAt" timestamptz,
 "Revision" bigint NOT NULL DEFAULT 0,
 "UpdatedAt" timestamptz NOT NULL DEFAULT now(),
 CHECK (NOT "InternalDispatchEnabled" OR ("Mode"='AUTONOMOUS' AND "ApprovalReference" IS NOT NULL AND length(btrim("ApprovalReference")) BETWEEN 1 AND 500 AND "ApprovedBy" IS NOT NULL AND "ExpiresAt" IS NOT NULL))
);
INSERT INTO dbo."V3AutomationControl" ("Id") VALUES (1) ON CONFLICT DO NOTHING;
CREATE TABLE IF NOT EXISTS dbo."V3DispatchReservations" (
 "Id" bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
 "WorkOrderId" uuid NOT NULL REFERENCES dbo."WorkOrders"("Id"),
 "UserId" uuid NOT NULL REFERENCES dbo."Users"("Id"),
 "JobId" bigint NOT NULL REFERENCES dbo."V3WorkflowJobs"("Id"),
 "ReservedAt" timestamptz NOT NULL DEFAULT now(),
 "ReleasedAt" timestamptz,
 UNIQUE ("JobId","UserId")
);
CREATE UNIQUE INDEX IF NOT EXISTS "UX_V3ActiveWorkerReservation" ON dbo."V3DispatchReservations" ("UserId") WHERE "ReleasedAt" IS NULL;
CREATE INDEX IF NOT EXISTS "IX_V3ReservationWorkOrder" ON dbo."V3DispatchReservations" ("WorkOrderId") WHERE "ReleasedAt" IS NULL;
CREATE OR REPLACE FUNCTION dbo."V3ProtectWorkerReservation"()
RETURNS trigger LANGUAGE plpgsql AS $fn$
DECLARE member_id uuid; order_id uuid;
BEGIN
 -- Serialize writes that could introduce a conflicting assignment.
 PERFORM pg_advisory_xact_lock(83731006);
 IF TG_TABLE_NAME='WorkOrders' THEN
  member_id=NEW."ResponsibleLeadUserId"; order_id=NEW."Id";
  IF NEW."Status" IN ('COMPLETED','CANCELLED') THEN RETURN NEW; END IF;
 ELSE
  member_id=NEW."UserId"; order_id=NEW."WorkOrderId";
 END IF;
 IF member_id IS NOT NULL AND EXISTS (
  SELECT 1 FROM dbo."V3DispatchReservations" r WHERE r."UserId"=member_id AND r."ReleasedAt" IS NULL AND r."WorkOrderId"<>order_id
 ) THEN RAISE EXCEPTION 'Worker reserved for another active Work Order' USING ERRCODE='23514',CONSTRAINT='CK_V3WorkerReservation'; END IF;
 RETURN NEW;
END;
$fn$;
DROP TRIGGER IF EXISTS "TR_V3ProtectLeadReservation" ON dbo."WorkOrders";
CREATE TRIGGER "TR_V3ProtectLeadReservation" BEFORE INSERT OR UPDATE OF "ResponsibleLeadUserId","Status" ON dbo."WorkOrders"
FOR EACH ROW EXECUTE FUNCTION dbo."V3ProtectWorkerReservation"();
DROP TRIGGER IF EXISTS "TR_V3ProtectCrewReservation" ON dbo."WorkOrderPeople";
CREATE TRIGGER "TR_V3ProtectCrewReservation" BEFORE INSERT OR UPDATE OF "UserId","WorkOrderId" ON dbo."WorkOrderPeople"
FOR EACH ROW EXECUTE FUNCTION dbo."V3ProtectWorkerReservation"();
CREATE OR REPLACE FUNCTION dbo."V3ReleaseWorkerReservations"()
RETURNS trigger LANGUAGE plpgsql AS $fn$
BEGIN
 IF NEW."Status" IN ('COMPLETED','CANCELLED') AND OLD."Status" IS DISTINCT FROM NEW."Status" THEN
  UPDATE dbo."V3DispatchReservations" SET "ReleasedAt"=clock_timestamp() WHERE "WorkOrderId"=NEW."Id" AND "ReleasedAt" IS NULL;
 END IF;
 RETURN NEW;
END;
$fn$;
DROP TRIGGER IF EXISTS "TR_V3ReleaseWorkerReservations" ON dbo."WorkOrders";
CREATE TRIGGER "TR_V3ReleaseWorkerReservations" AFTER UPDATE OF "Status" ON dbo."WorkOrders"
FOR EACH ROW EXECUTE FUNCTION dbo."V3ReleaseWorkerReservations"();
COMMIT;
