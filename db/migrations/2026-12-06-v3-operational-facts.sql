-- V3 operational facts: explicit, audited attestations; no fictional personnel seeds.
BEGIN;
SET LOCAL lock_timeout = '5s';
CREATE TABLE IF NOT EXISTS dbo."V3WorkerQualifications" (
 "UserId" uuid NOT NULL REFERENCES dbo."Users"("Id"),
 "SkillId" uuid NOT NULL REFERENCES dbo."Skills"("Id"),
 "Proficiency" smallint NOT NULL CHECK ("Proficiency" BETWEEN 1 AND 5),
 "EvidenceReference" text NOT NULL CHECK (length(btrim("EvidenceReference")) BETWEEN 1 AND 500),
 "VerifiedBy" uuid NOT NULL REFERENCES dbo."Users"("Id"),
 "VerifiedAt" timestamptz NOT NULL DEFAULT now(),
 "ExpiresAt" timestamptz NOT NULL,
 "RevokedAt" timestamptz,
 PRIMARY KEY ("UserId","SkillId"),
 CHECK ("ExpiresAt" > "VerifiedAt")
);
CREATE TABLE IF NOT EXISTS dbo."V3WorkerAvailability" (
 "Id" bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
 "UserId" uuid NOT NULL REFERENCES dbo."Users"("Id"),
 "AvailableFrom" timestamptz NOT NULL,
 "AvailableUntil" timestamptz NOT NULL,
 "RecordedBy" uuid NOT NULL REFERENCES dbo."Users"("Id"),
 "RecordedAt" timestamptz NOT NULL DEFAULT now(),
 "RevokedAt" timestamptz,
 CHECK ("AvailableUntil" > "AvailableFrom"),
 UNIQUE ("UserId","AvailableFrom","AvailableUntil")
);
CREATE INDEX IF NOT EXISTS "IX_V3WorkerAvailability_User" ON dbo."V3WorkerAvailability" ("UserId","AvailableFrom","AvailableUntil") WHERE "RevokedAt" IS NULL;
-- A bounded readiness window is tied to the particular work-order revision.
CREATE TABLE IF NOT EXISTS dbo."V3DispatchReadiness" (
 "WorkOrderId" uuid PRIMARY KEY REFERENCES dbo."WorkOrders"("Id"),
 "WorkOrderUpdatedAt" timestamptz NOT NULL,
 "MaterialsReady" boolean NOT NULL,
 "EquipmentReady" boolean NOT NULL,
 "AccessReady" boolean NOT NULL,
 "AuthorizationReady" boolean NOT NULL,
 "EvidenceReference" text NOT NULL CHECK (length(btrim("EvidenceReference")) BETWEEN 1 AND 500),
 "VerifiedBy" uuid NOT NULL REFERENCES dbo."Users"("Id"),
 "VerifiedAt" timestamptz NOT NULL DEFAULT now(),
 "ExpiresAt" timestamptz NOT NULL,
 CHECK ("ExpiresAt" > "VerifiedAt")
);
-- External delivery/coordination remains independent of the physical lead.
CREATE TABLE IF NOT EXISTS dbo."V3ExternalCoordination" (
 "WorkOrderId" uuid PRIMARY KEY REFERENCES dbo."WorkOrders"("Id"),
 "ProcurementOutcomeId" uuid NOT NULL REFERENCES dbo."ProcurementOutcomes"("Id"),
 "WorkOrderUpdatedAt" timestamptz NOT NULL,
 "CoordinatorUserId" uuid NOT NULL REFERENCES dbo."Users"("Id"),
 "DeliveryChannel" text NOT NULL CHECK ("DeliveryChannel" IN ('EMAIL','DOCUMENT','DIRECT_COORDINATION')),
 "EvidenceReference" text NOT NULL CHECK (length(btrim("EvidenceReference")) BETWEEN 1 AND 500),
 "VerifiedBy" uuid NOT NULL REFERENCES dbo."Users"("Id"),
 "VerifiedAt" timestamptz NOT NULL DEFAULT now(),
 "ExpiresAt" timestamptz NOT NULL,
 CHECK ("ExpiresAt" > "VerifiedAt")
);
COMMIT;
