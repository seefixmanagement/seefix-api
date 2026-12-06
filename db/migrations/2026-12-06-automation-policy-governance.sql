-- Versioned governance for the immutable draft matrix. No policy is approved by this migration.
BEGIN;
SET LOCAL lock_timeout='5s';
CREATE TABLE IF NOT EXISTS dbo."PolicyApprovals" (
 "Id" bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
 "Version" text NOT NULL REFERENCES dbo."MaintenancePolicyVersions"("Version"),
 "RulesSnapshot" jsonb NOT NULL CHECK(jsonb_typeof("RulesSnapshot")='array'),
 "ApprovalReference" text NOT NULL CHECK(length(btrim("ApprovalReference")) BETWEEN 1 AND 500),
 "ApprovedBy" uuid NOT NULL REFERENCES dbo."Users"("Id"),
 "ApprovedAt" timestamptz NOT NULL DEFAULT clock_timestamp(),
 "ExpiresAt" timestamptz NOT NULL,
 "Active" boolean NOT NULL DEFAULT false,
 "ActivatedAt" timestamptz,
 "RevokedAt" timestamptz,
 "RevokedBy" uuid REFERENCES dbo."Users"("Id"),
 CHECK("ExpiresAt">"ApprovedAt"),
 CHECK(NOT "Active" OR ("ActivatedAt" IS NOT NULL AND "RevokedAt" IS NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS "UX_AutomationActivePolicyApproval" ON dbo."PolicyApprovals" ("Active") WHERE "Active";
CREATE TABLE IF NOT EXISTS dbo."CapabilityPolicies" (
 "Id" bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
 "PolicyApprovalId" bigint NOT NULL REFERENCES dbo."PolicyApprovals"("Id"),
 "CategoryId" uuid NOT NULL REFERENCES dbo."DamageCategories"("Id"),
 "DefectCode" varchar(100) NOT NULL CHECK(length(btrim("DefectCode"))>0),
 "RequiredService" text NOT NULL CHECK(length(btrim("RequiredService")) BETWEEN 1 AND 1000),
 "RequiredCapability" text NOT NULL CHECK(length(btrim("RequiredCapability")) BETWEEN 1 AND 1000),
 "Route" text NOT NULL CHECK("Route" IN ('INTERNAL','PROCUREMENT')),
 "ScopeReference" text NOT NULL CHECK(length(btrim("ScopeReference")) BETWEEN 1 AND 500),
 "ScopeConditions" text NOT NULL CHECK(length(btrim("ScopeConditions")) BETWEEN 1 AND 2000),
 "SkillsSnapshot" jsonb NOT NULL CHECK(jsonb_typeof("SkillsSnapshot")='array'),
 "ApprovedBy" uuid NOT NULL REFERENCES dbo."Users"("Id"),
 "ApprovedAt" timestamptz NOT NULL DEFAULT clock_timestamp(),
 "RevokedAt" timestamptz,
 "RevokedBy" uuid REFERENCES dbo."Users"("Id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "UX_AutomationActiveCapabilityPolicy" ON dbo."CapabilityPolicies" ("PolicyApprovalId","CategoryId",md5("RequiredService"),md5("RequiredCapability")) WHERE "RevokedAt" IS NULL;
COMMIT;
