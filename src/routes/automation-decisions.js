import { Router } from "express";
import { query,withTransaction } from "../database.js";
import { ApiError } from "../errors.js";
import { requireAuth,requireRoles } from "../middleware/auth.js";
import { decisionSchemaReady,routingDecision,completionDecision,recordRoutingEvidence,revokeCompletionPolicy,recordCompletionSignoff } from "../services/automation-decisions.js";
import { inspectionForReport,finishInspection } from "../services/qualified-inspection.js";
const router=Router();
const inspectionRoles=requireRoles("ADMIN","MAINTENANCE_SUPERVISOR","MAINTENANCE_STAFF","WORKER");
const validInspectionId=v=>typeof v==="string"&&/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(v);
router.get("/reports/:id/inspection",requireAuth,inspectionRoles,async(req,res,next)=>{try{
 if(!validInspectionId(req.params.id))throw new ApiError(400,"Valid report ID required.","VALIDATION_ERROR");
 const inspection=await withTransaction(req.user.id,c=>inspectionForReport(c,req.params.id,req.user));
 res.set("Cache-Control","no-store");res.json({inspection});
}catch(e){next(e);}});
router.post("/reports/:id/inspection",requireAuth,inspectionRoles,async(req,res,next)=>{try{
 if(!validInspectionId(req.params.id)||!validInspectionId(req.body?.inspectionId))throw new ApiError(400,"Valid report and inspection IDs required.","VALIDATION_ERROR");
 const inspection=await withTransaction(req.user.id,c=>finishInspection(c,req.params.id,req.user,req.body));
 res.json({inspection});
}catch(e){next(e);}});
router.use(requireAuth,requireRoles("ADMIN","MAINTENANCE_SUPERVISOR","MAINTENANCE_STAFF"));
const supervisor=requireRoles("ADMIN","MAINTENANCE_SUPERVISOR");
async function requireSchema(c){if(!await decisionSchemaReady(c))throw new ApiError(503,"Automation decision schema is not installed.","AUTOMATION_SCHEMA_NOT_READY");}
router.get("/reports/:id",async(req,res,next)=>{try{
 const proposal=await withTransaction(req.user.id,async c=>{await requireSchema(c);return routingDecision(c,req.params.id);});
 res.set("Cache-Control","no-store");res.json({proposal});
}catch(e){next(e);}});
router.put("/reports/:id/evidence",supervisor,async(req,res,next)=>{try{
 const evidence=await withTransaction(req.user.id,async c=>{await requireSchema(c);return recordRoutingEvidence(c,req.user.id,req.params.id,req.body??{});});
 res.json({evidence});
}catch(e){next(e);}});
router.get("/work-orders/:id",async(req,res,next)=>{try{
 const proposal=await withTransaction(req.user.id,async c=>{await requireSchema(c);return completionDecision(c,req.params.id);});
 const inspectors=(await query(`SELECT "Id" AS id,"FullName" AS name FROM dbo."Users" WHERE "IsActive" AND "Role" IN ('WORKER','MAINTENANCE_STAFF','MAINTENANCE_SUPERVISOR') ORDER BY "FullName","Id"`)).rows;
 res.set("Cache-Control","no-store");res.json({proposal,inspectors});
}catch(e){next(e);}});
router.put("/work-orders/:id/signoff",supervisor,async(req,res,next)=>{try{
 const signoff=await withTransaction(req.user.id,async c=>{await requireSchema(c);return recordCompletionSignoff(c,req.user.id,req.params.id,req.body??{});});
 res.json({signoff});
}catch(e){next(e);}});
router.get("/completion-policies",supervisor,async(_req,res,next)=>{try{
 await requireSchema({query});
 const items=(await query(`SELECT p.*,c."DefectCode",c."RequiredService" FROM dbo."CompletionPolicies" p JOIN dbo."CapabilityPolicies" c ON c."Id"=p."CapabilityPolicyId" ORDER BY p."Id" DESC LIMIT 300`)).rows;
 res.set("Cache-Control","no-store");res.json({items});
}catch(e){next(e);}});
router.post("/completion-policies",supervisor,(_req,_res,next)=>next(new ApiError(410,"Legacy completion policy authoring is retired. Completion remains under human review.","AUTOMATION_POLICY_RETIRED")));
router.delete("/completion-policies/:id",supervisor,async(req,res,next)=>{try{
 const policy=await withTransaction(req.user.id,async c=>{await requireSchema(c);return revokeCompletionPolicy(c,req.user.id,req.params.id);});
 res.json({policy});
}catch(e){next(e);}});
export default router;
