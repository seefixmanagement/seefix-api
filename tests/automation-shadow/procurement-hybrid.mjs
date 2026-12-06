import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
import express from "express";
import {once} from "node:events";
if(process.env.PGDATABASE!=="seefix_shadow_test"||process.env.PGHOST!=="localhost")throw Error("Not a disposable database");
process.env.DATABASE_URL="postgresql://test:fixture-only@localhost:5432/seefix_shadow_test";process.env.DATABASE_SSLMODE="disable";process.env.JWT_SECRET="fixture-only-jwt-secret-not-production-1234567890";
const {query,pool,withTransaction}=await import("../../src/database.js");
const {default:router}=await import("../../src/routes/procurement.js");
const {signAccessToken}=await import("../../src/middleware/auth.js");
const {errorHandler}=await import("../../src/middleware/errors.js");
const {dispatchPreview}=await import("../../src/services/automation-dispatch-preview.js");
const {saveHybridPlan,resetExternalDispatch}=await import("../../src/services/automation-hybrid-dispatch.js");
const {executeWorkflowJob,SYSTEM_ACTOR}=await import("../../src/services/automation-workflow-execution.js");
const {recordExternalDelivery,currentExternalDispatch}=await import("../../src/services/automation-external-dispatch.js");
const {runSafetyOnce,recordEvidenceReview}=await import("../../src/services/automation-observability.js");
const {presentReport}=await import("../../src/services/report-presentation.js");
const app=express();app.use(express.json());app.use("/procurement",router);app.use(errorHandler);
const server=app.listen(0,"127.0.0.1");await once(server,"listening");
const base="http://127.0.0.1:"+server.address().port+"/procurement";
const sup="10000000-0000-0000-0000-000000000002",skill="20000000-0000-0000-0000-000000000001",proc=randomUUID(),worker=randomUUID(),coordinator=randomUUID();
const tx=fn=>withTransaction(sup,fn);
const call=async(id,body,actor=proc)=>{const role=actor===proc?"PROCUREMENT":"MAINTENANCE_SUPERVISOR";const r=await fetch(base+"/handoffs/"+id+"/outcome",{method:"POST",headers:{"Content-Type":"application/json",Authorization:"Bearer "+signAccessToken({id:actor,role,email:actor+"@example.invalid"},0)},body:JSON.stringify(body)});return {status:r.status,body:await r.json()};};
const claim=async(id)=>{await query('SELECT dbo."AutomationDiscoverWorkflowJobs"()');await query('UPDATE dbo."AutomationWorkflowJobs" SET "Priority"=10000000 WHERE "TaskType"=\'DISPATCH\' AND "EntityId"=$1 AND "Status"=\'PENDING\'',[id]);const owner="hybrid-fixture-"+randomUUID();const j=(await query('SELECT * FROM dbo."AutomationClaimWorkflowJob"($1,90)',[owner])).rows[0];assert.equal(j.EntityId,id);return {jobId:String(j.Id),owner,attempt:j.Attempts};};
try{
 for(const [id,role] of [[proc,"PROCUREMENT"],[worker,"WORKER"],[coordinator,"WORKER"]])await query('INSERT INTO dbo."Users" ("Id","FullName","Email","Role","IsActive","PasswordHash","EmailVerificationRequired") VALUES ($1,$2,$3,$4,true,\'fixture\',false)',[id,role+" fixture",id+"@example.invalid",role]);
 const h=(await query(`SELECT ph.* FROM dbo."ProcurementHandoffs" ph JOIN dbo."MaintenanceRequests" mr ON mr."Id"=ph."MaintenanceRequestId" WHERE mr."RequiredService"='Fixture PROCUREMENT' ORDER BY ph."Id" LIMIT 1`)).rows[0];assert.ok(h);
 const body={executionType:"CONTRACTOR",assignedPartyName:"Fixture approved contractor",responsibleLeadName:"Fixture external lead",responsibleLeadEmail:"external@example.invalid",plannedStartAt:new Date(Date.now()+3600000).toISOString(),plannedDeadlineAt:new Date(Date.now()+10800000).toISOString(),plannedCrewSize:2,agreedDurationDays:1};
 assert.equal((await call(h.Id,body,sup)).status,403);
 const clarification=(await query('INSERT INTO dbo."ProcurementClarifications" ("ProcurementHandoffId","Status") VALUES ($1,\'OPEN\') RETURNING "Id"',[h.Id])).rows[0].Id;
 assert.equal((await call(h.Id,body)).status,409);
 await query('UPDATE dbo."ProcurementClarifications" SET "Status"=\'ANSWERED\' WHERE "Id"=$1',[clarification]);
 assert.equal((await call(h.Id,{...body,referenceDocumentId:randomUUID()})).status,400);
 const doc=(await query('INSERT INTO dbo."ProcurementDocuments" ("ProcurementHandoffId") VALUES ($1) RETURNING "Id"',[h.Id])).rows[0].Id;
 const saved=await call(h.Id,{...body,referenceDocumentId:doc});assert.equal(saved.status,201,JSON.stringify(saved.body));const order=saved.body.workOrder.workOrder;
 assert.equal(order.Status,"PENDING_ASSIGNMENT");assert.equal(order.AssignedPartyName,body.assignedPartyName);
 const replay=await call(h.Id,body);assert.equal(replay.status,201);assert.equal(replay.body.workOrder.workOrder.Id,order.Id);assert.equal(replay.body.outcome.Id,saved.body.outcome.Id);
 const expiry=new Date(Date.now()+86400000).toISOString();
 await query(`INSERT INTO dbo."DispatchReadiness" ("WorkOrderId","WorkOrderUpdatedAt","MaterialsReady","EquipmentReady","AccessReady","AuthorizationReady","EvidenceReference","VerifiedBy","ExpiresAt") SELECT "Id","UpdatedAt",true,true,true,true,'fixture',$2,$3 FROM dbo."WorkOrders" WHERE "Id"=$1`,[order.Id,sup,expiry]);
 await query(`INSERT INTO dbo."ExternalCoordination" ("WorkOrderId","ProcurementOutcomeId","WorkOrderUpdatedAt","CoordinatorUserId","DeliveryChannel","EvidenceReference","VerifiedBy","ExpiresAt") SELECT "Id","ProcurementOutcomeId","UpdatedAt",$2,'DOCUMENT','fixture',$3,$4 FROM dbo."WorkOrders" WHERE "Id"=$1`,[order.Id,coordinator,sup,expiry]);
 const rev=(await query('SELECT "UpdatedAt"::text AS rev FROM dbo."WorkOrders" WHERE "Id"=$1',[order.Id])).rows[0].rev;
 await tx(c=>saveHybridPlan(c,sup,order.Id,{internalCrewSize:1,evidenceReference:"Fixture approved internal support",confirmApprovedScope:true,expectedRevision:rev,expiresAt:expiry}));
 // No qualified internal crew -> never fall back to a plain external assignment.
 let preview=await tx(c=>dispatchPreview(c,order.Id));assert.notEqual(preview.action,"RECOMMEND_EXTERNAL");
 await query(`INSERT INTO dbo."WorkerQualifications" ("UserId","SkillId","Proficiency","EvidenceReference","VerifiedBy","ExpiresAt") VALUES ($1,$2,4,'fixture',$3,$4)`,[worker,skill,sup,expiry]);
 await query(`INSERT INTO dbo."WorkerAvailability" ("UserId","AvailableFrom","AvailableUntil","RecordedBy") VALUES ($1,now(),$2,$3)`,[worker,expiry,sup]);
 const matrix=(await query('SELECT * FROM dbo."PolicyApprovals" WHERE "Active"')).rows[0];
 await query(`UPDATE dbo."AutomationControl" SET "Mode"='AUTONOMOUS',"RoutingEnabled"=false,"CompletionEnabled"=false,"InternalDispatchEnabled"=false,"ExternalDispatchEnabled"=false,"HybridDispatchEnabled"=true,"ApprovedBy"=$1,"ApprovalReference"=$2,"ExpiresAt"=$3,"Revision"="Revision"+1 WHERE "Id"=1`,[sup,matrix.ApprovalReference,expiry]);
 preview=await tx(c=>dispatchPreview(c,order.Id));assert.equal(preview.action,"RECOMMEND_HYBRID",JSON.stringify(preview));
 const lease=await claim(order.Id),result=await executeWorkflowJob(lease);assert.equal(result.executed,true,JSON.stringify(result));
 const assigned=(await query('SELECT * FROM dbo."WorkOrders" WHERE "Id"=$1',[order.Id])).rows[0];assert.equal(assigned.AssignedPartyName,body.assignedPartyName);assert.equal(assigned.AssignedBy,SYSTEM_ACTOR);
 const d=await currentExternalDispatch({query},order.Id);assert.ok(d.InternalLeadUserId);assert.equal(d.CoordinatorUserId,coordinator);assert.equal(d.Status,"PENDING_DELIVERY");
 assert.equal((await query('SELECT count(*)::int n FROM dbo."DispatchReservations" WHERE "WorkOrderId"=$1 AND "ReleasedAt" IS NULL',[order.Id])).rows[0].n,1);
 await assert.rejects(query('UPDATE dbo."WorkOrders" SET "Status"=\'IN_PROGRESS\' WHERE "Id"=$1',[order.Id]),e=>e.code==="23514");
 await withTransaction(coordinator,c=>recordExternalDelivery(c,{id:order.Id,user:{id:coordinator,role:"WORKER"},step:"DELIVERED",reference:"Fixture actual delivery"}));
 await assert.rejects(tx(c=>resetExternalDispatch(c,sup,order.Id,{dispatchId:String(d.Id),reason:"Fixture reset"})),e=>e.code==="VALIDATION_ERROR");
 const reset=await tx(c=>resetExternalDispatch(c,sup,order.Id,{dispatchId:String(d.Id),reason:"Fixture cancellation documented",confirmExternalCancellation:true}));
 assert.equal(reset.Status,"PENDING_ASSIGNMENT");assert.equal(await currentExternalDispatch({query},order.Id),null);
 assert.equal((await query('SELECT count(*)::int n FROM dbo."DispatchReservations" WHERE "WorkOrderId"=$1 AND "ReleasedAt" IS NULL',[order.Id])).rows[0].n,0);
 assert.equal((await tx(c=>dispatchPreview(c,order.Id))).action,"WAIT_DEPENDENCY");
 assert.equal((await executeWorkflowJob(lease)).status,"STALE_LEASE");
 // Assisted mode may record a recommendation but may not mutate the order.
 await query(`UPDATE dbo."AutomationControl" SET "Mode"='ASSISTED',"HybridDispatchEnabled"=false,"Revision"="Revision"+1 WHERE "Id"=1`);
 const advice=await executeWorkflowJob(await claim(order.Id));assert.ok(["HUMAN_REVIEW_REQUIRED","WAITING_DEPENDENCY"].includes(advice.status));
 assert.equal((await query('SELECT "Status" FROM dbo."WorkOrders" WHERE "Id"=$1',[order.Id])).rows[0].Status,"PENDING_ASSIGNMENT");
 assert.ok((await query('SELECT 1 FROM dbo."AutomationJobAdvice" a JOIN dbo."AutomationWorkflowJobs" j ON j."Id"=a."JobId" WHERE j."EntityId"=$1 AND a."Mode"=\'ASSISTED\'',[order.Id])).rowCount>0);
 // A provisional text safety concern may be processed without any model call.
 const hazard=(await query(`SELECT "Id" FROM dbo."Reports" WHERE "Status" IN ('SUBMITTED','PENDING_REVIEW') AND "AgentStatus"<>'COMPLETED' LIMIT 1`)).rows[0];
 if(hazard){
  await query(`UPDATE dbo."Reports" SET "Description"='sparking exposed live wire' WHERE "Id"=$1`,[hazard.Id]);
  for(let i=0;i<100;i++){const result=await tx(runSafetyOnce);if(result.status==="IDLE")break;}
  assert.ok((await query('SELECT 1 FROM dbo."SafetyEscalations" WHERE "ReportId"=$1 AND "Signal"=\'REPORTER_TEXT\'',[hazard.Id])).rowCount);
 }
 const a=presentReport({Status:"NO_ACTION",ReviewedBy:SYSTEM_ACTOR});assert.equal(a.decisionSource,"AUTOMATED_POLICY");assert.match(a.screening.message,/approved maintenance policy/);
 const rejected=(await query(`SELECT "Id"::text AS id FROM dbo."ImageAuthenticityChecks" WHERE "Status"<>'PASS' LIMIT 1`)).rows[0];
 if(rejected){const reviewed=await tx(c=>recordEvidenceReview(c,sup,rejected.id,{disposition:"REPLACE_REQUIRED",evidenceReference:"Fixture supervisor review"}));assert.equal(reviewed.Disposition,"REPLACE_REQUIRED");assert.notEqual((await query('SELECT "Status" FROM dbo."ImageAuthenticityChecks" WHERE "Id"=$1',[rejected.id])).rows[0].Status,"PASS");}
 console.log("Manual Procurement RBAC, clarification, document validation, atomic idempotent outcome, hybrid reservation and audited external reset passed.");
}finally{server.closeAllConnections();await new Promise(r=>server.close(r));await pool.end();}
