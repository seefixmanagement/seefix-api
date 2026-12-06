-- Advisory knowledge only. Never participates in executable policy predicates.
BEGIN;
SET LOCAL lock_timeout='5s';
CREATE TABLE IF NOT EXISTS dbo."AutomationKnowledgeDocuments" (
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
CREATE TABLE IF NOT EXISTS dbo."AutomationKnowledgeChunks" (
 "DocumentId" bigint NOT NULL REFERENCES dbo."AutomationKnowledgeDocuments"("Id"),
 "Ordinal" integer NOT NULL CHECK("Ordinal">=0),
 "Body" text NOT NULL CHECK(length(btrim("Body")) BETWEEN 1 AND 1600),
 "SearchVector" tsvector GENERATED ALWAYS AS (to_tsvector('english'::regconfig,"Body")) STORED,
 PRIMARY KEY("DocumentId","Ordinal")
);
CREATE INDEX IF NOT EXISTS "IX_AutomationKnowledgeChunkSearch" ON dbo."AutomationKnowledgeChunks" USING gin("SearchVector");
CREATE TABLE IF NOT EXISTS dbo."AutomationHistoricalKnowledge" (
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
CREATE INDEX IF NOT EXISTS "IX_AutomationHistoricalKnowledgeSearch" ON dbo."AutomationHistoricalKnowledge" USING gin("SearchVector");
CREATE OR REPLACE FUNCTION dbo."AutomationPublicKnowledgeReferences"(search_text text)
RETURNS jsonb LANGUAGE sql STABLE AS $fn$
-- Advisory public summaries only. Never feed untrusted retrieved text into the
-- assessment prompt, priority policy, capability approval or safety gates.
WITH terms AS (
 SELECT DISTINCT plainto_tsquery('english', word) AS q
 FROM regexp_split_to_table(left(search_text, 240), '[^[:alnum:]]+') AS word
 WHERE length(word)>=4
 LIMIT 16
), matches AS (
 SELECT k."DocumentId", k."Ordinal", sum(ts_rank_cd(k."SearchVector",t.q)) AS rank
 FROM terms t JOIN dbo."AutomationKnowledgeChunks" k ON k."SearchVector" @@ t.q
 JOIN dbo."AutomationKnowledgeDocuments" d ON d."Id"=k."DocumentId"
 WHERE d."RevokedAt" IS NULL AND d."ContentKind"='PUBLIC_SUMMARY'
 GROUP BY k."DocumentId",k."Ordinal" ORDER BY rank DESC,k."DocumentId",k."Ordinal" LIMIT 3
)
SELECT COALESCE(jsonb_agg(jsonb_build_object('source_id',d."SourceKey",'version',d."Version",
 'title',d."Title",'publisher',d."Publisher",'url',d."SourceUrl",'ordinal',m."Ordinal",
 'advisory_only',true) ORDER BY m.rank DESC,m."DocumentId",m."Ordinal"),'[]'::jsonb)
FROM matches m JOIN dbo."AutomationKnowledgeDocuments" d ON d."Id"=m."DocumentId";

$fn$;
CREATE OR REPLACE FUNCTION dbo."AutomationVerifiedHistoricalReferenceCount"(category_name text)
RETURNS integer LANGUAGE sql STABLE AS $fn$
-- Advisory aggregate only. No case summary, identity or operational authority.
SELECT count(*)::integer FROM (
 SELECT h."Id" FROM dbo."AutomationHistoricalKnowledge" h
 JOIN dbo."WorkOrders" w ON w."Id"=h."WorkOrderId" AND w."Status"='COMPLETED'
 JOIN dbo."Reports" r ON r."Id"=w."ReportId" AND r."Status"='RESOLVED'
 JOIN dbo."Users" u ON u."Id"=h."VerifiedBy" AND u."IsActive" AND u."Role" IN ('ADMIN','MAINTENANCE_SUPERVISOR')
 WHERE h."RevokedAt" IS NULL AND h."Category"=category_name
 AND h."SourceRevision"=dbo."AutomationCompletionRevision"(w."Id")
 LIMIT 100
) eligible;
$fn$;
COMMIT;
