// Disposable PostgreSQL acceptance: external assignment is not delivery.
import assert from "node:assert/strict";
if(process.env.PGDATABASE!=="seefix_shadow_test"||process.env.PGHOST!=="localhost")throw Error("Not a disposable database");
process.env.DATABASE_URL="postgresql://test:fixture-only@localhost:5432/seefix_shadow_test";
process.env.DATABASE_SSLMODE="disable";
const {query,pool,withTransaction}=await import("../../src/database.js");
const {executeWorkflowJob,SYSTEM_ACTOR}=await import("../../src/services/automation-workflow-execution.js");
const {workOrderAccess}=await import("../../src/services/work-order-access.js");
const {currentExternalDispatch,recordExternalDelivery}=await import("../../src/services/automation-external-dispatch.js");
const sup="10000000-0000-0000-0000-000000000002",coord="10000000-0000-0000-0000-000000000001",other="10000000-0000-0000-0000-000000000003";
const id="50000000-0000-0000-0000-000000000002";
const state=async()=> (await query('SELECT * FROM dbo."WorkOrders" WHERE "Id"=$1',[id])).rows[0];
const claim=async()=>{
 await query('SELECT dbo."AutomationDiscoverWorkflowJobs"()');
 await query('UPDATE dbo."AutomationWorkflowJobs" SET "Priority"=4000000 WHERE "EntityId"=$1 AND "Status"=\'PENDING\'',[id]);
 const owner="fixture-external-"+Date.now();
 const j=(await query('SELECT * FROM dbo."AutomationClaimWorkflowJob"($1,60)',[owner])).rows[0];
 assert.equal(j.EntityId,id);return {jobId:String(j.Id),owner,attempt:j.Attempts};
};
const record=(user,step,reference)=>withTransaction(user.id,c=>recordExternalDelivery(c,{id,user,step,reference}));
try{
 // Reset the external fixture only: earlier reservation test used its lead for a conflict check.
 await query(`UPDATE dbo."WorkOrders" SET "ResponsibleLeadUserId"=NULL,"PlannedStartAt"=now()+interval '1 hour',"UpdatedAt"=clock_timestamp() WHERE "Id"=$1`,[id]);
 await query(`UPDATE dbo."AutomationControl" SET "Mode"='AUTONOMOUS',"InternalDispatchEnabled"=false,"ExternalDispatchEnabled"=true,"ApprovedBy"=$1,"ApprovalReference"='Fixture institutional policy DP-001',"ExpiresAt"=now()+interval '1 day',"Revision"="Revision"+1 WHERE "Id"=1`,[sup]);
 await query(`INSERT INTO dbo."DispatchReadiness" ("WorkOrderId","WorkOrderUpdatedAt","MaterialsReady","EquipmentReady","AccessReady","AuthorizationReady","EvidenceReference","VerifiedBy","ExpiresAt") SELECT "Id","UpdatedAt",true,true,true,true,'fixture',$2,now()+interval '1 day' FROM dbo."WorkOrders" WHERE "Id"=$1`,[id,sup]);
 const pending=await claim();
 assert.equal((await executeWorkflowJob(pending)).status,"WAITING_DEPENDENCY");
 assert.equal((await state()).Status,"PENDING_ASSIGNMENT");
 await query(`INSERT INTO dbo."ExternalCoordination" ("WorkOrderId","ProcurementOutcomeId","WorkOrderUpdatedAt","CoordinatorUserId","DeliveryChannel","EvidenceReference","VerifiedBy","ExpiresAt") SELECT "Id","ProcurementOutcomeId","UpdatedAt",$2,'DIRECT_COORDINATION','fixture verified coordinator',$3,now()+interval '1 day' FROM dbo."WorkOrders" WHERE "Id"=$1`,[id,coord,sup]);
 const lease=await claim(),r=await executeWorkflowJob(lease);
 assert.equal(r.executed,true,JSON.stringify(r));assert.equal(r.deliveryStatus,"PENDING_DELIVERY");
 const assigned=await state();assert.equal(assigned.Status,"ASSIGNED");assert.equal(assigned.AssignedPartyName,"Fixture Contractor");assert.equal(assigned.ResponsibleLeadName,"Fixture External Lead");assert.equal(assigned.ResponsibleLeadUserId,null);assert.equal(assigned.AssignedBy,SYSTEM_ACTOR);
 assert.equal((await currentExternalDispatch({query},id)).CoordinatorUserId,coord);
 const actor={id:coord,role:"WORKER"},stranger={id:other,role:"WORKER"};
 assert.equal((await workOrderAccess(id,actor,{readOnly:true})).accessMode,"COORDINATE");
 await assert.rejects(workOrderAccess(id,actor),e=>e.code==="FORBIDDEN");
 await assert.rejects(workOrderAccess(id,stranger,{readOnly:true}),e=>e.code==="FORBIDDEN");
 await assert.rejects(record(stranger,"DELIVERED","fixture"),e=>e.code==="FORBIDDEN");
 await assert.rejects(record(actor,"ACKNOWLEDGED","fixture"),e=>e.code==="AUTOMATION_EXTERNAL_SEQUENCE");
 await assert.rejects(query('UPDATE dbo."WorkOrders" SET "Status"=\'IN_PROGRESS\' WHERE "Id"=$1',[id]),e=>e.code==="23514");
 assert.equal((await record(actor,"DELIVERED","Fixture delivery reference")).Status,"DELIVERED");
 await assert.rejects(query('UPDATE dbo."WorkOrders" SET "Status"=\'IN_PROGRESS\' WHERE "Id"=$1',[id]),e=>e.code==="23514");
 assert.equal((await record(actor,"ACKNOWLEDGED","Fixture acknowledgment reference")).Status,"ACKNOWLEDGED");
 assert.equal((await workOrderAccess(id,actor)).accessMode,"OPERATE");
 await query('UPDATE dbo."WorkOrders" SET "Status"=\'IN_PROGRESS\' WHERE "Id"=$1',[id]);
 assert.equal((await executeWorkflowJob(lease)).status,"STALE_LEASE");
 assert.equal((await query('SELECT count(*)::int AS n FROM dbo."ExternalDispatches" WHERE "WorkOrderId"=$1',[id])).rows[0].n,1);
 assert.equal((await query('SELECT count(*)::int AS n FROM dbo."AuditLogs" WHERE "EntityId"=$1 AND "Action" IN (\'AUTOMATION_DISPATCH_EXTERNAL\',\'AUTOMATION_EXTERNAL_DELIVERED\',\'AUTOMATION_EXTERNAL_ACKNOWLEDGED\')',[id])).rows[0].n,3);
 // Independent registered-lead scenario: physical lead and operator need not be the same person.
 const id2="50000000-0000-0000-0000-000000000022",review2="30000000-0000-0000-0000-000000000022",request2="40000000-0000-0000-0000-000000000022",handoff2="60000000-0000-0000-0000-000000000022",outcome2="70000000-0000-0000-0000-000000000022";
 await query('INSERT INTO dbo."MaintenanceReviews" ("Id","Status","Decision","FinalUrgency") VALUES ($1,\'COMPLETED\',\'PROCUREMENT\',\'Low\')',[review2]);
 await query('INSERT INTO dbo."ProcurementHandoffs" ("Id","MaintenanceReviewId","Status") VALUES ($1,$2,\'COMPLETED\')',[handoff2,review2]);
 await query(`INSERT INTO dbo."ProcurementOutcomes" ("Id","MaintenanceRequestId","ProcurementHandoffId","ExecutionType","AssignedPartyName","ResponsibleLeadUserId","ResponsibleLeadName","ResponsibleLeadEmail") VALUES ($1,$2,$3,'AGENCY','Fixture registered agency',$4,'Fixture registered lead','lead@example.invalid')`,[outcome2,request2,handoff2,other]);
 await query(`INSERT INTO dbo."WorkOrders" ("Id","WorkOrderNo","ReportId","Status","ExecutionType","RouteType","MaintenanceReviewId","MaintenanceRequestId","ProcurementOutcomeId","PlannedStartAt","PlannedLaborHours","PlannedCrewSize")
 VALUES ($1,'WO-REGISTERED-EXTERNAL',$2,'PENDING_ASSIGNMENT','AGENCY','PROCUREMENT',$3,$4,$5,now()+interval '1 hour',2,1)`,[id2,assigned.ReportId,review2,request2,outcome2]);
 await query(`INSERT INTO dbo."DispatchReadiness" ("WorkOrderId","WorkOrderUpdatedAt","MaterialsReady","EquipmentReady","AccessReady","AuthorizationReady","EvidenceReference","VerifiedBy","ExpiresAt") SELECT "Id","UpdatedAt",true,true,true,true,'fixture',$2,now()+interval '1 day' FROM dbo."WorkOrders" WHERE "Id"=$1`,[id2,sup]);
 await query(`INSERT INTO dbo."ExternalCoordination" ("WorkOrderId","ProcurementOutcomeId","WorkOrderUpdatedAt","CoordinatorUserId","DeliveryChannel","EvidenceReference","VerifiedBy","ExpiresAt") SELECT "Id","ProcurementOutcomeId","UpdatedAt",$2,'DOCUMENT','fixture separate coordinator',$3,now()+interval '1 day' FROM dbo."WorkOrders" WHERE "Id"=$1`,[id2,coord,sup]);
 await query('SELECT dbo."AutomationDiscoverWorkflowJobs"()');
 await query('UPDATE dbo."AutomationWorkflowJobs" SET "Priority"=4000000 WHERE "EntityId"=$1 AND "Status"=\'PENDING\'',[id2]);
 const j=(await query('SELECT * FROM dbo."AutomationClaimWorkflowJob"($1,60)',['registered-external-fixture'])).rows[0];
 assert.equal(j.EntityId,id2);
 assert.equal((await executeWorkflowJob({jobId:String(j.Id),owner:'registered-external-fixture',attempt:j.Attempts})).executed,true);
 const assigned2=(await query('SELECT * FROM dbo."WorkOrders" WHERE "Id"=$1',[id2])).rows[0];
 assert.equal(assigned2.ResponsibleLeadUserId,other);assert.equal(assigned2.AssignedPartyName,"Fixture registered agency");
 assert.equal((await currentExternalDispatch({query},id2)).CoordinatorUserId,coord);
 console.log("External name-only and registered outcomes, coordinator wait/resume, assignment, delivery, acknowledgment, access and idempotency passed.");
}finally{await pool.end();}
