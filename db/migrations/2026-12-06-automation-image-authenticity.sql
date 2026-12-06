-- Server-computed image authenticity observations; never seed synthetic PASS records.
BEGIN;
SET LOCAL lock_timeout='5s';
CREATE TABLE IF NOT EXISTS dbo."ImageAuthenticityChecks" (
 "Id" bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
 "UserId" uuid NOT NULL REFERENCES dbo."Users"("Id"),
 "Purpose" text NOT NULL CHECK("Purpose" IN ('report-image','completion-image')),
 "AssetId" text NOT NULL,
 "PublicId" text NOT NULL,
 "AssetVersion" bigint NOT NULL CHECK("AssetVersion">0),
 "Sha256" char(64) NOT NULL CHECK("Sha256" ~ '^[0-9a-f]{64}$'),
 "ProviderVersion" text NOT NULL CHECK(length("ProviderVersion") BETWEEN 1 AND 150),
 "Status" text NOT NULL CHECK("Status" IN ('PASS','SUSPECTED_SYNTHETIC','INCONCLUSIVE','UNAVAILABLE')),
 "Score" numeric CHECK("Score" BETWEEN 0 AND 1),
 "EntityId" uuid,
 "CheckedAt" timestamptz NOT NULL DEFAULT clock_timestamp(),
 "BoundAt" timestamptz,
 CHECK(("EntityId" IS NULL AND "BoundAt" IS NULL) OR ("EntityId" IS NOT NULL AND "BoundAt" IS NOT NULL AND "Status"='PASS'))
);
CREATE INDEX IF NOT EXISTS "IX_ImageAuthenticityChecksEntity" ON dbo."ImageAuthenticityChecks"("Purpose","EntityId") WHERE "EntityId" IS NOT NULL;
CREATE INDEX IF NOT EXISTS "IX_ImageAuthenticityChecksAsset" ON dbo."ImageAuthenticityChecks"("AssetId","AssetVersion","CheckedAt" DESC);
COMMIT;
