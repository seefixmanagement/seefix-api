-- Additive inspection assignment lifecycle and proposed trade catalog.
-- Never grants a worker a qualification, site access, or repair authorization.
BEGIN;
SET LOCAL lock_timeout='5s';
CREATE TABLE IF NOT EXISTS dbo."InspectionCategorySkills" (
 "CategoryId" uuid PRIMARY KEY REFERENCES dbo."DamageCategories"("Id"),
 "SkillId" uuid NOT NULL REFERENCES dbo."Skills"("Id"),
 "MinimumProficiencyLevel" smallint NOT NULL CHECK ("MinimumProficiencyLevel" BETWEEN 1 AND 5)
);
CREATE TABLE IF NOT EXISTS dbo."InspectionAssignments" (
 "Id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 "ReportId" uuid NOT NULL REFERENCES dbo."Reports"("Id"),
 "AssignedUserId" uuid NOT NULL REFERENCES dbo."Users"("Id"),
 "SourceRevision" text NOT NULL,
 "Status" text NOT NULL DEFAULT 'ASSIGNED' CHECK ("Status" IN ('ASSIGNED','SUBMITTED','CANCELLED')),
 "RequiredSkills" jsonb NOT NULL,
 "PlannedStartAt" timestamptz NOT NULL,
 "PlannedEndAt" timestamptz NOT NULL,
 "CreatedAt" timestamptz NOT NULL DEFAULT now(),
 "AssignedBy" uuid NOT NULL REFERENCES dbo."Users"("Id"),
 "Findings" text,
 "AccessReference" text,
 "FinishedAt" timestamptz,
 "FinishedBy" uuid REFERENCES dbo."Users"("Id"),
 CHECK ("PlannedEndAt">"PlannedStartAt"),
 CHECK (("Status"='ASSIGNED' AND "FinishedAt" IS NULL) OR ("Status"<>'ASSIGNED' AND "FinishedAt" IS NOT NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS "UX_InspectionAssignments_ActiveReport" ON dbo."InspectionAssignments"("ReportId") WHERE "Status"='ASSIGNED';
CREATE UNIQUE INDEX IF NOT EXISTS "UX_InspectionAssignments_ActiveInspector" ON dbo."InspectionAssignments"("AssignedUserId") WHERE "Status"='ASSIGNED';
CREATE INDEX IF NOT EXISTS "IX_InspectionAssignments_Report" ON dbo."InspectionAssignments"("ReportId","CreatedAt" DESC);
INSERT INTO dbo."Skills" ("Code","Name","Description")
SELECT 'INSPECT_'||d."Code",'Inspection: '||d."Name",'Non-invasive condition assessment and coordination only. Qualifications must be independently verified. No repair, hazardous entry or certification authority.'
FROM dbo."DamageCategories" d WHERE d."Code" IN ('ACCESS_SAFETY','ELECTRICAL_FIRE','FIXTURES_EQUIPMENT','OTHER_UNCERTAIN','PLUMBING_WATER','ROADS_GROUNDS','SANITATION_ENVIRONMENTAL','STRUCTURAL_SURFACE')
ON CONFLICT DO NOTHING;
INSERT INTO dbo."InspectionCategorySkills" ("CategoryId","SkillId","MinimumProficiencyLevel")
SELECT d."Id",s."Id",2 FROM dbo."DamageCategories" d JOIN dbo."Skills" s ON s."Code"='INSPECT_'||d."Code" AND s."IsActive"
WHERE d."Code" IN ('ACCESS_SAFETY','ELECTRICAL_FIRE','FIXTURES_EQUIPMENT','OTHER_UNCERTAIN','PLUMBING_WATER','ROADS_GROUNDS','SANITATION_ENVIRONMENTAL','STRUCTURAL_SURFACE')
ON CONFLICT DO NOTHING;
-- Repair trade catalog is distinct from inspection. Keep existing administrator
-- mappings and all review requirements. Do not make safety/uncertain repair automatic.
INSERT INTO dbo."Skills" ("Code","Name","Description")
SELECT v.code,v.name,'Repair trade reference only; independent qualification and repair authorization required.'
FROM (VALUES ('TRADE_PLUMBING','Plumbing repair'),('TRADE_SURFACE','Building surface repair'),('TRADE_ELECTRICAL','Electrical and fire systems'),('TRADE_FIXTURES','Fixture and equipment repair'),('TRADE_GROUNDS','Grounds and walkway maintenance'),('TRADE_ACCESS','Access and hazard assessment'),('TRADE_TRIAGE','Maintenance technical triage'),('TRADE_SANITATION','Sanitation maintenance')) v(code,name)
ON CONFLICT DO NOTHING;
WITH mapping(category,skill,service,capability) AS (VALUES
 ('PLUMBING_WATER','TRADE_PLUMBING','Inspect plumbing and water-system defects','Plumbing repair'),
 ('STRUCTURAL_SURFACE','TRADE_SURFACE','Inspect damaged building surfaces and supports','Building surface repair'),
 ('ELECTRICAL_FIRE','TRADE_ELECTRICAL','Qualified electrical and fire-system inspection','Electrical and fire systems'),
 ('FIXTURES_EQUIPMENT','TRADE_FIXTURES','Inspect and repair authorized fixture defects','Fixture and equipment repair'),
 ('ROADS_GROUNDS','TRADE_GROUNDS','Inspect roads, walkways and grounds','Grounds and walkway maintenance'),
 ('ACCESS_SAFETY','TRADE_ACCESS','Qualified access and hazard assessment','Access and hazard assessment'),
 ('OTHER_UNCERTAIN','TRADE_TRIAGE','Qualified maintenance triage','Maintenance technical triage'),
 ('SANITATION_ENVIRONMENTAL','TRADE_SANITATION','Inspect sanitation and environmental conditions','Sanitation maintenance')
)
INSERT INTO dbo."CategorySkillRequirements" ("CategoryId","SkillId","MinimumProficiencyLevel","IsRequired","IsLeadSkill","Notes")
SELECT d."Id",s."Id",2,true,true,'Baseline trade reference, not a worker qualification or repair authorization.'
FROM mapping m JOIN dbo."DamageCategories" d ON d."Code"=m.category JOIN dbo."Skills" s ON s."Code"=m.skill AND s."IsActive"
WHERE NOT EXISTS (SELECT 1 FROM dbo."CategorySkillRequirements" x WHERE x."CategoryId"=d."Id" AND (x."IsRequired" OR x."IsLeadSkill"))
ON CONFLICT DO NOTHING;
UPDATE dbo."DamageCategories" d SET
 "DefaultRequiredService"=COALESCE(NULLIF(btrim(d."DefaultRequiredService"),''),v.service),
 "DefaultRequiredCapability"=COALESCE(NULLIF(btrim(d."DefaultRequiredCapability"),''),v.capability)
FROM (VALUES ('PLUMBING_WATER','Inspect plumbing and water-system defects','Plumbing repair'),('STRUCTURAL_SURFACE','Inspect damaged building surfaces and supports','Building surface repair'),('ELECTRICAL_FIRE','Qualified electrical and fire-system inspection','Electrical and fire systems'),('FIXTURES_EQUIPMENT','Inspect and repair authorized fixture defects','Fixture and equipment repair'),('ROADS_GROUNDS','Inspect roads, walkways and grounds','Grounds and walkway maintenance'),('ACCESS_SAFETY','Qualified access and hazard assessment','Access and hazard assessment'),('OTHER_UNCERTAIN','Qualified maintenance triage','Maintenance technical triage'),('SANITATION_ENVIRONMENTAL','Inspect sanitation and environmental conditions','Sanitation maintenance')) v(category,service,capability)
WHERE d."Code"=v.category AND (NULLIF(btrim(d."DefaultRequiredService"),'') IS NULL OR NULLIF(btrim(d."DefaultRequiredCapability"),'') IS NULL);
COMMIT;
