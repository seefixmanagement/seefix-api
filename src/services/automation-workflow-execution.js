import { administrativeInternal } from "./administrative-internal-readiness.js";
import { executeDecision,decisionSchemaReady } from "./automation-decisions.js";
import { pool } from "../database.js";
import { ApiError } from "../errors.js";
import { dispatchExternal,administrativeExternalPreview } from "./automation-external-dispatch.js";
import { reserveHybridCrew } from "./automation-hybrid-dispatch.js";
import { dispatchPreview } from "./automation-dispatch-preview.js";
import { assignWorkOrder } from "./work-order-assignment.js";
import { simpleAutomatic,SIMPLE_ROUTINE_CONTROL } from "./automation-simple-control.js";
import { activePolicy,retrieveCapability } from "./automation-policy-governance.js";
import { createNotification } from "./notifications.js";
import {effectiveTestControl,isTestApproval,isTestAccount} from "./automation-test-scope.js";
export const SYSTEM_ACTOR="f3000000-0000-4000-8000-000000000001";

// The caller is authenticated separately with a dedicated machine credential.
// This function never trusts a caller-supplied actor, lead, crew, action or evidence.
export async function executeWorkflowJob({jobId,owner,attempt,db=pool}){
 const c=await db.connect();
 try{
  // READ COMMITTED + common transaction locks makes the preview observe assignments
  // committed by earlier holders of the reservation lock.
  await c.query("BEGIN");
  await c.query("SET LOCAL lock_timeout='5s'");
  await c.query("SET LOCAL statement_timeout='30s'");
  await c.query("SELECT pg_advisory_xact_lock(83731006)");
  const job=(await c.query(`SELECT * FROM dbo."AutomationWorkflowJobs" WHERE "Id"=$1 AND "LeaseOwner"=$2 AND "Attempts"=$3
    AND "Status"='PROCESSING' AND "LeaseUntil">clock_timestamp() FOR UPDATE`,[jobId,owner,attempt])).rows[0];
  if(!job){await c.query("COMMIT");return {status:"STALE_LEASE"};}
  let control=(await c.query(`SELECT a.*,u."IsActive" AS active,u."Role" AS role FROM dbo."AutomationControl" a
   LEFT JOIN dbo."Users" u ON u."Id"=a."ApprovedBy" WHERE a."Id"=1 FOR SHARE OF a`)).rows[0];
  if(control?.Mode==="MANUAL"){
   await finish(c,job,owner,attempt,"WAITING_DEPENDENCY","Automation paused in MANUAL mode.");
   await c.query("COMMIT");return {status:"WAITING_DEPENDENCY"};
  }
  const testMatrix=control?.Mode==="SHADOW"&&control.TestExecution?await activePolicy(c):null;
  const scoped=await effectiveTestControl(c,control,job,testMatrix);
  if(scoped)control=scoped;
  const simple=simpleAutomatic(control);
  if(control?.ApprovalReference===SIMPLE_ROUTINE_CONTROL&&(!simple||job.TaskType==="COMPLETION")){
   await finish(c,job,owner,attempt,"HUMAN_REVIEW_REQUIRED","Simple routine execution is unavailable for this control or task.");
   await c.query("COMMIT");return {status:"HUMAN_REVIEW_REQUIRED"};
  }
  // No legacy global activation, no separate shadow evaluator. Scoped grants
  // are independently validated above and cannot target ordinary reports.
  if(!simple&&!scoped){
   await finish(c,job,owner,attempt,"WAITING_DEPENDENCY","Automation is manual; enable simple automatic mode or use a valid isolated test grant.");
   await c.query("COMMIT");return {status:"WAITING_DEPENDENCY"};
  }
  const matrix=scoped?testMatrix:null;
  const approved=!!scoped&&!!matrix&&(!isTestApproval(matrix.ApprovalReference)||control.TestOnly===true)&&matrix.ApprovalReference===control.ApprovalReference&&new Date(matrix.ExpiresAt).getTime()>=new Date(control.ExpiresAt).getTime()&&control?.Mode==="AUTONOMOUS"&&control.active===true&&
   ["ADMIN","MAINTENANCE_SUPERVISOR"].includes(control.role)&&Date.parse(control.ExpiresAt)>Date.now();
  if((simple||approved)&&((job.TaskType==="ROUTING"&&control.RoutingEnabled===true)||(job.TaskType==="COMPLETION"&&control.CompletionEnabled===true))&&await decisionSchemaReady(c)){
   const decision=await executeDecision(c,{job,actorId:SYSTEM_ACTOR,control});
   await finish(c,job,owner,attempt,decision.status==="SUPERSEDED"?"COMPLETED":decision.status,decision.reason);
   await c.query("COMMIT");return {status:decision.status,executed:decision.executed===true,action:decision.action};
  }
  const enabled=(simple||approved)&&(control.InternalDispatchEnabled===true||control.ExternalDispatchEnabled===true||control.HybridDispatchEnabled===true);
  if(!enabled||job.TaskType!=="DISPATCH"){
   await finish(c,job,owner,attempt,"HUMAN_REVIEW_REQUIRED","No enabled routine or scoped test action for this job.");
   await c.query("COMMIT");return {status:"HUMAN_REVIEW_REQUIRED"};
  }
  const order=(await c.query('SELECT * FROM dbo."WorkOrders" WHERE "Id"=$1 FOR UPDATE',[job.EntityId])).rows[0];
  if(!order||order.Status!=="PENDING_ASSIGNMENT"){
   await finish(c,job,owner,attempt,"COMPLETED","Order no longer eligible; no action taken.");
   await c.query("COMMIT");return {status:"SUPERSEDED"};
  }
  const isInternal=order.ExecutionType==="INTERNAL";
  const internalRoute=order.RouteType==="INTERNAL"&&isInternal;
  const procurementRoute=order.RouteType==="PROCUREMENT"&&!!order.ProcurementOutcomeId;
  if(control.TestOnly&&!internalRoute){await finish(c,job,owner,attempt,"HUMAN_REVIEW_REQUIRED","Regression grant permits direct internal work orders only.");await c.query("COMMIT");return {status:"HUMAN_REVIEW_REQUIRED"};}
  if(!internalRoute&&!procurementRoute||isInternal&&control.InternalDispatchEnabled!==true||!isInternal&&control.ExternalDispatchEnabled!==true){
   await finish(c,job,owner,attempt,"HUMAN_REVIEW_REQUIRED","No enabled authorized dispatch path for this order.");await c.query("COMMIT");return {status:"HUMAN_REVIEW_REQUIRED"};
  }
  const administrative=simple&&internalRoute&&order.CreatedBy===SYSTEM_ACTOR&&await administrativeInternal(c,order.MaintenanceReviewId);
  if(administrative&&(!order.PlannedStartAt||!(Number(order.PlannedLaborHours)>0)||!Number.isInteger(Number(order.PlannedCrewSize))||Number(order.PlannedCrewSize)<1||Number(order.PlannedCrewSize)>8)){
   await finish(c,job,owner,attempt,"WAITING_DEPENDENCY","Internal maintenance selected; awaiting verified work plan and dispatch readiness.");await c.query("COMMIT");return {status:"WAITING_DEPENDENCY"};
  }
  if(simple&&internalRoute&&(order.CreatedBy!==SYSTEM_ACTOR||!Number.isInteger(Number(order.PlannedCrewSize))||Number(order.PlannedCrewSize)<1||Number(order.PlannedCrewSize)>8)){
   await finish(c,job,owner,attempt,"HUMAN_REVIEW_REQUIRED","Only system-created bounded internal crew orders are eligible.");await c.query("COMMIT");return {status:"HUMAN_REVIEW_REQUIRED"};
  }
  // Lock fact records before deriving eligibility. Operational writes also acquire
  // the common reservation lock. The transaction is short and never calls a model.
  await c.query('SELECT "Id" FROM dbo."Reports" WHERE "Id"=$1 FOR SHARE',[order.ReportId]);
  await c.query('SELECT "Id" FROM dbo."MaintenanceReviews" WHERE "Id"=$1 FOR SHARE',[order.MaintenanceReviewId]);
  await c.query('SELECT "Id" FROM dbo."MaintenanceRequests" WHERE "Id"=$1 FOR SHARE',[order.MaintenanceRequestId]);
  if(order.ProcurementOutcomeId)await c.query('SELECT "Id" FROM dbo."ProcurementOutcomes" WHERE "Id"=$1 FOR SHARE',[order.ProcurementOutcomeId]);
  // Fresh candidate hash; never execute a superseded decision.
  const candidate=(await c.query('SELECT 1 FROM dbo."AutomationWorkflowCandidates" WHERE task=$1 AND entity=$2 AND revision=$3',[job.TaskType,job.EntityId,job.RevisionKey])).rows[0];
  if(!candidate){
   await finish(c,job,owner,attempt,"COMPLETED","Source revision superseded; no action taken.");
   await c.query("COMMIT");return {status:"SUPERSEDED"};
  }
  const priorCrew=(await c.query('SELECT 1 FROM dbo."WorkOrderPeople" WHERE "WorkOrderId"=$1 LIMIT 1',[order.Id])).rows[0];
  if(priorCrew){await finish(c,job,owner,attempt,"HUMAN_REVIEW_REQUIRED","Existing crew records require review.");await c.query("COMMIT");return {status:"HUMAN_REVIEW_REQUIRED"};}
  if(simple&&internalRoute){
   const origin=(await c.query(`SELECT "Metadata" FROM dbo."AuditLogs" a WHERE "ActorUserId"=$1 AND "ActorType"='SYSTEM' AND "Action"='AUTOMATION_ROUTING_INTERNAL' AND "EntityType"='REPORT' AND "EntityId"=$2 AND "Metadata"->>'policyVersion' IN ('S06_ROUTINE_POC','CAPABILITY_APPROVED_V1','BOUNDED_REPAIR_V1','ADMINISTRATIVE_INTERNAL_V1') ORDER BY (to_jsonb(a)->>'CreatedAt')::timestamptz DESC NULLS LAST LIMIT 1`,[SYSTEM_ACTOR,order.ReportId])).rows[0]?.Metadata;
   let eligible=(origin?.policyVersion==="S06_ROUTINE_POC"&&Number(order.PlannedCrewSize)===1)||(origin?.policyVersion==="ADMINISTRATIVE_INTERNAL_V1"&&administrative);
   if(origin?.policyVersion==="BOUNDED_REPAIR_V1"){
    const current=(await c.query(`SELECT r."AiNeedsReview",r."AssessmentJson",m."AgentRecommendationJson",m."Status" FROM dbo."Reports" r JOIN dbo."MaintenanceRequests" m ON m."Id"=$2 AND m."ReportId"=r."Id" WHERE r."Id"=$1`,[order.ReportId,order.MaintenanceRequestId])).rows[0];
    eligible=current?.AiNeedsReview===false&&current?.AssessmentJson?.assessment?.repair_candidate===true&&current?.AgentRecommendationJson?.repairCandidate===true&&current?.AgentRecommendationJson?.inspectionOnly===false;
   }
   if(origin?.policyVersion==="CAPABILITY_APPROVED_V1"){
    const m=(await c.query('SELECT * FROM dbo."MaintenanceRequests" WHERE "Id"=$1',[order.MaintenanceRequestId])).rows[0];
    const match=m?await retrieveCapability(c,{category:m.EffectiveCategory,requiredService:m.RequiredService,requiredCapability:m.RequiredCapability,scopeOfWork:m.ScopeOfWork}):null;
    eligible=!!match&&!isTestApproval(match.approval.ApprovalReference)&&match.capability.Route==="INTERNAL"&&String(match.approval.Id)===String(origin.policyApprovalId)&&String(match.capability.Id)===String(origin.capabilityId);
   }
   if(!eligible){await finish(c,job,owner,attempt,"HUMAN_REVIEW_REQUIRED","No current approved automatic routing scope.");await c.query("COMMIT");return {status:"HUMAN_REVIEW_REQUIRED"};}
  }
  const scheduleAt=new Date();
  let preview=await dispatchPreview(c,order.Id,{schedule:simple,now:scheduleAt});
  if(simple&&procurementRoute&&!isInternal&&!["RECOMMEND_EXTERNAL","RECOMMEND_HYBRID"].includes(preview.action))preview=await administrativeExternalPreview(c,order)??preview;
  if(procurementRoute&&!isInternal&&["RECOMMEND_EXTERNAL","RECOMMEND_HYBRID"].includes(preview.action)){
   if(preview.action==="RECOMMEND_HYBRID"){
    if(!control.HybridDispatchEnabled){await finish(c,job,owner,attempt,"WAITING_DEPENDENCY","Hybrid dispatch is disabled.");await c.query("COMMIT");return {status:"WAITING_DEPENDENCY"};}
    await reserveHybridCrew(c,job,order,preview,()=>dispatchPreview(c,order.Id,{now:scheduleAt}));
   }
   const result=await dispatchExternal(c,{job,order,preview,actorId:SYSTEM_ACTOR,control});
   await finish(c,job,owner,attempt,"COMPLETED","Approved procurement provider and coordinator assigned; actual authorized contractor commencement is recorded by the coordinator.");
   await c.query("COMMIT");return {status:"COMPLETED",executed:true,workOrderId:result.assigned.Id};
  }
  if(preview.action!=="RECOMMEND_INTERNAL"||!isInternal){
   const status=preview.action==="WAIT_DEPENDENCY"?"WAITING_DEPENDENCY":"HUMAN_REVIEW_REQUIRED";
   await finish(c,job,owner,attempt,status,preview.reason);
   await c.query("COMMIT");return {status};
  }
  const ids=[...new Set(preview.crewUserIds)].sort();
  const members=(await c.query(`SELECT "Id","FullName","Role","IsActive","DepartmentOrTrade","Phone","Email" FROM dbo."Users"
    WHERE "Id"=ANY($1::uuid[]) ORDER BY "Id" FOR UPDATE`,[ids])).rows;
  if(control.TestOnly&&members.some(m=>!isTestAccount(m.Email))){await finish(c,job,owner,attempt,"HUMAN_REVIEW_REQUIRED","Regression grant cannot reserve non-test personnel.");await c.query("COMMIT");return {status:"HUMAN_REVIEW_REQUIRED"};}
  if(members.length!==ids.length||members.some(m=>!m.IsActive))throw new ApiError(409,"Crew changed.","AUTOMATION_STALE_CREW");
  const refreshed=await dispatchPreview(c,order.Id,{schedule:simple,now:scheduleAt});
  if(refreshed.action!=="RECOMMEND_INTERNAL"||refreshed.leadUserId!==preview.leadUserId||
    JSON.stringify([...refreshed.crewUserIds].sort())!==JSON.stringify(ids)||refreshed.plannedStartAt!==preview.plannedStartAt)throw new ApiError(409,"Crew eligibility changed.","AUTOMATION_STALE_CREW");
  // A named Procurement lead must be retained; never substitute a different provider.
  if(order.RouteType==="PROCUREMENT"&&order.ResponsibleLeadUserId&&order.ResponsibleLeadUserId!==preview.leadUserId){
   await finish(c,job,owner,attempt,"HUMAN_REVIEW_REQUIRED","Approved Procurement lead differs from qualified crew.");await c.query("COMMIT");return {status:"HUMAN_REVIEW_REQUIRED"};
  }
  if(order.RouteType==="PROCUREMENT"&&order.ResponsibleLeadName&&!order.ResponsibleLeadUserId){
   await finish(c,job,owner,attempt,"HUMAN_REVIEW_REQUIRED","Name-only internal Procurement lead requires review.");await c.query("COMMIT");return {status:"HUMAN_REVIEW_REQUIRED"};
  }
  const lead=members.find(m=>m.Id===preview.leadUserId);
  await c.query("SELECT set_config('app.user_id',$1,true)",[SYSTEM_ACTOR]);
  if(simple&&refreshed.plannedStartAt&&Date.parse(refreshed.plannedStartAt)!==Date.parse(order.PlannedStartAt)){
   await c.query('UPDATE dbo."WorkOrders" SET "PlannedStartAt"=$2 WHERE "Id"=$1 AND "Status"=\'PENDING_ASSIGNMENT\'',[order.Id,refreshed.plannedStartAt]);
  }
  for(const m of members){
   await c.query('INSERT INTO dbo."DispatchReservations" ("WorkOrderId","UserId","JobId") VALUES ($1,$2,$3)',[order.Id,m.Id,job.Id]);
   await c.query(`INSERT INTO dbo."WorkOrderPeople" ("WorkOrderId","UserId","FullName","RoleOrTrade","Contact","IsLead","Notes")
     VALUES ($1,$2,$3,$4,$5,$6,'Assigned by SEEFIX automation')`,[order.Id,m.Id,m.FullName,m.DepartmentOrTrade||m.Role,m.Phone,m.Id===lead.Id]);
  }
  const assigned=await assignWorkOrder(c,{id:order.Id,actorId:SYSTEM_ACTOR,allowReassign:false,body:{
   assignedPartyName:order.RouteType==="PROCUREMENT"&&order.AssignedPartyName?order.AssignedPartyName:(members.length===1?lead.FullName:refreshed.department?refreshed.department+" maintenance crew":"Internal maintenance crew"),
   responsibleLeadUserId:lead.Id,responsibleLeadName:lead.FullName,responsibleLeadContact:lead.Phone,responsibleLeadEmail:lead.Email,
   reason:simple?"Automatic qualified internal dispatch":"Automation automatic internal dispatch; approval "+control.ApprovalReference
  }});
  if(administrative){
   await c.query('UPDATE dbo."DispatchReadiness" d SET "WorkOrderUpdatedAt"=w."UpdatedAt" FROM dbo."WorkOrders" w WHERE d."WorkOrderId"=$1 AND w."Id"=d."WorkOrderId"',[order.Id]);
  }
  for(const m of members.filter(m=>m.Id!==lead.Id))await createNotification(c,{userId:m.Id,type:"WORK_ORDER_ASSIGNED",title:"Work Order crew assignment",
   message:assigned.WorkOrderNo+" was assigned to your crew. Coordinate with the responsible lead.",
   entityType:"WORK_ORDER",entityId:order.Id,deduplicationKey:"automation-job:"+job.Id+":crew:"+m.Id,payload:{status:"ASSIGNED"}});
  await c.query(`INSERT INTO dbo."AuditLogs" ("ActorUserId","ActorType","Action","EntityType","EntityId","OldData","NewData","Metadata")
   VALUES ($1,'SYSTEM','AUTOMATION_DISPATCH_INTERNAL','WORK_ORDER',$2,$3::jsonb,$4::jsonb,$5::jsonb)`,[
   SYSTEM_ACTOR,order.Id,JSON.stringify({status:order.Status}),JSON.stringify({status:assigned.Status,leadUserId:lead.Id,crewUserIds:ids}),
   JSON.stringify({jobId:String(job.Id),revision:job.RevisionKey,approvalReference:control.ApprovalReference,approvedBy:control.ApprovedBy,policy:simple?"S08_ROUTINE_POC":"DP-001"})]);
  await finish(c,job,owner,attempt,"COMPLETED","Internal work assigned and crew capacity reserved.");
  await c.query("COMMIT");
  return {status:"COMPLETED",executed:true,workOrderId:order.Id};
 }catch(e){await c.query("ROLLBACK").catch(()=>{});throw e;}finally{c.release();}
}
async function finish(c,job,owner,attempt,status,reason){
 const r=await c.query('SELECT dbo."AutomationFinishWorkflowJob"($1,$2,$3,$4,$5) AS ok',[job.Id,owner,attempt,status,reason]);
 if(r.rows[0]?.ok!==true)throw new ApiError(409,"Workflow lease expired.","AUTOMATION_STALE_LEASE");
}
