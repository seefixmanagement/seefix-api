// Disposable PostgreSQL acceptance: external assignment is not delivery.
import assert from "node:assert/strict";
if(process.env.PGDATABASE!=="seefix_shadow_test"||process.env.PGHOST!=="localhost")throw Error("Not a disposable database");
process.env.DATABASE_URL="postgresql://test:fixture-only@localhost:5432/seefix_shadow_test";
process.env.DATABASE_SSLMODE="disable";
const {query,pool,withTransaction}=await import("../../src/database.js");
const {executeWorkflowJob,SYSTEM_ACTOR}=await import("../../src/services/v3-workflow-execution.js");
const {workOrderAccess}=await import("../../src/services/work-order-access.js");
const {currentExternalDispatch,recordExternalDelivery}=await import("../../src/services/v3-external-dispatch.js");
const sup="10000000-0000-0000-0000-000000000002",coord="10000000-0000-0000-0000-000000000001",other="10000000-0000-0000-0000-000000000003";
const id="50000000-0000-0000-0000-000000000002";
const state=async()=> (await query('SELECT * FROM dbo."WorkOrders" WHERE "Id"=$1',[id])).rows[0];
const claim=async()=>{
 await query('SELECT dbo."V3DiscoverWorkflowJobs"()');
 await query('UPDATE dbo."V3WorkflowJobs" SET "Priority"=4000000 WHERE "EntityId"=$1 AND "Status"=\'PENDING\'',[id]);
 const owner="fixture-external-"+Date.now();
 const j=(await query('SELECT * FROM dbo."V3ClaimWorkflowJob"($1,60)',[owner])).rows[0];
 assert.equal(j.EntityId,id);return {jobId:String(j.Id),owner,attempt:j.Attempts};
};
const record=(user,step,reference)=>withTransaction(user.id,c=>recordExternalDelivery(c,{id,user,step,reference}));
try{
 // Reset the external fixture only: earlier reservation test used its lead for a conflict check.
 await query(`UPDATE dbo."WorkOrders" SET "ResponsibleLeadUserId"=NULL,"PlannedStartAt"=now()+interval '1 hour',"UpdatedAt"=clock_timestamp() WHERE "Id"=$1`,[id]);
 await query(`UPDATE dbo."V3AutomationControl" SET "Mode"='AUTONOMOUS',"InternalDispatchEnabled"=false,"ExternalDispatchEnabled"=true,"ApprovedBy"=$1,"ApprovalReference"='fixture external policy',"ExpiresAt"=now()+interval '1 day',"Revision"="Revision"+1 WHERE "Id"=1`,[sup]);
 await query(`INSERT INTO dbo."V3DispatchReadiness" ("WorkOrderId","WorkOrderUpdatedAt","MaterialsReady","EquipmentReady","AccessReady","AuthorizationReady","EvidenceReference","VerifiedBy","ExpiresAt") SELECT "Id","UpdatedAt",true,true,true,true,'fixture',$2,now()+interval '1 day' FROM dbo."WorkOrders" WHERE "Id"=$1`,[id,sup]);
 const pending=await claim();
 assert.equal((await executeWorkflowJob(pending)).status,"WAITING_DEPENDENCY");
 assert.equal((await state()).Status,"PENDING_ASSIGNMENT");
 await query(`INSERT INTO dbo."V3ExternalCoordination" ("WorkOrderId","ProcurementOutcomeId","WorkOrderUpdatedAt","CoordinatorUserId","DeliveryChannel","EvidenceReference","VerifiedBy","ExpiresAt") SELECT "Id","ProcurementOutcomeId","UpdatedAt",$2,'DIRECT_COORDINATION','fixture verified coordinator',$3,now()+interval '1 day' FROM dbo."WorkOrders" WHERE "Id"=$1`,[id,coord,sup]);
 const lease=await claim(),r=await executeWorkflowJob(lease);
 assert.equal(r.executed,true,JSON.stringify(r));assert.equal(r.deliveryStatus,"PENDING_DELIVERY");
 const assigned=await state();assert.equal(assigned.Status,"ASSIGNED");assert.equal(assigned.AssignedPartyName,"Fixture Contractor");assert.equal(assigned.ResponsibleLeadName,"Fixture External Lead");assert.equal(assigned.ResponsibleLeadUserId,null);assert.equal(assigned.AssignedBy,SYSTEM_ACTOR);
 assert.equal((await currentExternalDispatch({query},id)).CoordinatorUserId,coord);
 const actor={id:coord,role:"WORKER"},stranger={id:other,role:"WORKER"};
 assert.equal((await workOrderAccess(id,actor,{readOnly:true})).accessMode,"COORDINATE");
 await assert.rejects(workOrderAccess(id,actor),e=>e.code==="FORBIDDEN");
 await assert.rejects(workOrderAccess(id,stranger,{readOnly:true}),e=>e.code==="FORBIDDEN");
 await assert.rejects(record(stranger,"DELIVERED","fixture"),e=>e.code==="FORBIDDEN");
 await assert.rejects(record(actor,"ACKNOWLEDGED","fixture"),e=>e.code==="V3_EXTERNAL_SEQUENCE");
 await assert.rejects(query('UPDATE dbo."WorkOrders" SET "Status"=\'IN_PROGRESS\' WHERE "Id"=$1',[id]),e=>e.code==="23514");
 assert.equal((await record(actor,"DELIVERED","Fixture delivery reference")).Status,"DELIVERED");
 await assert.rejects(query('UPDATE dbo."WorkOrders" SET "Status"=\'IN_PROGRESS\' WHERE "Id"=$1',[id]),e=>e.code==="23514");
 assert.equal((await record(actor,"ACKNOWLEDGED","Fixture acknowledgment reference")).Status,"ACKNOWLEDGED");
 assert.equal((await workOrderAccess(id,actor)).accessMode,"OPERATE");
 await query('UPDATE dbo."WorkOrders" SET "Status"=\'IN_PROGRESS\' WHERE "Id"=$1',[id]);
 assert.equal((await executeWorkflowJob(lease)).status,"STALE_LEASE");
 assert.equal((await query('SELECT count(*)::int AS n FROM dbo."V3ExternalDispatches" WHERE "WorkOrderId"=$1',[id])).rows[0].n,1);
 assert.equal((await query('SELECT count(*)::int AS n FROM dbo."AuditLogs" WHERE "EntityId"=$1 AND "Action" IN (\'V3_DISPATCH_EXTERNAL\',\'V3_EXTERNAL_DELIVERED\',\'V3_EXTERNAL_ACKNOWLEDGED\')',[id])).rows[0].n,3);
 console.log("External outcome, coordinator wait/resume, assignment, delivery, acknowledgment, access and idempotency passed.");
}finally{await pool.end();}
