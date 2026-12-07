// Disposable PostgreSQL + real HTTP service acceptance. No live database.
import assert from "node:assert/strict";
import express from "express";
import { once } from "node:events";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
if(process.env.PGDATABASE!=="seefix_shadow_test"||process.env.PGHOST!=="localhost")throw Error("Not a disposable database");
process.env.DATABASE_URL="postgresql://test:fixture-only@localhost:5432/seefix_shadow_test";
process.env.DATABASE_SSLMODE="disable";
process.env.JWT_SECRET="fixture-only-jwt-secret-not-production-1234567890";
process.env.AUTOMATION_EXECUTION_ENABLED="on";
process.env.AUTOMATION_EXECUTION_KEY="fixture-only-execution-secret-not-production-123456";
const {default:router}=await import("../../src/routes/automation-workflow.js");
const {signAccessToken}=await import("../../src/middleware/auth.js");
const {errorHandler}=await import("../../src/middleware/errors.js");
const {query,pool,withTransaction}=await import("../../src/database.js");
const {assignWorkOrder}=await import("../../src/services/work-order-assignment.js");
const {SYSTEM_ACTOR}=await import("../../src/services/automation-workflow-execution.js");
const app=express();app.use(express.json());app.use("/workflow",router);app.use("/api/automation/workflow",router);app.use(errorHandler);
const server=app.listen(0,"127.0.0.1");await once(server,"listening");
const base="http://127.0.0.1:"+server.address().port+"/workflow";
const worker="10000000-0000-0000-0000-000000000001",supervisor="10000000-0000-0000-0000-000000000002",skill="20000000-0000-0000-0000-000000000001";
const wo="50000000-0000-0000-0000-000000000001",other="50000000-0000-0000-0000-000000000002",owner="automation-worker-12345678-1234-1234-1234-123456789abc";
const auth=id=>({Authorization:"Bearer "+signAccessToken({id,role:id===supervisor?"MAINTENANCE_SUPERVISOR":"WORKER",email:"fixture@example.invalid"},0)});
const send=async(method,path,body,headers={})=>{const res=await fetch(base+path,{method,headers:{"Content-Type":"application/json",...headers},...(body===undefined?{}:{body:JSON.stringify(body)})});return {status:res.status,body:await res.json()};};
const machine={"x-seefix-automation-key":process.env.AUTOMATION_EXECUTION_KEY};
const state=async()=> (await query('SELECT * FROM dbo."WorkOrders" WHERE "Id"=$1',[wo])).rows[0];
async function claim(){
 await query('SELECT dbo."AutomationDiscoverWorkflowJobs"()');
 // isolate this scenario from unrelated fixture jobs without changing the claim implementation.
 await query('UPDATE dbo."AutomationWorkflowJobs" SET "Priority"=2000000 WHERE "EntityId"=$1 AND "Status"=\'PENDING\'',[wo]);
 const j=(await query('SELECT * FROM dbo."AutomationClaimWorkflowJob"($1,60)',[owner])).rows[0];
 assert.equal(j.EntityId,wo);return {jobId:String(j.Id),owner,attempt:j.Attempts};
}
try{
 assert.equal((await query('SELECT "IsActive" FROM dbo."Users" WHERE "Id"=$1',[SYSTEM_ACTOR])).rows[0].IsActive,false);
 await assert.rejects(query('UPDATE dbo."Users" SET "IsActive"=true WHERE "Id"=$1',[SYSTEM_ACTOR]),e=>e.code==="23514");
 assert.equal((await send("GET","/control",undefined,auth(worker))).status,403);
 const initial=await send("GET","/control",undefined,auth(supervisor));assert.equal(initial.status,200);assert.equal(initial.body.control.InternalDispatchEnabled,false);
 assert.equal((await send("POST","/execute",{jobId:"1",owner,attempt:1},{})).status,403);
 assert.equal((await send("POST","/execute",{jobId:"1",owner,attempt:1},{"x-seefix-automation-key":"wrong"})).status,403);
 await query('UPDATE dbo."WorkerQualifications" SET "ExpiresAt"=now()+interval \'1 day\',"RevokedAt"=NULL WHERE "UserId"=$1 AND "SkillId"=$2',[worker,skill]);
 await query('INSERT INTO dbo."WorkerAvailability" ("UserId","AvailableFrom","AvailableUntil","RecordedBy") VALUES ($1,now(),now()+interval \'1 day\',$2)',[worker,supervisor]);
 await query(`INSERT INTO dbo."DispatchReadiness" ("WorkOrderId","WorkOrderUpdatedAt","MaterialsReady","EquipmentReady","AccessReady","AuthorizationReady","EvidenceReference","VerifiedBy","ExpiresAt")
 SELECT "Id","UpdatedAt",true,true,true,true,'fixture readiness',$2,now()+interval '1 day' FROM dbo."WorkOrders" WHERE "Id"=$1`,[wo,supervisor]);
 // Exercise the actual pinned Worker against real PostgreSQL and HTTP, not a mock transport.
 if(process.env.SEEFIX_WORKER_CHECKOUT){
  const moduleUrl=p=>pathToFileURL(resolve(process.env.SEEFIX_WORKER_CHECKOUT,p)).href;
  const {runOnce,callExecutionApi}=await import(moduleUrl("src/jobs/automation-workflow/index.js"));
  const {monitoredPass}=await import(moduleUrl("src/jobs/automation-heartbeat.js"));
  const {pool:workerPool}=await import(moduleUrl("src/database.js"));
  try{
   await query('SELECT dbo."AutomationDiscoverWorkflowJobs"()');
   await query('UPDATE dbo."AutomationWorkflowJobs" SET "Priority"=2000000 WHERE "EntityId"=$1 AND "Status"=\'PENDING\'',[wo]);
   const pass=await monitoredPass({q:query,owner,lane:"WORKFLOW",pass:()=>runOnce({q:query,workerId:owner,execute:lease=>callExecutionApi({...lease,baseUrl:"http://127.0.0.1:"+server.address().port,key:process.env.AUTOMATION_EXECUTION_KEY})})});
   assert.equal(pass.processed,1,JSON.stringify(pass));
   assert.ok(pass.jobId);
   const advice=(await query('SELECT "Mode" FROM dbo."AutomationJobAdvice" WHERE "JobId"=$1',[pass.jobId])).rows[0];
   assert.equal(advice.Mode,"SHADOW");
   const heartbeat=(await query('SELECT "Lane","Passes","Processed" FROM dbo."AutomationWorkerHeartbeats" WHERE "WorkerId"=$1',[owner])).rows[0];
   assert.equal(heartbeat.Lane,"WORKFLOW");assert.equal(Number(heartbeat.Passes),1);assert.equal(Number(heartbeat.Processed),1);
   console.log("Pinned Worker -> PostgreSQL claim -> real API -> shadow advice and heartbeat passed.");
  }finally{await workerPool.end();}
 }else{
  const shadow=await claim();const sh=await send("POST","/execute",shadow,machine);assert.equal(sh.status,200,JSON.stringify(sh.body));
 }
 assert.equal((await state()).Status,"PENDING_ASSIGNMENT");
 assert.equal((await send("PUT","/control",{mode:"AUTONOMOUS",internalDispatchEnabled:true},auth(supervisor))).status,400);
 const approved=await send("PUT","/control",{mode:"AUTONOMOUS",internalDispatchEnabled:true,approvalReference:"Fixture institutional policy DP-001",expiresAt:new Date(Date.now()+86400000).toISOString()},auth(supervisor));assert.equal(approved.status,200,JSON.stringify(approved.body));
 // Force a real wait, then update readiness and rediscover the new revision.
 await query('UPDATE dbo."DispatchReadiness" SET "MaterialsReady"=false WHERE "WorkOrderId"=$1',[wo]);
 const blocked=await claim();
 const waiting=await send("POST","/execute",blocked,machine);
 assert.equal(waiting.status,200,JSON.stringify(waiting.body));
 assert.equal(waiting.body.status,"WAITING_DEPENDENCY");assert.equal((await state()).Status,"PENDING_ASSIGNMENT");
 // An explicit unverified report cannot trigger auto dispatch, even with verified readiness.
 const {REVIEW_MARKER}=await import("../../src/services/image-quality.js");
 await query('ALTER TABLE dbo."Reports" ADD COLUMN IF NOT EXISTS "Notes" text');
 await query('UPDATE dbo."Reports" SET "Notes"=$2 WHERE "Id"=(SELECT "ReportId" FROM dbo."WorkOrders" WHERE "Id"=$1)',[wo,REVIEW_MARKER]);
 await query('UPDATE dbo."DispatchReadiness" SET "MaterialsReady"=true,"VerifiedAt"=clock_timestamp() WHERE "WorkOrderId"=$1',[wo]);
 const reviewLease=await claim();const unverified=await send("POST","/execute",reviewLease,machine);
 assert.equal(unverified.status,200,JSON.stringify(unverified.body));assert.equal(unverified.body.status,"HUMAN_REVIEW_REQUIRED");assert.equal((await state()).Status,"PENDING_ASSIGNMENT");
 await query('UPDATE dbo."Reports" SET "Notes"=NULL WHERE "Id"=(SELECT "ReportId" FROM dbo."WorkOrders" WHERE "Id"=$1)',[wo]);
 await query('UPDATE dbo."DispatchReadiness" SET "VerifiedAt"=clock_timestamp() WHERE "WorkOrderId"=$1',[wo]);
 const lease=await claim();
 assert.notEqual(lease.jobId,blocked.jobId);
 const result=await send("POST","/execute",lease,machine);assert.equal(result.status,200,JSON.stringify(result.body));assert.equal(result.body.executed,true);
 const assigned=await state();assert.equal(assigned.Status,"ASSIGNED");assert.equal(assigned.AssignedBy,SYSTEM_ACTOR);assert.equal(assigned.ResponsibleLeadUserId,worker);
 assert.equal((await query('SELECT count(*)::int AS n FROM dbo."DispatchReservations" WHERE "WorkOrderId"=$1 AND "ReleasedAt" IS NULL',[wo])).rows[0].n,1);
 assert.equal((await query('SELECT count(*)::int AS n FROM dbo."WorkOrderAssignments" WHERE "WorkOrderId"=$1 AND "AssignedBy"=$2',[wo,SYSTEM_ACTOR])).rows[0].n,1);
 assert.equal((await query('SELECT count(*)::int AS n FROM dbo."Notifications" WHERE "Type"=\'WORK_ORDER_ASSIGNED\'')).rows[0].n,2);
 assert.equal((await query('SELECT count(*)::int AS n FROM dbo."OutboxEvents"')).rows[0].n,2);
 assert.equal((await query('SELECT count(*)::int AS n FROM dbo."AuditLogs" WHERE "Action"=\'AUTOMATION_DISPATCH_INTERNAL\' AND "ActorType"=\'SYSTEM\'')).rows[0].n,1);
 assert.equal((await query('SELECT "Status" FROM dbo."WorkflowActionItems" WHERE "EntityId"=$1',[wo])).rows[0].Status,"COMPLETED");
 assert.equal((await send("POST","/execute",lease,machine)).body.status,"STALE_LEASE");
 await assert.rejects(query('UPDATE dbo."WorkOrders" SET "ResponsibleLeadUserId"=$2 WHERE "Id"=$1',[other,worker]),e=>e.code==="23514");
 await assert.rejects(query('INSERT INTO dbo."WorkOrderPeople" ("WorkOrderId","UserId") VALUES ($1,$2)',[other,worker]),e=>e.code==="23514");
 const replacement="10000000-0000-0000-0000-000000000003";
 const replacementBody={assignedPartyName:"Manual replacement",responsibleLeadUserId:replacement,responsibleLeadName:"Replacement lead"};
 const reassign=(actor,body)=>withTransaction(actor,c=>assignWorkOrder(c,{id:wo,actorId:actor,body}));
 const originalTimestamp=new Date(assigned.AssignedAt).toISOString();
 await assert.rejects(reassign(supervisor,replacementBody),e=>e.code==="AUTOMATION_OVERRIDE_REQUIRED");
 await assert.rejects(reassign(supervisor,{...replacementBody,overrideAutomation:true,reason:"Fixture override",expectedAssignedAt:"2000-01-01T00:00:00Z"}),e=>e.code==="AUTOMATION_ASSIGNMENT_CHANGED");
 await assert.rejects(reassign(worker,{...replacementBody,overrideAutomation:true,reason:"Fixture override",expectedAssignedAt:originalTimestamp}),e=>e.code==="FORBIDDEN");
 assert.equal((await state()).ResponsibleLeadUserId,worker);
 const replaced=await reassign(supervisor,{...replacementBody,overrideAutomation:true,reason:"Verified supervisor override",expectedAssignedAt:originalTimestamp});
 assert.equal(replaced.ResponsibleLeadUserId,replacement);
 assert.equal((await query('SELECT count(*)::int AS n FROM dbo."WorkOrderPeople" WHERE "WorkOrderId"=$1 AND "UserId"=$2',[wo,worker])).rows[0].n,0);
 assert.equal((await query('SELECT count(*)::int AS n FROM dbo."AuditLogs" WHERE "Action"=\'AUTOMATION_DISPATCH_OVERRIDE\'')).rows[0].n,1);
 // Released original member is assignable on another order.
 await query('UPDATE dbo."WorkOrders" SET "ResponsibleLeadUserId"=$2 WHERE "Id"=$1',[other,worker]);
 await query('UPDATE dbo."WorkOrders" SET "Status"=\'COMPLETED\' WHERE "Id"=$1',[wo]);
 assert.equal((await query('SELECT count(*)::int AS n FROM dbo."DispatchReservations" WHERE "WorkOrderId"=$1 AND "ReleasedAt" IS NULL',[wo])).rows[0].n,0);
 const paused=await send("PUT","/control",{mode:"MANUAL",internalDispatchEnabled:false},auth(supervisor));assert.equal(paused.status,200);
 console.log("Protected dispatch, default shadow, approval, reservations, notification, replay, conflict guard and pause passed.");
}finally{await new Promise(r=>server.close(r));await pool.end();}
