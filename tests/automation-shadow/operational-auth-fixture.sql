-- Additional fixture-only user fields for existing auth middleware and audit API.
ALTER TABLE dbo."Users" ADD COLUMN "InstitutionalId" text,ADD COLUMN "FullName" text,ADD COLUMN "Username" text,ADD COLUMN "Email" text,ADD COLUMN "JobTitle" text,ADD COLUMN "DepartmentOrTrade" text,ADD COLUMN "Phone" text,ADD COLUMN "EmailVerifiedAt" timestamptz,ADD COLUMN "EmailVerificationRequired" boolean DEFAULT false,ADD COLUMN "CredentialsVersion" integer DEFAULT 0;
CREATE TABLE dbo."AuditLogs" ("ActorUserId" uuid,"ActorType" text,"Action" text,"EntityType" text,"EntityId" uuid,"OldData" jsonb,"NewData" jsonb);
UPDATE dbo."Users" SET "FullName"='Fixture user',"Email"="Id"::text||'@example.invalid';

-- Simulate the live Users deferred trigger behavior. Inserting the Automation system
-- principal before ALTER TABLE then fails with SQLSTATE 55006. Keep the
-- trigger enabled during both atomic updater runs to cover fresh and replay.
CREATE FUNCTION dbo."FixtureDeferredUserEvent"() RETURNS trigger
LANGUAGE plpgsql AS $fn$
BEGIN
 RETURN NEW;
END;
$fn$;
CREATE CONSTRAINT TRIGGER "CT_FixtureDeferredUserEvent"
AFTER INSERT ON dbo."Users"
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW EXECUTE FUNCTION dbo."FixtureDeferredUserEvent"();
