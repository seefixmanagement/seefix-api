import { Router } from "express";
import { query } from "../database.js";
import { requireAuth } from "../middleware/auth.js";
import { cachedGet } from "../cache/response-cache.js";
import { optionalUuid } from "../utils/materials.js";

const router = Router();
router.use(requireAuth, cachedGet({ domains: ["reference"] }));

router.get("/buildings", async (_req, res, next) => {
  try {
    const result = await query(
      `SELECT
         "Id" AS id,
         "Code" AS code,
         "CampusId" AS "campusId",
         "Name" AS name,
         "IsActive" AS "isActive",
         "Description" AS description,
         "CreatedAt" AS "createdAt",
         "UpdatedAt" AS "updatedAt"
       FROM "dbo"."Buildings"
       WHERE "IsActive"=TRUE
       ORDER BY "Name"`,
    );

    res.json({ items: result.rows });
  } catch (error) {
    next(error);
  }
});

router.get("/campuses", async (_req, res, next) => {
  try {
    const result = await query(`SELECT "Id" AS id,"Code" AS code,"Name" AS name
      FROM "dbo"."Campuses" WHERE "IsActive" ORDER BY "Name"`);
    res.json({ items: result.rows });
  } catch (error) { next(error); }
});

router.get("/building-floors", async (req, res, next) => {
  try {
    const buildingId = optionalUuid(req.query.buildingId, "buildingId");
    const campusId = optionalUuid(req.query.campusId, "campusId");
    const result = await query(
      `SELECT f."Id" AS id, f."BuildingId" AS "buildingId", b."CampusId" AS "campusId",
              f."Code" AS code, f."Name" AS name, f."SortOrder" AS "sortOrder"
         FROM "dbo"."BuildingFloors" f JOIN "dbo"."Buildings" b ON b."Id"=f."BuildingId"
         JOIN "dbo"."Campuses" c ON c."Id"=b."CampusId"
        WHERE f."IsActive" AND b."IsActive" AND c."IsActive"
          AND ($1::uuid IS NULL OR b."Id"=$1) AND ($2::uuid IS NULL OR c."Id"=$2)
        ORDER BY b."Name",f."SortOrder",f."Name"`, [buildingId,campusId],
    );
    res.json({ items: result.rows });
  } catch (error) { next(error); }
});

router.get("/locations", async (req, res, next) => {
  try {
    const buildingId = optionalUuid(req.query.buildingId, "buildingId");
    const floorId = optionalUuid(req.query.floorId, "floorId");
    const campusId = optionalUuid(req.query.campusId, "campusId");

    const result = await query(
      `SELECT
         fl."Id" AS id,
         fl."CampusId" AS "campusId",
         fl."BuildingId" AS "buildingId",
         fl."BuildingFloorId" AS "floorId",
         b."Code" AS "buildingCode",
         b."Name" AS "buildingName",
         COALESCE(bf."Name",fl."Floor") AS floor,
         fl."RoomOrArea" AS "roomOrArea",
         fl."LocationType" AS "locationType",
         fl."Code" AS code,
         fl."Notes" AS notes
       FROM "dbo"."FacilityLocations" fl
       JOIN "dbo"."Campuses" c ON c."Id"=fl."CampusId"
       LEFT JOIN "dbo"."Buildings" b ON b."Id"=fl."BuildingId"
       LEFT JOIN "dbo"."BuildingFloors" bf ON bf."Id"=fl."BuildingFloorId"
       WHERE fl."IsActive" AND c."IsActive"
         AND ((b."IsActive" AND fl."BuildingId" IS NOT NULL) OR ($3::uuid IS NOT NULL AND fl."BuildingId" IS NULL))
         AND (bf."Id" IS NULL OR bf."IsActive")
         AND ($1::uuid IS NULL OR fl."BuildingId"=$1)
         AND ($2::uuid IS NULL OR fl."BuildingFloorId"=$2)
         AND ($3::uuid IS NULL OR fl."CampusId"=$3)
       ORDER BY b."Name" NULLS FIRST,bf."SortOrder",COALESCE(bf."Name",fl."Floor") NULLS FIRST,fl."RoomOrArea"`,
      [buildingId,floorId,campusId],
    );

    res.json({ items: result.rows });
  } catch (error) {
    next(error);
  }
});

// Active categories for Maintenance Review overrides (review validates finalCategory by Name).
router.get("/categories", async (_req, res, next) => {
  try {
    const result = await query(
      `SELECT "Code" AS code,"Name" AS name,"DefaultUrgency" AS "defaultUrgency"
       FROM "dbo"."DamageCategories"
       WHERE "IsActive"=TRUE
       ORDER BY "SortOrder","Name"`,
    );
    res.json({ items: result.rows });
  } catch (error) {
    next(error);
  }
});

export default router;
