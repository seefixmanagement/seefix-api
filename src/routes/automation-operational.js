import { coordinatorCandidates,REQUIRED_COORDINATION_SKILLS } from "../services/coordinator-matching.js";
import { administrativeInternal,administrativeExternal } from "../services/administrative-internal-readiness.js";
import { Router } from "express";
import { query, withTransaction } from "../database.js";
import { ApiError } from "../errors.js";
import { requireAuth, requireRoles } from "../middleware/auth.js";
import { activePolicy } from "../services/automation-policy-governance.js";
import { isTestReport, testReportIdentity, isTestAccount, isTestApproval } from "../services/automation-test-scope.js";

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
async function departmentReady(c){return (await c.query(`SELECT EXISTS(SELECT 1 FROM information_schema.columns WHERE table_schema='dbo' AND table_name='DispatchReadiness' AND column_name='RequiredDepartment') AS ready`)).rows[0]?.ready===true;}
async function pending(c,id){const w=(await c.query(`SELECT * FROM dbo."WorkOrders" WHERE "Id"=$1 FOR UPDATE`,[id])).rows[0];if(!w||w.Status!=="PENDING_ASSIGNMENT")throw new ApiError(409,"Pending assignment Work Order required.","INVALID_WORK_ORDER_STATE");return w;}
router.get("/workers/:id",async(req,res,next)=>{try{
  const id=uuid(req.params.id);res.set("Cache-Control","no-store");
  const [skills,availability]=await Promise.all([query(`SELECT * FROM dbo."WorkerQualifications" WHERE "UserId"=$1 ORDER BY "SkillId"`,[id]),query(`SELECT * FROM dbo."WorkerAvailability" WHERE "UserId"=$1 ORDER BY "AvailableFrom" DESC LIMIT 200`,[id])]);
  const leaveReady=(await query(`SELECT to_regclass('dbo."WorkerLeave"') IS NOT NULL AS ready`)).rows[0]?.ready===true;
  const leave=leaveReady?(await query(`SELECT * FROM dbo."WorkerLeave" WHERE "UserId"=$1 ORDER BY "LeaveFrom" DESC LIMIT 200`,[id])).rows:[];
  res.json({qualifications:skills.rows,availability:availability.rows,leave,leaveSchemaReady:leaveReady});
}catch(e){next(e);}});
router.put("/workers/:id/qualifications/:skillId",async(req,res,next)=>{try{
 const id=uuid(req.params.id),skill=uuid(req.params.skillId),b=req.body??{};
 const revoke=b.revoked===true;
 if(!revoke&&(!Number.isInteger(b.proficiency)||b.proficiency<1||b.proficiency>5))fail("Proficiency must be an integer 1–5.");
 const row=await withTransaction(req.user.id,async c=>{await c.query("SELECT pg_advisory_xact_lock(83731006)");
  await worker(c,id);
  const old=(await c.query(`SELECT * FROM dbo."WorkerQualifications" WHERE "UserId"=$1 AND "SkillId"=$2`,[id,skill])).rows[0];
  let updated;
  if(revoke){if(!old)fail("Qualification not found.");updated=(await c.query(`UPDATE dbo."WorkerQualifications" SET "RevokedAt"=now() WHERE "UserId"=$1 AND "SkillId"=$2 RETURNING *`,[id,skill])).rows[0];}
  else {
   if(!(await c.query(`SELECT 1 FROM dbo."Skills" WHERE "Id"=$1 AND "IsActive"`,[skill])).rowCount)fail("Active skill required.");
   updated=(await c.query(`INSERT INTO dbo."WorkerQualifications" ("UserId","SkillId","Proficiency","EvidenceReference","VerifiedBy","ExpiresAt") VALUES ($1,$2,$3,$4,$5,$6)
     ON CONFLICT ("UserId","SkillId") DO UPDATE SET "Proficiency"=EXCLUDED."Proficiency","EvidenceReference"=EXCLUDED."EvidenceReference","VerifiedBy"=EXCLUDED."VerifiedBy","VerifiedAt"=now(),"ExpiresAt"=EXCLUDED."ExpiresAt","RevokedAt"=NULL RETURNING *`,[id,skill,b.proficiency,evidence(b.evidenceReference),req.user.id,expires(b.expiresAt)])).rows[0];
  }
  await audit(c,req.user.id,"AUTOMATION_WORKER_QUALIFICATION","USER",id,old,updated);return updated;
 });res.json({qualification:row});
}catch(e){next(e);}});
router.post("/workers/:id/availability",async(req,res,next)=>{try{
 const id=uuid(req.params.id),b=req.body??{},from=date(b.availableFrom),until=date(b.availableUntil);
 if(until<=from||until<=new Date()||until-from>31*86400000)fail("Availability must end in the future and span at most 31 days.");
 const row=await withTransaction(req.user.id,async c=>{await c.query("SELECT pg_advisory_xact_lock(83731006)");await worker(c,id);
 const v=(await c.query(`INSERT INTO dbo."WorkerAvailability" ("UserId","AvailableFrom","AvailableUntil","RecordedBy") VALUES ($1,$2,$3,$4)
 ON CONFLICT ("UserId","AvailableFrom","AvailableUntil") DO NOTHING RETURNING *`,[id,from,until,req.user.id])).rows[0];
 if(!v)throw new ApiError(409,"Availability window already exists; revoke or create a different window.","CONFLICT");
 await audit(c,req.user.id,"AUTOMATION_AVAILABILITY_ADD","USER",id,null,v);return v;});res.status(201).json({availability:row});
}catch(e){next(e);}});
router.delete("/workers/:id/availability/:windowId",async(req,res,next)=>{try{
 const id=uuid(req.params.id),windowId=req.params.windowId;if(!/^[1-9]\d{0,17}$/.test(windowId))fail("Valid availability ID required.");
 const row=await withTransaction(req.user.id,async c=>{await c.query("SELECT pg_advisory_xact_lock(83731006)");const old=(await c.query(`SELECT * FROM dbo."WorkerAvailability" WHERE "UserId"=$1 AND "Id"=$2 FOR UPDATE`,[id,windowId])).rows[0];if(!old)fail("Availability window not found.");
 const v=(await c.query(`UPDATE dbo."WorkerAvailability" SET "RevokedAt"=COALESCE("RevokedAt",now()) WHERE "UserId"=$1 AND "Id"=$2 RETURNING *`,[id,windowId])).rows[0];await audit(c,req.user.id,"AUTOMATION_AVAILABILITY_REVOKE","USER",id,old,v);return v;});res.json({availability:row});
}catch(e){next(e);}});
router.post("/workers/:id/leave",async(req,res,next)=>{try{
 const id=uuid(req.params.id),b=req.body??{},from=date(b.leaveFrom),until=date(b.leaveUntil),reference=evidence(b.evidenceReference);
 if(until<=from||until<=new Date()||until-from>366*86400000)fail("Leave must end in the future and span at most 366 days.");
 const row=await withTransaction(req.user.id,async c=>{
 await c.query("SELECT pg_advisory_xact_lock(83731006)");await worker(c,id);
 const ready=(await c.query(`SELECT to_regclass('dbo."WorkerLeave"') IS NOT NULL AS ready`)).rows[0]?.ready;
 if(!ready)throw new ApiError(503,"Final Automation migration required.","AUTOMATION_SCHEMA_NOT_READY");
 const old=(await c.query(`SELECT * FROM dbo."WorkerLeave" WHERE "UserId"=$1 AND "LeaveFrom"=$2 AND "LeaveUntil"=$3 FOR UPDATE`,[id,from,until])).rows[0];
 if(old&&!old.RevokedAt)throw new ApiError(409,"Leave window already exists.","CONFLICT");
 const v=(await c.query(`INSERT INTO dbo."WorkerLeave" ("UserId","LeaveFrom","LeaveUntil","EvidenceReference","RecordedBy") VALUES ($1,$2,$3,$4,$5)
 ON CONFLICT ("UserId","LeaveFrom","LeaveUntil") DO UPDATE SET "EvidenceReference"=EXCLUDED."EvidenceReference","RecordedBy"=EXCLUDED."RecordedBy","RecordedAt"=now(),"RevokedAt"=NULL RETURNING *`,[id,from,until,reference,req.user.id])).rows[0];
 await audit(c,req.user.id,"AUTOMATION_LEAVE_ADD","USER",id,old,v);return v;});res.status(201).json({leave:row});
}catch(e){next(e);}});
router.delete("/workers/:id/leave/:leaveId",async(req,res,next)=>{try{
 const id=uuid(req.params.id),leaveId=req.params.leaveId;if(!/^[1-9]\d{0,17}$/.test(leaveId))fail("Valid leave ID required.");
 const row=await withTransaction(req.user.id,async c=>{
 await c.query("SELECT pg_advisory_xact_lock(83731006)");
 const ready=(await c.query(`SELECT to_regclass('dbo."WorkerLeave"') IS NOT NULL AS ready`)).rows[0]?.ready;
 if(!ready)throw new ApiError(503,"Final Automation migration required.","AUTOMATION_SCHEMA_NOT_READY");
 const old=(await c.query(`SELECT * FROM dbo."WorkerLeave" WHERE "UserId"=$1 AND "Id"=$2 FOR UPDATE`,[id,leaveId])).rows[0];
 if(!old)fail("Leave window not found.");
 const v=(await c.query(`UPDATE dbo."WorkerLeave" SET "RevokedAt"=COALESCE("RevokedAt",now()) WHERE "UserId"=$1 AND "Id"=$2 RETURNING *`,[id,leaveId])).rows[0];
 await audit(c,req.user.id,"AUTOMATION_LEAVE_REVOKE","USER",id,old,v);return v;});res.json({leave:row});
}catch(e){next(e);}});
router.get("/work-orders/:id/readiness",async(req,res,next)=>{try{
 const id=uuid(req.params.id);res.set("Cache-Control","no-store");
 const r=await query(`SELECT w."Id",w."Status",w."RouteType",w."ExecutionType",w."UpdatedAt",w."PlannedStartAt",w."PlannedLaborHours",w."PlannedCrewSize",d."WorkOrderUpdatedAt"=w."UpdatedAt" AS "CurrentRevision",COALESCE((SELECT to_jsonb(rv)->>'AgentPromptVersion'='administrative-internal-v1' FROM dbo."MaintenanceReviews" rv WHERE rv."Id"=w."MaintenanceReviewId"),false) AS "AdministrativeInternal",to_jsonb(d) AS readiness
 FROM dbo."WorkOrders" w LEFT JOIN dbo."DispatchReadiness" d ON d."WorkOrderId"=w."Id" WHERE w."Id"=$1`,[id]);
 if(!r.rows[0])throw new ApiError(404,"Work Order not found.","WORK_ORDER_NOT_FOUND");
 const departments=(await query(`SELECT DISTINCT "DepartmentOrTrade" AS name FROM dbo."Users" WHERE "IsActive" AND "Role" IN ('WORKER','MAINTENANCE_STAFF','MAINTENANCE_SUPERVISOR') AND NULLIF(btrim("DepartmentOrTrade"),'') IS NOT NULL ORDER BY name`)).rows.map(x=>x.name);
 const order=(await query('SELECT * FROM dbo."WorkOrders" WHERE "Id"=$1',[id])).rows[0];
 res.json({...r.rows[0],AdministrativeExternal:await administrativeExternal({query},order),departments,departmentSchemaReady:await departmentReady({query})});
}catch(e){next(e);}});
router.put("/work-orders/:id/readiness",async(req,res,next)=>{try{
 const id=uuid(req.params.id),b=req.body??{},checks=["materialsReady","equipmentReady","accessReady","authorizationReady"].map(k=>bool(b[k]));
 const row=await withTransaction(req.user.id,async c=>{await c.query("SELECT pg_advisory_xact_lock(83731006)");const w=(await c.query('SELECT * FROM dbo."WorkOrders" WHERE "Id"=$1 FOR UPDATE',[id])).rows[0];
 const externalAdministrative=w?.Status==="ASSIGNED"&&await administrativeExternal(c,w);
 const directInternal=w?.RouteType==="INTERNAL"&&w.ExecutionType==="INTERNAL";
 if(directInternal&&w.Status==="ASSIGNED")throw new ApiError(409,"Internal work does not require an execution clearance record.","INTERNAL_CLEARANCE_NOT_REQUIRED");
 if(!w||(w.Status!=="PENDING_ASSIGNMENT"&&!externalAdministrative))throw new ApiError(409,"Pending assignment or assigned coordination order required.","INVALID_WORK_ORDER_STATE");
 if(b.expectedUpdatedAt!==undefined && (typeof b.expectedUpdatedAt!=="string"||Date.parse(b.expectedUpdatedAt)!==new Date(w.UpdatedAt).getTime()))throw new ApiError(409,"Work Order changed. Refresh readiness before saving.","AUTOMATION_STALE_WORK_ORDER");
 // A demonstration may simulate scheduling and readiness only for its own
 // internal order, not for real maintenance. The same eligibility and dispatch
 // checks still execute; no simulated fact can qualify an ordinary report.
 if(Object.hasOwn(b,"demoSimulation")){
  const control=(await c.query('SELECT * FROM dbo."AutomationControl" WHERE "Id"=1 FOR UPDATE')).rows[0];
  const matrix=await activePolicy(c);
  const actor=(await c.query('SELECT "Email","Role","IsActive" FROM dbo."Users" WHERE "Id"=$1 FOR SHARE',[req.user.id])).rows[0];
  const identity=await testReportIdentity(c,w.ReportId);
  const selected=(await c.query('SELECT "Id","Email","Role","IsActive","DepartmentOrTrade" FROM dbo."Users" WHERE "Id"=$1 FOR SHARE',[uuid(b.demoWorkerId)])).rows[0];
  const reference=matrix?.ApprovalReference;
  const runId=typeof reference==="string"?reference.slice("REGRESSION TEST: ".length):"";
  const valid=b.demoSimulation===true&&actor?.IsActive===true&&actor.Role==="ADMIN"&&String(actor.Email).toLowerCase()==="admin.test@seefix.local"
   &&isTestApproval(reference)&&/^[a-z0-9-]{8,32}$/.test(runId)&&reference==="REGRESSION TEST: "+runId&&b.demoApprovalReference===reference
   &&control?.Mode==="SHADOW"&&control.TestExecution===null&&["RoutingEnabled","InternalDispatchEnabled","ExternalDispatchEnabled","HybridDispatchEnabled","CompletionEnabled"].every(k=>control[k]===false)
   &&isTestReport(identity)&&String(identity.email).toLowerCase()==="regression-"+runId+"-reporter@seefix.local"
   &&selected?.IsActive===true&&selected.Role==="WORKER"&&isTestAccount(selected.Email)&&String(selected.Email).toLowerCase()==="regression-"+runId+"-worker@seefix.local"
   &&w.RouteType==="INTERNAL"&&w.ExecutionType==="INTERNAL"&&String(w.CreatedBy)==="f3000000-0000-4000-8000-000000000001"
   &&checks.every(Boolean)&&b.plan?.plannedCrewSize===1&&b.plan?.plannedLaborHours===0.1&&b.requiredDepartment===selected.DepartmentOrTrade
   &&typeof b.requiredDepartment==="string"&&b.requiredDepartment==="REGRESSION TEST "+runId
   &&b.evidenceReference===reference+" | SIMULATED readiness for isolated software regression; not actual facility authorization"
   &&Date.parse(b.expiresAt)<=Date.parse(matrix?.ExpiresAt)&&typeof b.expectedUpdatedAt==="string";
  if(!valid)throw new ApiError(403,"Simulated readiness restricted to an explicitly approved, isolated demonstration order.","AUTOMATION_TEST_SCOPE_INVALID");
  const existing=(await c.query('SELECT 1 FROM dbo."DispatchReadiness" WHERE "WorkOrderId"=$1',[id])).rowCount;
  if(existing)throw new ApiError(409,"Existing readiness preserved; simulation must not overwrite facts.","AUTOMATION_TEST_SCOPE_CONFLICT");
 }
 if(b.plan!==undefined){
  if(!externalAdministrative&&(w.RouteType!=="INTERNAL"||w.ExecutionType!=="INTERNAL"))fail("Procurement planning must be changed through its authorized outcome.");
  if(typeof b.expectedUpdatedAt!=="string")fail("Expected work order revision required.");
  const p=b.plan;
  if(!p||typeof p!=="object")fail("Invalid plan.");
  const start=date(p.plannedStartAt),hours=p.plannedLaborHours,crew=p.plannedCrewSize;
  if(start<=new Date()||typeof hours!=="number"||!Number.isFinite(hours)||hours<=0||hours>24||!Number.isInteger(crew)||crew<1||crew>8)fail("Future start, labor hours (0–24) and crew size (1–8) required.");
  if(w.Deadline&&start.getTime()+hours*3600000>new Date(w.Deadline).getTime())fail("Plan exceeds the existing work order deadline.");
  const changed=(await c.query(`UPDATE dbo."WorkOrders" SET "PlannedStartAt"=$2,"PlannedLaborHours"=$3,"PlannedCrewSize"=$4,"UpdatedAt"=clock_timestamp() WHERE "Id"=$1 RETURNING *`,[id,start,hours,crew])).rows[0];
  await audit(c,req.user.id,"AUTOMATION_DISPATCH_PLAN","WORK_ORDER",id,{plannedStartAt:w.PlannedStartAt,plannedLaborHours:w.PlannedLaborHours,plannedCrewSize:w.PlannedCrewSize},{plannedStartAt:changed.PlannedStartAt,plannedLaborHours:changed.PlannedLaborHours,plannedCrewSize:changed.PlannedCrewSize});
 }
 const administrative=externalAdministrative||await administrativeInternal(c,w.MaintenanceReviewId);
 let clearance=null,scope=null;
 if(administrative&&checks.every(Boolean)){
  if(typeof b.expectedUpdatedAt!=="string")fail("Current work order revision required.");
  clearance=evidence(b.safetyClearanceReference);
  if(/(demo[\s_-]*only|simulat|regression[\s_-]*test)/i.test(clearance))fail("Actual qualified site authorization required; simulated clearance is not accepted.");
  if(typeof b.verifiedScopeOfWork!=="string"||!b.verifiedScopeOfWork.trim()||b.verifiedScopeOfWork.trim().length>4000)fail("Verified corrective scope required (max 4000 characters).");
  scope=b.verifiedScopeOfWork.trim();
  const current=(await c.query('SELECT "PlannedStartAt","PlannedLaborHours","PlannedCrewSize" FROM dbo."WorkOrders" WHERE "Id"=$1',[id])).rows[0];
  if(!current.PlannedStartAt||Date.parse(current.PlannedStartAt)<=Date.now()||!(Number(current.PlannedLaborHours)>0)||!Number.isInteger(Number(current.PlannedCrewSize))||Number(current.PlannedCrewSize)<1)fail("Record the verified future work plan before confirming readiness.");
  await c.query('UPDATE dbo."WorkOrders" SET "Instructions"=$2,"UpdatedAt"=clock_timestamp() WHERE "Id"=$1',[id,scope]);
 }
 const old=(await c.query(`SELECT * FROM dbo."DispatchReadiness" WHERE "WorkOrderId"=$1`,[id])).rows[0];
 let department=null;
 const hasDepartment=Object.hasOwn(b,"requiredDepartment");
 if(hasDepartment){
  if(b.requiredDepartment!==null && (typeof b.requiredDepartment!=="string"||!b.requiredDepartment.trim()||b.requiredDepartment.length>180))fail("Invalid department.");
  department=b.requiredDepartment;
  if(department!==null&&(w.RouteType!=="INTERNAL"||w.ExecutionType!=="INTERNAL"))fail("Department scope only applies to internal work.");
  if(department!==null&&!(await c.query(`SELECT 1 FROM dbo."Users" WHERE "IsActive" AND "Role" IN ('WORKER','MAINTENANCE_STAFF','MAINTENANCE_SUPERVISOR') AND "DepartmentOrTrade"=$1 LIMIT 1`,[department])).rowCount)fail("Department must match an active maintenance personnel record.");
  if(department!==null&&!(await departmentReady(c)))throw new ApiError(503,"Final Automation migration required for department scope.","AUTOMATION_SCHEMA_NOT_READY");
 }
 let v=(await c.query(`INSERT INTO dbo."DispatchReadiness" ("WorkOrderId","WorkOrderUpdatedAt","MaterialsReady","EquipmentReady","AccessReady","AuthorizationReady","EvidenceReference","VerifiedBy","ExpiresAt")
 SELECT "Id","UpdatedAt",$2,$3,$4,$5,$6,$7,$8 FROM dbo."WorkOrders" WHERE "Id"=$1
 ON CONFLICT ("WorkOrderId") DO UPDATE SET "WorkOrderUpdatedAt"=EXCLUDED."WorkOrderUpdatedAt","MaterialsReady"=EXCLUDED."MaterialsReady","EquipmentReady"=EXCLUDED."EquipmentReady","AccessReady"=EXCLUDED."AccessReady","AuthorizationReady"=EXCLUDED."AuthorizationReady","EvidenceReference"=EXCLUDED."EvidenceReference","VerifiedBy"=EXCLUDED."VerifiedBy","VerifiedAt"=now(),"ExpiresAt"=EXCLUDED."ExpiresAt" RETURNING *`,[id,...checks,evidence(b.evidenceReference),req.user.id,expires(b.expiresAt)])).rows[0];
 if(hasDepartment&&await departmentReady(c))v=(await c.query(`UPDATE dbo."DispatchReadiness" SET "RequiredDepartment"=$2 WHERE "WorkOrderId"=$1 RETURNING *`,[id,department])).rows[0];
 if(administrative)v=(await c.query('UPDATE dbo."DispatchReadiness" SET "SafetyClearanceReference"=$2,"VerifiedScopeOfWork"=$3 WHERE "WorkOrderId"=$1 RETURNING *',[id,clearance,scope])).rows[0];
 await audit(c,req.user.id,"AUTOMATION_DISPATCH_READINESS","WORK_ORDER",id,old,v);return v;});res.json({readiness:row});
}catch(e){next(e);}});
router.get("/work-orders/:id/external-coordination",async(req,res,next)=>{try{
 const id=uuid(req.params.id);
 const order=(await query('SELECT "Id","ReportId","Status","RouteType","ExecutionType","UpdatedAt","ProcurementOutcomeId","ResponsibleLeadUserId" FROM dbo."WorkOrders" WHERE "Id"=$1',[id])).rows[0];
 if(!order)throw new ApiError(404,"Work Order not found.","WORK_ORDER_NOT_FOUND");
 const coordination=(await query('SELECT * FROM dbo."ExternalCoordination" WHERE "WorkOrderId"=$1',[id])).rows[0]??null;
 const users=await coordinatorCandidates({query},order);
 res.set("Cache-Control","no-store");res.json({order,coordination,users,requiredSkillCodes:REQUIRED_COORDINATION_SKILLS,minimumProficiency:2});
}catch(e){next(e);}});
router.put("/work-orders/:id/external-coordination",async(req,res,next)=>{try{
 const id=uuid(req.params.id),b=req.body??{},coordinator=uuid(b.coordinatorUserId);
 if(!["EMAIL","DOCUMENT","DIRECT_COORDINATION"].includes(b.deliveryChannel))fail("Verified delivery channel required.");
 const row=await withTransaction(req.user.id,async c=>{await c.query("SELECT pg_advisory_xact_lock(83731006)");const w=await pending(c,id);
 if(typeof b.expectedUpdatedAt==="string"&&Date.parse(b.expectedUpdatedAt)!==new Date(w.UpdatedAt).getTime())throw new ApiError(409,"Work order changed. Refresh coordination before saving.","AUTOMATION_STALE_WORK_ORDER");
 if(w.RouteType!=="PROCUREMENT"||!w.ProcurementOutcomeId||!["AGENCY","CONTRACTOR","INDIVIDUAL","GROUP"].includes(w.ExecutionType))fail("External Procurement outcome required.");
 await worker(c,coordinator);
 if(!(await coordinatorCandidates(c,w,{preferredId:coordinator})).length)fail("Coordinator requires verified coordination skills at level 2+, a current shift, no approved leave and no conflicting repair assignment.");
 const old=(await c.query(`SELECT * FROM dbo."ExternalCoordination" WHERE "WorkOrderId"=$1`,[id])).rows[0];
 const v=(await c.query(`INSERT INTO dbo."ExternalCoordination" ("WorkOrderId","ProcurementOutcomeId","WorkOrderUpdatedAt","CoordinatorUserId","DeliveryChannel","EvidenceReference","VerifiedBy","ExpiresAt")
 SELECT "Id","ProcurementOutcomeId","UpdatedAt",$2,$3,$4,$5,$6 FROM dbo."WorkOrders" WHERE "Id"=$1
 ON CONFLICT ("WorkOrderId") DO UPDATE SET "ProcurementOutcomeId"=EXCLUDED."ProcurementOutcomeId","WorkOrderUpdatedAt"=EXCLUDED."WorkOrderUpdatedAt","CoordinatorUserId"=EXCLUDED."CoordinatorUserId","DeliveryChannel"=EXCLUDED."DeliveryChannel","EvidenceReference"=EXCLUDED."EvidenceReference","VerifiedBy"=EXCLUDED."VerifiedBy","VerifiedAt"=now(),"ExpiresAt"=EXCLUDED."ExpiresAt" RETURNING *`,[id,coordinator,b.deliveryChannel,evidence(b.evidenceReference),req.user.id,expires(b.expiresAt)])).rows[0];await audit(c,req.user.id,"AUTOMATION_EXTERNAL_COORDINATION","WORK_ORDER",id,old,v);return v;});res.json({coordination:row});
}catch(e){next(e);}});
export default router;
