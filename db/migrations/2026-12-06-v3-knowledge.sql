-- Advisory knowledge only. Never participates in executable policy predicates.
BEGIN;
SET LOCAL lock_timeout='5s';
CREATE TABLE IF NOT EXISTS dbo."V3KnowledgeDocuments" (
 "Id" bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
 "SourceKey" text NOT NULL CHECK(length("SourceKey") BETWEEN 1 AND 150),
 "Version" text NOT NULL CHECK(length("Version") BETWEEN 1 AND 150),
 "Title" text NOT NULL CHECK(length(btrim("Title")) BETWEEN 1 AND 300),
 "Publisher" text NOT NULL CHECK(length(btrim("Publisher")) BETWEEN 1 AND 300),
 "SourceUrl" text NOT NULL CHECK(length("SourceUrl") BETWEEN 1 AND 1000),
 "RightsReference" text NOT NULL CHECK(length(btrim("RightsReference")) BETWEEN 1 AND 1000),
 "ContentKind" text NOT NULL CHECK("ContentKind" IN ('PUBLIC_SUMMARY','AUTHORIZED_DOCUMENT')),
 "ContentHash" char(64) NOT NULL CHECK("ContentHash" ~ '^[0-9a-f]{64}$'),
 "RecordedBy" uuid NOT NULL REFERENCES dbo."Users"("Id"),
 "RecordedAt" timestamptz NOT NULL DEFAULT clock_timestamp(),
 "RevokedAt" timestamptz,
 UNIQUE("SourceKey","Version")
);
CREATE TABLE IF NOT EXISTS dbo."V3KnowledgeChunks" (
 "DocumentId" bigint NOT NULL REFERENCES dbo."V3KnowledgeDocuments"("Id"),
 "Ordinal" integer NOT NULL CHECK("Ordinal">=0),
 "Body" text NOT NULL CHECK(length(btrim("Body")) BETWEEN 1 AND 1600),
 "SearchVector" tsvector GENERATED ALWAYS AS (to_tsvector('english'::regconfig,"Body")) STORED,
 PRIMARY KEY("DocumentId","Ordinal")
);
CREATE INDEX IF NOT EXISTS "IX_V3KnowledgeChunkSearch" ON dbo."V3KnowledgeChunks" USING gin("SearchVector");
CREATE TABLE IF NOT EXISTS dbo."V3HistoricalKnowledge" (
 "Id" bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
 "WorkOrderId" uuid NOT NULL REFERENCES dbo."WorkOrders"("Id"),
 "SourceRevision" text NOT NULL,
 "Category" text NOT NULL CHECK(length(btrim("Category")) BETWEEN 1 AND 300),
 "Route" text NOT NULL CHECK("Route" IN ('INTERNAL','PROCUREMENT')),
 "Summary" text NOT NULL CHECK(length(btrim("Summary")) BETWEEN 1 AND 1600),
 "EvidenceReference" text NOT NULL CHECK(length(btrim("EvidenceReference")) BETWEEN 1 AND 500),
 "VerifiedBy" uuid NOT NULL REFERENCES dbo."Users"("Id"),
 "VerifiedAt" timestamptz NOT NULL DEFAULT clock_timestamp(),
 "RevokedAt" timestamptz,
 "SearchVector" tsvector GENERATED ALWAYS AS (to_tsvector('english'::regconfig,"Category"||' '||"Summary")) STORED,
 UNIQUE("WorkOrderId","SourceRevision")
);
CREATE INDEX IF NOT EXISTS "IX_V3HistoricalKnowledgeSearch" ON dbo."V3HistoricalKnowledge" USING gin("SearchVector");
COMMIT;
