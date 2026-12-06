import { ApiError } from "../errors.js";
import { POLICY } from "./automation-policy.js";
import {validateVariants,selectCapability} from "./automation-reusable-scope.js";
const fail=(message,code="VALIDATION_ERROR",status=400)=>{throw new ApiError(status,message,code);};
const clean=(v,max,name)=>{if(typeof v!=="string"||!v.trim()||v.trim().length>max)fail(name+" is required and limited to "+max+" characters.");return v.trim();};
const bigint=v=>{if(typeof v!=="string"||!/^[1-9]\d{0,18}$/.test(v)||BigInt(v)>9223372036854775807n)fail("Invalid record ID.");return v;};
const uuid=v=>{if(typeof v!=="string"||!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v))fail("Valid category ID required.");return v;};
async function audit(c,actor,action,metadata){await c.query(`INSERT INTO dbo."AuditLogs" ("ActorUserId","ActorType","Action","EntityType","Metadata") VALUES ($1,'USER',$2,'AUTOMATION',$3::jsonb)`,[actor,action,JSON.stringify(metadata)]);}
async function lock(c,actor){
 await c.query("SELECT pg_advisory_xact_lock(83731006)");
 const user=(await c.query('SELECT "Role","IsActive" FROM dbo."Users" WHERE "Id"=$1 FOR SHARE',[actor])).rows[0];
 if(!user?.IsActive||!["ADMIN","MAINTENANCE_SUPERVISOR"].includes(user.Role))fail("Authorized institutional supervisor or admin required.","FORBIDDEN",403);
}
export async function createPolicyApproval(c,actor,b){
 await lock(c,actor);
 const version=clean(b.version,100,"Version"),reference=clean(b.approvalReference,500,"Approval reference");
 const expires=new Date(b.expiresAt);
 if(typeof b.expiresAt!=="string"||!Number.isFinite(expires.getTime())||expires<=new Date()||expires.getTime()>Date.now()+366*86400000)fail("Approval expiry must be in the next 366 days.");
 if(version!==POLICY.version||b.confirmReviewed!==true)fail("Review and explicitly confirm the released matrix version.");
 // The caller cannot replace a rule, supply a more permissive predicate, or approve a changed database snapshot.
 const row=(await c.query(`INSERT INTO dbo."PolicyApprovals" ("Version","RulesSnapshot","ApprovalReference","ApprovedBy","ExpiresAt")
 SELECT "Version","Rules",$2,$3,$4 FROM dbo."MaintenancePolicyVersions" WHERE "Version"=$1 AND "Rules"=$5::jsonb RETURNING *`,[version,reference,actor,expires,JSON.stringify(POLICY.rules)])).rows[0];
 if(!row)fail("Released matrix does not match the database version.","AUTOMATION_POLICY_MISMATCH",409);
 await audit(c,actor,"AUTOMATION_POLICY_APPROVED",{approvalId:String(row.Id),version,reference,expires});
 return row;
}
export async function activatePolicyApproval(c,actor,id){
 await lock(c,actor);id=bigint(id);
 const row=(await c.query(`SELECT a.* FROM dbo."PolicyApprovals" a JOIN dbo."MaintenancePolicyVersions" p ON p."Version"=a."Version" AND p."Rules"=a."RulesSnapshot"
 JOIN dbo."Users" u ON u."Id"=a."ApprovedBy" AND u."IsActive" AND u."Role" IN ('ADMIN','MAINTENANCE_SUPERVISOR')
 WHERE a."Id"=$1 AND a."RevokedAt" IS NULL AND a."ExpiresAt">clock_timestamp() FOR UPDATE OF a`,[id])).rows[0];
 if(!row||row.Version!==POLICY.version)fail("Approval missing, revoked, expired or changed.","AUTOMATION_POLICY_NOT_APPROVED",409);
 await c.query('UPDATE dbo."PolicyApprovals" SET "Active"=false WHERE "Active" AND "Id"<>$1',[id]);
 const active=(await c.query('UPDATE dbo."PolicyApprovals" SET "Active"=true,"ActivatedAt"=clock_timestamp() WHERE "Id"=$1 RETURNING *',[id])).rows[0];
 // A policy version change must not silently leave execution enabled under old approval.
 const testScope=(await c.query("SELECT EXISTS(SELECT 1 FROM information_schema.columns WHERE table_schema='dbo' AND table_name='AutomationControl' AND column_name='TestExecution') AS ready")).rows[0]?.ready===true;
 await c.query(`UPDATE dbo."AutomationControl" SET ${testScope?'"TestExecution"=NULL, ':''}"Mode"='SHADOW',"InternalDispatchEnabled"=false,"ExternalDispatchEnabled"=false,"RoutingEnabled"=false,"CompletionEnabled"=false,"HybridDispatchEnabled"=false,"Revision"="Revision"+1,"UpdatedAt"=clock_timestamp() WHERE "Id"=1`);
 await audit(c,actor,"AUTOMATION_POLICY_ACTIVATED",{approvalId:id,version:row.Version});
 return active;
}
export async function revokePolicyApproval(c,actor,id){
 await lock(c,actor);id=bigint(id);
 const row=(await c.query('UPDATE dbo."PolicyApprovals" SET "Active"=false,"RevokedAt"=clock_timestamp(),"RevokedBy"=$2 WHERE "Id"=$1 AND "RevokedAt" IS NULL RETURNING *',[id,actor])).rows[0];
 if(!row)fail("Approval missing or already revoked.","AUTOMATION_POLICY_NOT_APPROVED",409);
 const testScope=(await c.query("SELECT EXISTS(SELECT 1 FROM information_schema.columns WHERE table_schema='dbo' AND table_name='AutomationControl' AND column_name='TestExecution') AS ready")).rows[0]?.ready===true;
 await c.query(`UPDATE dbo."AutomationControl" SET ${testScope?'"TestExecution"=NULL, ':''}"Mode"='SHADOW',"InternalDispatchEnabled"=false,"ExternalDispatchEnabled"=false,"RoutingEnabled"=false,"CompletionEnabled"=false,"HybridDispatchEnabled"=false,"Revision"="Revision"+1,"UpdatedAt"=clock_timestamp() WHERE "Id"=1`);
 await audit(c,actor,"AUTOMATION_POLICY_REVOKED",{approvalId:id});
 return row;
}
export async function activePolicy(c){
 return (await c.query(`SELECT a.* FROM dbo."PolicyApprovals" a JOIN dbo."MaintenancePolicyVersions" p ON p."Version"=a."Version" AND p."Rules"=a."RulesSnapshot"
 JOIN dbo."Users" u ON u."Id"=a."ApprovedBy" AND u."IsActive" AND u."Role" IN ('ADMIN','MAINTENANCE_SUPERVISOR')
 WHERE a."Active" AND a."RevokedAt" IS NULL AND a."ExpiresAt">clock_timestamp() AND a."Version"=$1 AND a."RulesSnapshot"=$2::jsonb`,[POLICY.version,JSON.stringify(POLICY.rules)])).rows[0]??null;
}
export async function createCapability(c,actor,b){
 await lock(c,actor);
 const approval=await activePolicy(c);
 if(!approval)fail("Activate an approved matrix before adding operational capability policies.","AUTOMATION_POLICY_NOT_APPROVED",409);
 const categoryId=uuid(b.categoryId),defect=clean(b.defectCode,100,"Defect code"),service=clean(b.requiredService,1000,"Required service"),capability=clean(b.requiredCapability,1000,"Required capability");
 const route=b.route;if(!["INTERNAL","PROCUREMENT"].includes(route))fail("Approved route must be INTERNAL or PROCUREMENT.");
 const reference=clean(b.scopeReference,500,"Institutional scope reference"),conditions=clean(b.scopeConditions,2000,"Scope conditions");
 const exactScope=b.exactScopeOfWork==null?null:clean(b.exactScopeOfWork,10000,"Exact approved scope of work");
 let variants;try{variants=validateVariants(b.scopeVariants);}catch(e){fail(e.message);}
 if(variants.length&&b.confirmReviewedVariants!==true)fail("Explicit review of every exact scope variant is required.");
 const category=(await c.query('SELECT "Id" FROM dbo."DamageCategories" WHERE "Id"=$1 AND "IsActive" FOR SHARE',[categoryId])).rows[0];
 if(!category)fail("Active category required.");
 const skills=(await c.query(`SELECT cs."SkillId",cs."MinimumProficiencyLevel",cs."IsRequired",cs."IsLeadSkill" FROM dbo."CategorySkillRequirements" cs JOIN dbo."Skills" s ON s."Id"=cs."SkillId" AND s."IsActive" WHERE cs."CategoryId"=$1 ORDER BY cs."SkillId"`,[categoryId])).rows;
 if(route==="INTERNAL"&&(!skills.some(s=>s.IsLeadSkill===true)||skills.some(s=>(s.IsRequired||s.IsLeadSkill)&&(!Number.isInteger(Number(s.MinimumProficiencyLevel))||Number(s.MinimumProficiencyLevel)<1||Number(s.MinimumProficiencyLevel)>5))))fail("Internal scope requires current category lead and required skill proficiency definitions.");
 const values=[approval.Id,categoryId,defect,service,capability,route,reference,conditions,JSON.stringify(skills),actor,exactScope];
 const hasVariants=(await c.query("SELECT EXISTS(SELECT 1 FROM information_schema.columns WHERE table_schema='dbo' AND table_name='CapabilityPolicies' AND column_name='ScopeVariants') AS ready")).rows[0]?.ready===true;
 if(variants.length&&!hasVariants)fail("Reusable scope migration required.","AUTOMATION_SCHEMA_NOT_READY",503);
 const row=(await c.query(`INSERT INTO dbo."CapabilityPolicies" ("PolicyApprovalId","CategoryId","DefectCode","RequiredService","RequiredCapability","Route","ScopeReference","ScopeConditions","SkillsSnapshot","ApprovedBy","ExactScopeOfWork"${hasVariants?', "ScopeVariants"':''})
 VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,$10,$11${hasVariants?',$12::jsonb':''}) ON CONFLICT DO NOTHING RETURNING *`,hasVariants?[...values,JSON.stringify(variants)]:values)).rows[0];
 if(!row)fail("Matching active capability policy already exists. Revoke it before replacing.","AUTOMATION_CAPABILITY_CONFLICT",409);
 await audit(c,actor,"AUTOMATION_CAPABILITY_APPROVED",{id:String(row.Id),approvalId:String(approval.Id),categoryId,route});
 await c.query('UPDATE dbo."AutomationControl" SET "Revision"="Revision"+1 WHERE "Id"=1');
 return row;
}
export async function revokeCapability(c,actor,id){
 await lock(c,actor);id=bigint(id);
 const row=(await c.query('UPDATE dbo."CapabilityPolicies" SET "RevokedAt"=clock_timestamp(),"RevokedBy"=$2 WHERE "Id"=$1 AND "RevokedAt" IS NULL RETURNING *',[id,actor])).rows[0];
 if(!row)fail("Capability missing or revoked.","AUTOMATION_CAPABILITY_CONFLICT",409);
 await audit(c,actor,"AUTOMATION_CAPABILITY_REVOKED",{id});
 await c.query('UPDATE dbo."AutomationControl" SET "Revision"="Revision"+1 WHERE "Id"=1');
 return row;
}
// Exact scoped retrieval. Free-form model text alone never authorizes new scope.
export async function retrieveCapability(c,{category,requiredService,requiredCapability,scopeOfWork}){
 const approval=await activePolicy(c);if(!approval)return null;
 const rows=(await c.query(`SELECT cp.* FROM dbo."CapabilityPolicies" cp JOIN dbo."DamageCategories" cat ON cat."Id"=cp."CategoryId" AND cat."IsActive"
 JOIN dbo."Users" u ON u."Id"=cp."ApprovedBy" AND u."IsActive" AND u."Role" IN ('ADMIN','MAINTENANCE_SUPERVISOR')
 WHERE cp."PolicyApprovalId"=$1 AND cp."RevokedAt" IS NULL AND cat."Name"=$2 AND ((cp."RequiredService"=$3 AND cp."RequiredCapability"=$4) OR COALESCE(to_jsonb(cp)->'ScopeVariants','[]'::jsonb) @> jsonb_build_array(jsonb_build_object('requiredService',$3::text,'requiredCapability',$4::text,'scopeOfWork',$5::text)))
 AND cp."SkillsSnapshot"=COALESCE((SELECT jsonb_agg(jsonb_build_object('SkillId',cs."SkillId",'MinimumProficiencyLevel',cs."MinimumProficiencyLevel",'IsRequired',cs."IsRequired",'IsLeadSkill',cs."IsLeadSkill") ORDER BY cs."SkillId")
 FROM dbo."CategorySkillRequirements" cs JOIN dbo."Skills" s ON s."Id"=cs."SkillId" AND s."IsActive" WHERE cs."CategoryId"=cp."CategoryId"),'[]'::jsonb)`,[approval.Id,category,requiredService,requiredCapability,scopeOfWork??null])).rows;
 const selected=selectCapability(rows,{requiredService,requiredCapability,scopeOfWork});
 return selected?{approval,capability:selected}:null;
}
