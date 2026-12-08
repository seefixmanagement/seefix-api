import { runSafetyOnce,operationalSchemaReady,evidenceReviewQueue,recordEvidenceReview } from "../services/automation-observability.js";
import { createHash,timingSafeEqual,randomUUID } from "node:crypto";
import { Router } from "express";
import { query,withTransaction } from "../database.js";
import { ApiError } from "../errors.js";
import { requireAuth,requireRoles } from "../middleware/auth.js";
import { SIMPLE_ROUTINE_CONTROL,SIMPLE_CONTROL_EXPIRY,visibleMode } from "../services/automation-simple-control.js";
import { activePolicy } from "../services/automation-policy-governance.js";
import { executeWorkflowJob } from "../services/automation-workflow-execution.js";
import {validateTestGrant,isTestReport,testReportIdentity} from "../services/automation-test-scope.js";
const router=Router();
const digest=v=>createHash("sha256").update(v).digest();
export function executionEnabled(env=process.env){return env.AUTOMATION_EXECUTION_ENABLED==="on"&&typeof env.AUTOMATION_EXECUTION_KEY==="string"&&env.AUTOMATION_EXECUTION_KEY.length>=32;}
export function authorizedMachine(key,env=process.env){return executionEnabled(env)&&typeof key==="string"&&timingSafeEqual(digest(key),digest(env.AUTOMATION_EXECUTION_KEY));}
router.post("/execute",async(req,res,next)=>{try{
 if(!authorizedMachine(req.get("x-seefix-automation-key")))throw new ApiError(403,"Workflow execution unavailable.","AUTOMATION_EXECUTION_FORBIDDEN");
 const {jobId,owner,attempt}=req.body??{};
 if(typeof jobId!=="string"||!/^[1-9]\d{0,18}$/.test(jobId)||BigInt(jobId)>9223372036854775807n||typeof owner!=="string"||!/^automation-worker-[0-9a-f-]{36}$/.test(owner)||!Number.isInteger(attempt)||attempt<1||attempt>10)throw new ApiError(400,"Invalid job lease.","VALIDATION_ERROR");
 res.json(await executeWorkflowJob({jobId,owner,attempt}));
}catch(e){next(e);}});
router.post("/safety",async(req,res,next)=>{try{
 if(!authorizedMachine(req.get("x-seefix-automation-key")))throw new ApiError(403,"Safety workflow unavailable.","AUTOMATION_EXECUTION_FORBIDDEN");
 res.json(await withTransaction(null,runSafetyOnce));
}catch(e){next(e);}});
router.use(requireAuth,requireRoles("ADMIN","MAINTENANCE_SUPERVISOR"));
router.get("/evidence-reviews",async(_req,res,next)=>{try{
 if(!await operationalSchemaReady({query}))return res.json({available:false,items:[]});
 res.set("Cache-Control","no-store");res.json({available:true,items:await evidenceReviewQueue()});
}catch(e){next(e);}});
router.post("/evidence-reviews/:id",async(req,res,next)=>{try{
 res.status(201).json({review:await withTransaction(req.user.id,c=>recordEvidenceReview(c,req.user.id,req.params.id,req.body??{}))});
}catch(e){next(e);}});
// Optional pre-repair inspection is off unless an authorized operator enables it.
router.get("/inspection-setting",async(_req,res,next)=>{try{
 res.set("Cache-Control","no-store");
 const r=await query(`SELECT "Value" FROM dbo."SystemSettings" WHERE "Key"='AutomaticQualifiedInspectionEnabled'`);
 res.json({enabled:r.rows[0]?.Value===true});
}catch(e){next(e);}});
router.put("/inspection-setting",async(req,res,next)=>{try{
 const b=req.body??{};
 if(Object.keys(b).length!==1||typeof b.enabled!=="boolean")throw new ApiError(400,"Explicit inspection setting required.","VALIDATION_ERROR");
 const result=await withTransaction(req.user.id,async c=>{
  await c.query("SELECT pg_advisory_xact_lock(83731006)");
  const actor=(await c.query('SELECT "Role","IsActive" FROM dbo."Users" WHERE "Id"=$1 FOR SHARE',[req.user.id])).rows[0];
  if(!actor?.IsActive||!["ADMIN","MAINTENANCE_SUPERVISOR"].includes(actor.Role))throw new ApiError(403,"Authorized maintenance operator required.","FORBIDDEN");
  const old=(await c.query(`SELECT "Value" FROM dbo."SystemSettings" WHERE "Key"='AutomaticQualifiedInspectionEnabled' FOR UPDATE`)).rows[0]?.Value===true;
  if(old!==b.enabled){
   await c.query(`INSERT INTO dbo."SystemSettings" ("Key","Value","Description","UpdatedBy") VALUES ('AutomaticQualifiedInspectionEnabled',$1::jsonb,'Optional separate automatic inspection assignments; default false',$2) ON CONFLICT ("Key") DO UPDATE SET "Value"=EXCLUDED."Value","UpdatedBy"=EXCLUDED."UpdatedBy","UpdatedAt"=now()`,[JSON.stringify(b.enabled),req.user.id]);
   await c.query(`UPDATE dbo."AutomationControl" SET "Revision"="Revision"+1,"UpdatedAt"=clock_timestamp() WHERE "Id"=1`);
   await c.query(`INSERT INTO dbo."AuditLogs" ("ActorUserId","ActorType","Action","EntityType","OldData","NewData") VALUES ($1,'USER','AUTOMATION_INSPECTION_SETTING','AUTOMATION',$2::jsonb,$3::jsonb)`,[req.user.id,JSON.stringify({enabled:old}),JSON.stringify({enabled:b.enabled})]);
  }
  return {enabled:b.enabled};
 });res.json(result);
}catch(e){next(e);}});
router.get("/control",async(_req,res,next)=>{try{
 res.set("Cache-Control","no-store");
 const r=await query('SELECT * FROM dbo."AutomationControl" WHERE "Id"=1');
 res.json({control:r.rows[0],automationMode:visibleMode(r.rows[0]),machineExecutionAvailable:executionEnabled()});
}catch(e){next(e);}});
router.put("/control",async(req,res,next)=>{try{
 const b=req.body??{};
 if(b.mode==="AUTOMATIC"||(b.mode==="MANUAL"&&Object.keys(b).length===1)){
  if(Object.keys(b).length!==1)throw new ApiError(400,"Simple mode accepts only the mode field.","VALIDATION_ERROR");
  const automatic=b.mode==="AUTOMATIC";
  if(automatic&&!executionEnabled())throw new ApiError(409,"Machine execution is not configured.","AUTOMATION_EXECUTION_FORBIDDEN");
  const control=await withTransaction(req.user.id,async c=>{
   await c.query("SELECT pg_advisory_xact_lock(83731006)");
   const actor=(await c.query('SELECT "Role","IsActive" FROM dbo."Users" WHERE "Id"=$1 FOR SHARE',[req.user.id])).rows[0];
   if(!actor?.IsActive||!["ADMIN","MAINTENANCE_SUPERVISOR"].includes(actor.Role))throw new ApiError(403,"Authorized maintenance operator required.","FORBIDDEN");
   const previous=(await c.query('SELECT * FROM dbo."AutomationControl" WHERE "Id"=1 FOR UPDATE')).rows[0];
   if(!previous||!Object.hasOwn(previous,"TestExecution"))throw new ApiError(503,"Automation schema not ready.","AUTOMATION_SCHEMA_NOT_READY");
   if(automatic&&previous.TestExecution!=null)throw new ApiError(409,"Clear the scoped test grant first.","AUTOMATION_TEST_SCOPE_CONFLICT");
   const current=(await c.query(`UPDATE dbo."AutomationControl" SET "Mode"=$1,"RoutingEnabled"=$2,"InternalDispatchEnabled"=$2,"ExternalDispatchEnabled"=false,"HybridDispatchEnabled"=false,"CompletionEnabled"=false,"ApprovalReference"=$3,"ApprovedBy"=$4,"ExpiresAt"=$5,"TestExecution"=NULL,"Revision"="Revision"+1,"UpdatedAt"=clock_timestamp() WHERE "Id"=1 RETURNING *`,[automatic?"AUTONOMOUS":"MANUAL",automatic,automatic?SIMPLE_ROUTINE_CONTROL:null,automatic?req.user.id:null,automatic?SIMPLE_CONTROL_EXPIRY:null])).rows[0];
   await c.query(`INSERT INTO dbo."AuditLogs" ("ActorUserId","ActorType","Action","EntityType","OldData","NewData") VALUES ($1,'USER','AUTOMATION_AUTOMATION_CONTROL','AUTOMATION',$2::jsonb,$3::jsonb)`,[req.user.id,JSON.stringify(previous),JSON.stringify(current)]);
   return current;
  });return res.json({control,automationMode:visibleMode(control),machineExecutionAvailable:executionEnabled()});
 }
 const mode=b.mode;
 if(!["MANUAL","SHADOW","ASSISTED","AUTONOMOUS"].includes(mode)||typeof b.internalDispatchEnabled!=="boolean")throw new ApiError(400,"Explicit mode and dispatch setting required.","VALIDATION_ERROR");
 const external=b.externalDispatchEnabled??false;
 if(typeof external!=="boolean")throw new ApiError(400,"Explicit external dispatch setting required.","VALIDATION_ERROR");
 const routing=b.routingEnabled??false,completion=b.completionEnabled??false;
 if(typeof routing!=="boolean"||typeof completion!=="boolean")throw new ApiError(400,"Explicit routing and completion settings required.","VALIDATION_ERROR");
 const hybrid=b.hybridDispatchEnabled??false;if(typeof hybrid!=="boolean")throw new ApiError(400,"Explicit hybrid dispatch setting required.","VALIDATION_ERROR");
 const enabled=b.internalDispatchEnabled||external||routing||completion||hybrid;
 let testGrant=null;
 const clearId=b.clearTestGrantId;
 if(clearId!==undefined&&(typeof clearId!=="string"||!/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(clearId)||mode!=="SHADOW"||enabled||b.testExecution!=null))throw new ApiError(400,"Invalid conditional test grant clearance.","VALIDATION_ERROR");
 if(b.testExecution!=null){
  if(mode!=="SHADOW"||enabled||req.user.role!=="ADMIN"||!executionEnabled())throw new ApiError(400,"Scoped regression requires an Admin, SHADOW mode, all global paths off and machine configuration.","AUTOMATION_APPROVAL_REQUIRED");
  try{testGrant=validateTestGrant(b.testExecution);}catch(e){throw new ApiError(400,e.message,"VALIDATION_ERROR");}
 }
 if(enabled||mode==="AUTONOMOUS")throw new ApiError(400,"Legacy global automation is retired. Use AUTOMATIC or MANUAL.","AUTOMATION_MODE_RETIRED");
 const reference=null,expiry=null;
 const control=await withTransaction(req.user.id,async c=>{
  await c.query("SELECT pg_advisory_xact_lock(83731006)");
  const previous=(await c.query('SELECT * FROM dbo."AutomationControl" WHERE "Id"=1 FOR UPDATE')).rows[0];
  const hasTestScope=Object.hasOwn(previous??{},"TestExecution");
  if(clearId!==undefined&&(!hasTestScope||previous.TestExecution?.grantId!==clearId.toLowerCase()))throw new ApiError(409,"Regression grant changed; no control modification made.","AUTOMATION_TEST_SCOPE_CONFLICT");
  if(testGrant){
   if(previous.Mode!=="SHADOW"||previous.TestExecution!=null||["RoutingEnabled","InternalDispatchEnabled","ExternalDispatchEnabled","HybridDispatchEnabled","CompletionEnabled"].some(k=>previous[k]!==false))throw new ApiError(409,"Existing automation or test grant must be paused before a new regression grant.","AUTOMATION_TEST_SCOPE_CONFLICT");
   if(!hasTestScope)throw new ApiError(503,"Scoped regression migration required.","AUTOMATION_SCHEMA_NOT_READY");
   const actor=(await c.query('SELECT "Role","IsActive","Email" FROM dbo."Users" WHERE "Id"=$1 FOR SHARE',[req.user.id])).rows[0];
   const policy=await activePolicy(c);
   if(!actor?.IsActive||actor.Role!=="ADMIN"||String(actor.Email).toLowerCase()!=="admin.test@seefix.local"||!policy||policy.ApprovalReference!==testGrant.approvalReference||Date.parse(policy.ExpiresAt)<Date.parse(testGrant.expiresAt))throw new ApiError(409,"Exact reviewed regression-only matrix and local test Admin required.","AUTOMATION_POLICY_NOT_APPROVED");
   for(const id of [...testGrant.reportIds].sort())if(!isTestReport(await testReportIdentity(c,id)))throw new ApiError(409,"Only run-marked reports from dedicated regression accounts may be included.","AUTOMATION_TEST_SCOPE_INVALID");
   testGrant={...testGrant,grantId:testGrant.grantId??randomUUID(),approvalId:String(policy.Id),approvedBy:req.user.id};
  }
  const current=(await c.query(`UPDATE dbo."AutomationControl" SET "Mode"=$1,"InternalDispatchEnabled"=$2,"ExternalDispatchEnabled"=$6,"RoutingEnabled"=$7,"CompletionEnabled"=$8,"HybridDispatchEnabled"=$9,"ApprovalReference"=$3,
   "ApprovedBy"=$4,"ExpiresAt"=$5,"Revision"="Revision"+1,"UpdatedAt"=clock_timestamp() ${hasTestScope?', "TestExecution"=$10::jsonb':''} WHERE "Id"=1 RETURNING *`,[mode,b.internalDispatchEnabled,reference,enabled?req.user.id:null,expiry,external,routing,completion,hybrid,...(hasTestScope?[testGrant?JSON.stringify(testGrant):null]:[])])).rows[0];
  await c.query(`INSERT INTO dbo."AuditLogs" ("ActorUserId","ActorType","Action","EntityType","OldData","NewData") VALUES ($1,'USER','AUTOMATION_AUTOMATION_CONTROL','AUTOMATION',$2::jsonb,$3::jsonb)`,[req.user.id,JSON.stringify(previous),JSON.stringify(current)]);
  return current;
 });res.json({control,automationMode:visibleMode(control),machineExecutionAvailable:executionEnabled()});
}catch(e){next(e);}});
router.get("/jobs",async(_req,res,next)=>{try{
 res.set("Cache-Control","no-store");
 const inspectionReady=(await query(`SELECT to_regclass('dbo."InspectionAssignments"') IS NOT NULL AS ready`)).rows[0]?.ready===true;
 // Presentation only: an existing, current inspection is work in progress,
 // not an automation exception. Persisted routing fences stay unchanged.
 const displayStatus=inspectionReady?`CASE WHEN j."TaskType"='ROUTING' AND j."Status"='HUMAN_REVIEW_REQUIRED'
  AND EXISTS(SELECT 1 FROM dbo."InspectionAssignments" i JOIN dbo."Reports" r ON r."Id"=i."ReportId"
   WHERE i."ReportId"=j."EntityId" AND i."Status"='ASSIGNED' AND r."Status"='PENDING_REVIEW'
   AND i."SourceRevision"=dbo."AutomationRoutingRevision"(i."ReportId"))
  AND j."LastReason" IN ('Qualified inspection assigned; awaiting findings.','Qualified inspection already assigned; awaiting findings.','Qualified inspector assigned. Await inspection findings and human repair authorization.')
  THEN 'AWAITING_INSPECTION' ELSE j."Status" END`:'j."Status"';
 const counts=await query(`SELECT "Status",count(*)::int AS count FROM (SELECT ${displayStatus} AS "Status" FROM dbo."AutomationWorkflowJobs" j) x GROUP BY "Status" ORDER BY "Status"`);
 const ready=await operationalSchemaReady({query});
 const recent=await query(`SELECT j."Id"::text,j."TaskType",j."EntityId",COALESCE(r."ReportNo",w."WorkOrderNo") AS "ReferenceNo",j."Priority",${displayStatus} AS "Status",j."Status" AS "InternalStatus",j."Attempts",j."LastReason",j."UpdatedAt",j."LeaseUntil",NULL::text AS "AdviceAction",NULL::text AS "AdviceMode" FROM dbo."AutomationWorkflowJobs" j LEFT JOIN dbo."Reports" r ON j."TaskType"='ROUTING' AND r."Id"=j."EntityId" LEFT JOIN dbo."WorkOrders" w ON j."TaskType" IN ('DISPATCH','COMPLETION') AND w."Id"=j."EntityId" ORDER BY j."UpdatedAt" DESC,j."Id" DESC LIMIT 50`);
 const workers=ready?(await query(`SELECT *, "LastSeenAt">clock_timestamp()-interval '2 minutes' AS "Recent" FROM dbo."AutomationWorkerHeartbeats" ORDER BY "LastSeenAt" DESC LIMIT 20`)).rows:[];
 const safety=ready?(await query(`SELECT s."Id"::text,s."ReportId",s."Signal",s."CreatedAt",r."ReportNo" FROM dbo."SafetyEscalations" s JOIN dbo."Reports" r ON r."Id"=s."ReportId" ORDER BY s."CreatedAt" DESC LIMIT 20`)).rows:[];
 res.json({counts:counts.rows,items:recent.rows,workers,safety});
}catch(e){next(e);}});
export default router;
