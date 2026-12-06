-- Additional fixture-only user fields for existing auth middleware and audit API.
ALTER TABLE dbo."Users" ADD COLUMN "InstitutionalId" text,ADD COLUMN "FullName" text,ADD COLUMN "Username" text,ADD COLUMN "Email" text,ADD COLUMN "JobTitle" text,ADD COLUMN "DepartmentOrTrade" text,ADD COLUMN "Phone" text,ADD COLUMN "EmailVerifiedAt" timestamptz,ADD COLUMN "EmailVerificationRequired" boolean DEFAULT false,ADD COLUMN "CredentialsVersion" integer DEFAULT 0;
CREATE TABLE dbo."AuditLogs" ("ActorUserId" uuid,"ActorType" text,"Action" text,"EntityType" text,"EntityId" uuid,"OldData" jsonb,"NewData" jsonb);
UPDATE dbo."Users" SET "FullName"='Fixture user',"Email"="Id"::text||'@example.invalid';
