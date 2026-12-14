import { Router } from "express";
import { query,withTransaction } from "../database.js";
import { ApiError } from "../errors.js";
import { requireAuth,requireRoles } from "../middleware/auth.js";
import { decisionSchemaReady,routingDecision,maintenanceDecision,completionDecision,recordRoutingEvidence,revokeCompletionPolicy,recordCompletionSignoff } from "../services/automation-decisions.js";
const router=Router();
// Compatibility for clients deployed before the inspection workflow was retired.
router.get("/reports/:id/inspection",requireAuth,requireRoles("ADMIN","MAINTENANCE_SUPERVISOR","MAINTENANCE_STAFF","WORKER"),(_req,res)=>res.json({inspection:null}));
router.post("/reports/:id/inspection",requireAuth,requireRoles("ADMIN","MAINTENANCE_SUPERVISOR","MAINTENANCE_STAFF","WORKER"),(_req,res)=>res.status(410).json({message:"Separate inspection assignments have been retired."}));
router.use(requireAuth,requireRoles("ADMIN","MAINTENANCE_SUPERVISOR","MAINTENANCE_STAFF"));
const supervisor=requireRoles("ADMIN","MAINTENANCE_SUPERVISOR");
async function requireSchema(c){if(!await decisionSchemaReady(c))throw new ApiError(503,"Automation decision schema is not installed.","AUTOMATION_SCHEMA_NOT_READY");}
router.get("/reports/:id",async(req,res,next)=>{try{
 const proposal=await withTransaction(req.user.id,async c=>{await requireSchema(c);const r=(await c.query(`SELECT r.*,dbo."AutomationRoutingRevision"(r."Id") AS "SourceRevision" FROM dbo."Reports" r WHERE r."Id"=$1`,[req.params.id])).rows[0];if(!r||r.Status!=="PENDING_REVIEW"||r.AgentStatus!=="COMPLETED")return routingDecision(c,req.params.id);const m=(await c.query(`SELECT * FROM dbo."MaintenanceRequests" WHERE "ReportId"=$1`,[r.Id])).rows[0];return maintenanceDecision(c,r,m);});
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
