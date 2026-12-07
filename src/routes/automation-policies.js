import { Router } from "express";
import { query,withTransaction } from "../database.js";
import { requireAuth,requireRoles } from "../middleware/auth.js";
import { ApiError } from "../errors.js";
import { POLICY } from "../services/automation-policy.js";
import { revokePolicyApproval,revokeCapability,activePolicy } from "../services/automation-policy-governance.js";
const router=Router();
router.use(requireAuth,requireRoles("ADMIN","MAINTENANCE_SUPERVISOR"));
router.get("/",async(_req,res,next)=>{try{
 res.set("Cache-Control","no-store");
 const ready=(await query(`SELECT to_regclass('dbo."PolicyApprovals"') IS NOT NULL AS ready`)).rows[0]?.ready===true;
 if(!ready)return res.json({available:false,draft:POLICY,active:null,approvals:[],capabilities:[],categories:[]});
 const [active,approvals,capabilities,categories]=await Promise.all([activePolicy({query}),
 query(`SELECT "Id"::text,"Version","ApprovalReference","ApprovedBy","ApprovedAt","ExpiresAt","Active","ActivatedAt","RevokedAt" FROM dbo."PolicyApprovals" ORDER BY "Id" DESC LIMIT 100`),
 query(`SELECT p.*,c."Name" AS "CategoryName" FROM dbo."CapabilityPolicies" p JOIN dbo."DamageCategories" c ON c."Id"=p."CategoryId" ORDER BY p."Id" DESC LIMIT 300`),
 query(`SELECT "Id" AS id,"Name" AS name,"DefaultRequiredService" AS service,"DefaultRequiredCapability" AS capability FROM dbo."DamageCategories" WHERE "IsActive" ORDER BY "Name"`)]);
 res.json({available:true,draft:POLICY,active,approvals:approvals.rows,capabilities:capabilities.rows,categories:categories.rows});
}catch(e){next(e);}});
const retired=(_req,_res,next)=>next(new ApiError(410,"Legacy policy authoring is retired. Use routine category settings.","AUTOMATION_POLICY_RETIRED"));
router.post("/approvals",retired);
router.post("/approvals/:id/activate",retired);
router.post("/approvals/:id/revoke",async(req,res,next)=>{try{res.json({approval:await withTransaction(req.user.id,c=>revokePolicyApproval(c,req.user.id,req.params.id))});}catch(e){next(e);}});
router.post("/capabilities",retired);
router.delete("/capabilities/:id",async(req,res,next)=>{try{res.json({capability:await withTransaction(req.user.id,c=>revokeCapability(c,req.user.id,req.params.id))});}catch(e){next(e);}});
export default router;
