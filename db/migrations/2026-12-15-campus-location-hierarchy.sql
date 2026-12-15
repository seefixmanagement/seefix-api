-- Adds the campus/floor hierarchy without replacing FacilityLocations or report IDs.
-- Run with the caller's transaction. The private spatial model is optional.
CREATE TABLE IF NOT EXISTS dbo."Campuses" (
  "Id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "Code" varchar(60) NOT NULL UNIQUE,
  "Name" varchar(200) NOT NULL,
  "IsActive" boolean NOT NULL DEFAULT true,
  "CreatedAt" timestamptz NOT NULL DEFAULT now()
);

INSERT INTO dbo."Campuses" ("Id","Code","Name")
VALUES ('db75f918-828c-4d9c-a8ee-e6a609258860','UCLM','University of Cebu Lapu-Lapu and Mandaue')
ON CONFLICT ("Code") DO NOTHING;

ALTER TABLE dbo."Buildings" ADD COLUMN IF NOT EXISTS "CampusId" uuid;
ALTER TABLE dbo."FacilityLocations" ADD COLUMN IF NOT EXISTS "CampusId" uuid;
ALTER TABLE dbo."FacilityLocations" ADD COLUMN IF NOT EXISTS "BuildingFloorId" uuid;

CREATE UNIQUE INDEX IF NOT EXISTS "UX_Buildings_Id_CampusId" ON dbo."Buildings" ("Id","CampusId");
CREATE TABLE IF NOT EXISTS dbo."BuildingFloors" (
  "Id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "BuildingId" uuid NOT NULL REFERENCES dbo."Buildings"("Id"),
  "Code" varchar(60) NOT NULL,
  "Name" varchar(100) NOT NULL,
  "SortOrder" integer NOT NULL DEFAULT 0,
  "IsActive" boolean NOT NULL DEFAULT true,
  "CreatedAt" timestamptz NOT NULL DEFAULT now(),
  UNIQUE ("BuildingId","Code"),
  UNIQUE ("Id","BuildingId")
);
CREATE UNIQUE INDEX IF NOT EXISTS "UX_BuildingFloors_Name"
  ON dbo."BuildingFloors" ("BuildingId",(lower(btrim("Name"))));

DO $campus$
DECLARE campus_id uuid;
BEGIN
  SELECT "Id" INTO STRICT campus_id FROM dbo."Campuses" WHERE "Code"='UCLM';
  EXECUTE format('ALTER TABLE dbo."Buildings" ALTER COLUMN "CampusId" SET DEFAULT %L::uuid',campus_id);
  EXECUTE format('ALTER TABLE dbo."FacilityLocations" ALTER COLUMN "CampusId" SET DEFAULT %L::uuid',campus_id);

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='FK_Buildings_Campus' AND conrelid='dbo."Buildings"'::regclass) THEN
    ALTER TABLE dbo."Buildings" ADD CONSTRAINT "FK_Buildings_Campus"
      FOREIGN KEY ("CampusId") REFERENCES dbo."Campuses"("Id");
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='FK_FacilityLocations_Campus' AND conrelid='dbo."FacilityLocations"'::regclass) THEN
    ALTER TABLE dbo."FacilityLocations" ADD CONSTRAINT "FK_FacilityLocations_Campus"
      FOREIGN KEY ("CampusId") REFERENCES dbo."Campuses"("Id");
    ALTER TABLE dbo."FacilityLocations" ADD CONSTRAINT "FK_FacilityLocations_BuildingCampus"
      FOREIGN KEY ("BuildingId","CampusId") REFERENCES dbo."Buildings"("Id","CampusId");
    ALTER TABLE dbo."FacilityLocations" ADD CONSTRAINT "FK_FacilityLocations_FloorBuilding"
      FOREIGN KEY ("BuildingFloorId","BuildingId") REFERENCES dbo."BuildingFloors"("Id","BuildingId");
    ALTER TABLE dbo."FacilityLocations" ADD CONSTRAINT "CK_FacilityLocations_FloorRequiresBuilding"
      CHECK ("BuildingFloorId" IS NULL OR "BuildingId" IS NOT NULL);
  END IF;
END
$campus$;

UPDATE dbo."Buildings" b SET "CampusId"=c."Id"
FROM dbo."Campuses" c WHERE c."Code"='UCLM' AND b."CampusId" IS NULL;
UPDATE dbo."FacilityLocations" f SET "CampusId"=b."CampusId"
FROM dbo."Buildings" b WHERE b."Id"=f."BuildingId" AND f."CampusId" IS NULL;

-- Flush existing deferred cache/FK events before altering a populated table.
SET CONSTRAINTS ALL IMMEDIATE;
ALTER TABLE dbo."Buildings" ALTER COLUMN "CampusId" SET NOT NULL;
ALTER TABLE dbo."FacilityLocations" ALTER COLUMN "CampusId" SET NOT NULL;
ALTER TABLE dbo."FacilityLocations" ALTER COLUMN "BuildingId" DROP NOT NULL;
CREATE INDEX IF NOT EXISTS "IX_FacilityLocations_Floor" ON dbo."FacilityLocations" ("BuildingFloorId") WHERE "BuildingFloorId" IS NOT NULL;
CREATE INDEX IF NOT EXISTS "IX_FacilityLocations_Campus" ON dbo."FacilityLocations" ("CampusId") WHERE "BuildingId" IS NULL;

DROP TRIGGER IF EXISTS "CT_Campuses_CacheVersion" ON dbo."Campuses";
CREATE CONSTRAINT TRIGGER "CT_Campuses_CacheVersion"
  AFTER INSERT OR UPDATE OR DELETE ON dbo."Campuses" DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION dbo."BumpCacheDomainVersion"('reference');
DROP TRIGGER IF EXISTS "CT_BuildingFloors_CacheVersion" ON dbo."BuildingFloors";
CREATE CONSTRAINT TRIGGER "CT_BuildingFloors_CacheVersion"
  AFTER INSERT OR UPDATE OR DELETE ON dbo."BuildingFloors" DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION dbo."BumpCacheDomainVersion"('reference');

SET CONSTRAINTS ALL DEFERRED;

-- Read only the deployed, private digital model. The public source contains no room geometry.
WITH src AS (
  SELECT b."Id" AS bid, f->>'i' AS floor_code,f->>'label' AS floor_name,f->>'level' AS floor_order
  FROM dbo."SystemSettings" ss CROSS JOIN LATERAL jsonb_array_elements(ss."Value"->'FLOORS') f
  JOIN dbo."Buildings" b ON b."Code"=CASE f->>'group' WHEN 'BASIC_ED' THEN 'BASIC_EDUCATION' WHEN 'NSA_BUILDING' THEN 'NSA' WHEN 'MARITIME_BUILDING' THEN 'MARITIME' ELSE f->>'group' END
  JOIN dbo."Campuses" campus ON campus."Id"=b."CampusId" AND campus."Code"='UCLM'
  WHERE ss."Key"='campus.spatial.v1' AND ss."Value"->>'version'='1'
)
INSERT INTO dbo."BuildingFloors" ("BuildingId","Code","Name","SortOrder")
SELECT bid,'SPATIAL-'||floor_code,floor_name,((floor_order)::numeric*100)::integer FROM src
ON CONFLICT DO NOTHING;

-- Preserve existing location IDs and old text. Link only exact, unique building/floor labels.
UPDATE dbo."FacilityLocations" fl SET "BuildingFloorId"=bf."Id"
FROM dbo."BuildingFloors" bf
WHERE fl."BuildingFloorId" IS NULL AND bf."BuildingId"=fl."BuildingId"
  AND lower(btrim(fl."Floor"))=lower(btrim(bf."Name"));

WITH src AS (
  SELECT DISTINCT ON (bf."Id", lower(btrim(sp->>'name')))
    bf."Id" AS fid,b."Id" AS bid,b."CampusId" AS cid,bf."Name" AS floor_name,btrim(sp->>'name') AS room
  FROM dbo."SystemSettings" ss CROSS JOIN LATERAL jsonb_array_elements(ss."Value"->'FLOORS') f
  JOIN dbo."Buildings" b ON b."Code"=CASE f->>'group' WHEN 'BASIC_ED' THEN 'BASIC_EDUCATION' WHEN 'NSA_BUILDING' THEN 'NSA' WHEN 'MARITIME_BUILDING' THEN 'MARITIME' ELSE f->>'group' END
  JOIN dbo."BuildingFloors" bf ON bf."BuildingId"=b."Id" AND bf."Code"='SPATIAL-'||(f->>'i')
  JOIN dbo."Campuses" campus ON campus."Id"=b."CampusId" AND campus."Code"='UCLM'
  CROSS JOIN LATERAL jsonb_array_elements(f->'spaces') sp
  WHERE ss."Key"='campus.spatial.v1' AND ss."Value"->>'version'='1'
    AND NULLIF(btrim(sp->>'name'),'') IS NOT NULL
    AND COALESCE(sp->>'uncertain','false') <> 'true'
    AND NOT coalesce(sp->>'kind','')='unlabeled'
    AND btrim(sp->>'name') !~* '(unlabeled|unconfirmed|verify)'
    AND lower(btrim(sp->>'name')) NOT IN ('open ground','open to below','atrium void')
  ORDER BY bf."Id", lower(btrim(sp->>'name')),sp->>'name'
)
INSERT INTO dbo."FacilityLocations" ("Id","CampusId","BuildingId","BuildingFloorId","Floor","RoomOrArea","LocationType","Code")
SELECT overlay(overlay(md5('uclm:indoor:'||fid||':'||lower(room)) placing '4' from 13 for 1) placing 'a' from 17 for 1)::uuid,cid,bid,fid,floor_name,room,'ROOM_OR_AREA','SP-'||md5(fid||':'||lower(room))
FROM src WHERE NOT EXISTS (
  SELECT 1 FROM dbo."FacilityLocations" e
  WHERE e."BuildingId"=src.bid AND lower(btrim(e."RoomOrArea"))=lower(src.room)
    AND (e."BuildingFloorId"=src.fid OR lower(btrim(e."Floor"))=lower(src.floor_name))
)
ON CONFLICT DO NOTHING;

WITH sites AS (
  SELECT c."Id" AS cid, area.key, area.value->>'n' AS room
  FROM dbo."SystemSettings" s CROSS JOIN LATERAL jsonb_each(s."Value"->'CAMPUS') AS area
  JOIN dbo."Campuses" c ON c."Code"='UCLM'
  WHERE s."Key"='campus.spatial.v1' AND s."Value"->>'version'='1' AND area.value->>'zone'='true'
    AND NULLIF(btrim(area.value->>'n'),'') IS NOT NULL
)
INSERT INTO dbo."FacilityLocations" ("Id","CampusId","RoomOrArea","LocationType","Code")
SELECT overlay(overlay(md5('uclm:campus-area:'||key) placing '4' from 13 for 1) placing 'a' from 17 for 1)::uuid,cid,room,'ROOM_OR_AREA','SP-AREA-'||upper(key) FROM sites
ON CONFLICT DO NOTHING;

-- Link a legacy report only if all three labels point to exactly one active location.
-- Existing LocationIds, report text, GPS, statuses, and work-order links are not changed.
WITH candidates AS (
  SELECT r."Id" AS rid, (array_agg(loc."Id"))[1] AS lid
  FROM dbo."Reports" r
  JOIN dbo."Buildings" b ON lower(btrim(r."Building")) IN (lower(btrim(b."Name")),lower(btrim(b."Code")))
  JOIN dbo."FacilityLocations" loc ON loc."BuildingId"=b."Id" AND loc."IsActive"
    AND lower(btrim(loc."RoomOrArea"))=lower(btrim(r."RoomOrArea"))
  JOIN dbo."BuildingFloors" bf ON bf."Id"=loc."BuildingFloorId" AND bf."IsActive"
    AND lower(btrim(bf."Name"))=lower(btrim(r."Floor"))
  WHERE r."LocationId" IS NULL AND NULLIF(btrim(r."Floor"),'') IS NOT NULL
    AND NULLIF(btrim(r."RoomOrArea"),'') IS NOT NULL
  GROUP BY r."Id" HAVING count(*)=1
)
UPDATE dbo."Reports" r SET "LocationId"=c.lid FROM candidates c
WHERE r."Id"=c.rid AND r."LocationId" IS NULL;
