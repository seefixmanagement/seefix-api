import { Router } from "express";
import { query, withTransaction } from "../database.js";
import { ApiError } from "../errors.js";
import { requireAuth, requireRoles } from "../middleware/auth.js";

const router=Router();
router.use(requireAuth,requireRoles("ADMIN","MAINTENANCE_SUPERVISOR"));
const fail=(message)=>{throw new ApiError(400,message,"VALIDATION_ERROR");};
const uuid=(v)=>{if(typeof v!=="string"||! /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v))fail("Valid UUID required.");return v;};
const date=(v)=>{if(typeof v!=="string"||! /T.*(?:Z|[+-]\d{2}:\d{2})$/i.test(v)||!Number.isFinite(Date.parse(v)))fail("Timestamp with timezone required.");return new Date(v);};
const evidence=(v)=>{if(typeof v!=="string"||!v.trim()||v.trim().length>500)fail("Evidence reference required (max 500 characters).");return v.trim();};
const bool=(v)=>{if(typeof v!=="boolean")fail("Explicit boolean required.");return v;};
const expires=(v)=>{const d=date(v);if(d<=new Date())fail("Expiry must be in the future.");return d;};
async function worker(c,id){const u=(await c.query(`SELECT "Id" FROM dbo."Users" WHERE "Id"=$1 AND "IsActive" AND "Role" IN ('WORKER','MAINTENANCE_STAFF','MAINTENANCE_SUPERVISOR') FOR UPDATE`,[id])).rows[0];if(!u)fail("Active maintenance user required.");}
async function audit(c,actor,action,type,id,oldData,newData){await c.query(`INSERT INTO dbo."AuditLogs" ("ActorUserId","ActorType","Action","EntityType","EntityId","OldData","NewData") VALUES ($1,'USER',$2,$3,$4,$5::jsonb,$6::jsonb)`,[actor,action,type,id,JSON.stringify(oldData??null),JSON.stringify(newData??null)]);}
async function pending(c,id){const w=(await c.query(`SELECT * FROM dbo."WorkOrders" WHERE "Id"=$1 FOR UPDATE`,[id])).rows[0];if(!w||w.Status!=="PENDING_ASSIGNMENT")throw new ApiError(409,"Pending assignment Work Order required.","INVALID_WORK_ORDER_STATE");return w;}
router.get("/workers/:id",async(req,res,next)=>{try{
  const id=uuid(req.params.id);res.set("Cache-Control","no-store");
  const [skills,availability]=await Promise.all([query(`SELECT * FROM dbo."V3WorkerQualifications" WHERE "UserId"=$1 ORDER BY "SkillId"`,[id]),query(`SELECT * FROM dbo."V3WorkerAvailability" WHERE "UserId"=$1 ORDER BY "AvailableFrom" DESC LIMIT 200`,[id])]);
  res.json({qualifications:skills.rows,availability:availability.rows});
}catch(e){next(e);}});
router.put("/workers/:id/qualifications/:skillId",async(req,res,next)=>{try{
 const id=uuid(req.params.id),skill=uuid(req.params.skillId),b=req.body??{};
 const revoke=b.revoked===true;
 if(!revoke&&(!Number.isInteger(b.proficiency)||b.proficiency<1||b.proficiency>5))fail("Proficiency must be an integer 1–5.");
 const row=await withTransaction(req.user.id,async c=>{await c.query("SELECT pg_advisory_xact_lock(83731006)");
  await worker(c,id);
  const old=(await c.query(`SELECT * FROM dbo."V3WorkerQualifications" WHERE "UserId"=$1 AND "SkillId"=$2`,[id,skill])).rows[0];
  let updated;
  if(revoke){if(!old)fail("Qualification not found.");updated=(await c.query(`UPDATE dbo."V3WorkerQualifications" SET "RevokedAt"=now() WHERE "UserId"=$1 AND "SkillId"=$2 RETURNING *`,[id,skill])).rows[0];}
  else {
   if(!(await c.query(`SELECT 1 FROM dbo."Skills" WHERE "Id"=$1 AND "IsActive"`,[skill])).rowCount)fail("Active skill required.");
   updated=(await c.query(`INSERT INTO dbo."V3WorkerQualifications" ("UserId","SkillId","Proficiency","EvidenceReference","VerifiedBy","ExpiresAt") VALUES ($1,$2,$3,$4,$5,$6)
     ON CONFLICT ("UserId","SkillId") DO UPDATE SET "Proficiency"=EXCLUDED."Proficiency","EvidenceReference"=EXCLUDED."EvidenceReference","VerifiedBy"=EXCLUDED."VerifiedBy","VerifiedAt"=now(),"ExpiresAt"=EXCLUDED."ExpiresAt","RevokedAt"=NULL RETURNING *`,[id,skill,b.proficiency,evidence(b.evidenceReference),req.user.id,expires(b.expiresAt)])).rows[0];
  }
  await audit(c,req.user.id,"V3_WORKER_QUALIFICATION","USER",id,old,updated);return updated;
 });res.json({qualification:row});
}catch(e){next(e);}});
router.post("/workers/:id/availability",async(req,res,next)=>{try{
 const id=uuid(req.params.id),b=req.body??{},from=date(b.availableFrom),until=date(b.availableUntil);
 if(until<=from||until<=new Date()||until-from>31*86400000)fail("Availability must end in the future and span at most 31 days.");
 const row=await withTransaction(req.user.id,async c=>{await c.query("SELECT pg_advisory_xact_lock(83731006)");await worker(c,id);
 const v=(await c.query(`INSERT INTO dbo."V3WorkerAvailability" ("UserId","AvailableFrom","AvailableUntil","RecordedBy") VALUES ($1,$2,$3,$4)
 ON CONFLICT ("UserId","AvailableFrom","AvailableUntil") DO NOTHING RETURNING *`,[id,from,until,req.user.id])).rows[0];
 if(!v)throw new ApiError(409,"Availability window already exists; revoke or create a different window.","CONFLICT");
 await audit(c,req.user.id,"V3_AVAILABILITY_ADD","USER",id,null,v);return v;});res.status(201).json({availability:row});
}catch(e){next(e);}});
router.delete("/workers/:id/availability/:windowId",async(req,res,next)=>{try{
 const id=uuid(req.params.id),windowId=req.params.windowId;if(!/^[1-9]\d{0,17}$/.test(windowId))fail("Valid availability ID required.");
 const row=await withTransaction(req.user.id,async c=>{await c.query("SELECT pg_advisory_xact_lock(83731006)");const old=(await c.query(`SELECT * FROM dbo."V3WorkerAvailability" WHERE "UserId"=$1 AND "Id"=$2 FOR UPDATE`,[id,windowId])).rows[0];if(!old)fail("Availability window not found.");
 const v=(await c.query(`UPDATE dbo."V3WorkerAvailability" SET "RevokedAt"=COALESCE("RevokedAt",now()) WHERE "UserId"=$1 AND "Id"=$2 RETURNING *`,[id,windowId])).rows[0];await audit(c,req.user.id,"V3_AVAILABILITY_REVOKE","USER",id,old,v);return v;});res.json({availability:row});
}catch(e){next(e);}});
router.put("/work-orders/:id/readiness",async(req,res,next)=>{try{
 const id=uuid(req.params.id),b=req.body??{},checks=["materialsReady","equipmentReady","accessReady","authorizationReady"].map(k=>bool(b[k]));
 const row=await withTransaction(req.user.id,async c=>{await c.query("SELECT pg_advisory_xact_lock(83731006)");await pending(c,id);
 const old=(await c.query(`SELECT * FROM dbo."V3DispatchReadiness" WHERE "WorkOrderId"=$1`,[id])).rows[0];
 const v=(await c.query(`INSERT INTO dbo."V3DispatchReadiness" ("WorkOrderId","WorkOrderUpdatedAt","MaterialsReady","EquipmentReady","AccessReady","AuthorizationReady","EvidenceReference","VerifiedBy","ExpiresAt")
 SELECT "Id","UpdatedAt",$2,$3,$4,$5,$6,$7,$8 FROM dbo."WorkOrders" WHERE "Id"=$1
 ON CONFLICT ("WorkOrderId") DO UPDATE SET "WorkOrderUpdatedAt"=EXCLUDED."WorkOrderUpdatedAt","MaterialsReady"=EXCLUDED."MaterialsReady","EquipmentReady"=EXCLUDED."EquipmentReady","AccessReady"=EXCLUDED."AccessReady","AuthorizationReady"=EXCLUDED."AuthorizationReady","EvidenceReference"=EXCLUDED."EvidenceReference","VerifiedBy"=EXCLUDED."VerifiedBy","VerifiedAt"=now(),"ExpiresAt"=EXCLUDED."ExpiresAt" RETURNING *`,[id,...checks,evidence(b.evidenceReference),req.user.id,expires(b.expiresAt)])).rows[0];await audit(c,req.user.id,"V3_DISPATCH_READINESS","WORK_ORDER",id,old,v);return v;});res.json({readiness:row});
}catch(e){next(e);}});
router.put("/work-orders/:id/external-coordination",async(req,res,next)=>{try{
 const id=uuid(req.params.id),b=req.body??{},coordinator=uuid(b.coordinatorUserId);
 if(!["EMAIL","DOCUMENT","DIRECT_COORDINATION"].includes(b.deliveryChannel))fail("Verified delivery channel required.");
 const row=await withTransaction(req.user.id,async c=>{await c.query("SELECT pg_advisory_xact_lock(83731006)");const w=await pending(c,id);
 if(w.RouteType!=="PROCUREMENT"||!w.ProcurementOutcomeId||!["AGENCY","CONTRACTOR","INDIVIDUAL","GROUP"].includes(w.ExecutionType))fail("External Procurement outcome required.");
 await worker(c,coordinator);
 const old=(await c.query(`SELECT * FROM dbo."V3ExternalCoordination" WHERE "WorkOrderId"=$1`,[id])).rows[0];
 const v=(await c.query(`INSERT INTO dbo."V3ExternalCoordination" ("WorkOrderId","ProcurementOutcomeId","WorkOrderUpdatedAt","CoordinatorUserId","DeliveryChannel","EvidenceReference","VerifiedBy","ExpiresAt")
 SELECT "Id","ProcurementOutcomeId","UpdatedAt",$2,$3,$4,$5,$6 FROM dbo."WorkOrders" WHERE "Id"=$1
 ON CONFLICT ("WorkOrderId") DO UPDATE SET "ProcurementOutcomeId"=EXCLUDED."ProcurementOutcomeId","WorkOrderUpdatedAt"=EXCLUDED."WorkOrderUpdatedAt","CoordinatorUserId"=EXCLUDED."CoordinatorUserId","DeliveryChannel"=EXCLUDED."DeliveryChannel","EvidenceReference"=EXCLUDED."EvidenceReference","VerifiedBy"=EXCLUDED."VerifiedBy","VerifiedAt"=now(),"ExpiresAt"=EXCLUDED."ExpiresAt" RETURNING *`,[id,coordinator,b.deliveryChannel,evidence(b.evidenceReference),req.user.id,expires(b.expiresAt)])).rows[0];await audit(c,req.user.id,"V3_EXTERNAL_COORDINATION","WORK_ORDER",id,old,v);return v;});res.json({coordination:row});
}catch(e){next(e);}});
export default router;
