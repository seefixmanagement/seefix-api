// Real concurrent business execution on disposable PostgreSQL only.
import assert from "node:assert/strict";
if(process.env.PGDATABASE!=="seefix_shadow_test"||process.env.PGHOST!=="localhost")throw Error("Not a disposable database");
process.env.DATABASE_URL="postgresql://test:fixture-only@localhost:5432/seefix_shadow_test";
process.env.DATABASE_SSLMODE="disable";
const {query,pool}=await import("../../src/database.js");
const {executeWorkflowJob}=await import("../../src/services/automation-workflow-execution.js");
const {workOrderAccess}=await import("../../src/services/work-order-access.js");
const sup="10000000-0000-0000-0000-000000000002",skill="20000000-0000-0000-0000-000000000001";
const workers=["92000000-0000-4000-8000-000000000001","92000000-0000-4000-8000-000000000002"];
const orders=["93000000-0000-4000-8000-000000000001","93000000-0000-4000-8000-000000000002"];
const reports=["94000000-0000-4000-8000-000000000001","94000000-0000-4000-8000-000000000002"];
const reviews=["95000000-0000-4000-8000-000000000001","95000000-0000-4000-8000-000000000002"];
const requests=["96000000-0000-4000-8000-000000000001","96000000-0000-4000-8000-000000000002"];
const claim=async owner=>{
 const j=(await query('SELECT * FROM dbo."AutomationClaimWorkflowJob"($1,60)',[owner])).rows[0];
 assert.ok(orders.includes(j.EntityId));return {jobId:String(j.Id),owner,attempt:j.Attempts,entity:j.EntityId};
};
const discover=async()=>{
 await query('SELECT dbo."AutomationDiscoverWorkflowJobs"()');
 await query('UPDATE dbo."AutomationWorkflowJobs" SET "Priority"=3000000 WHERE "EntityId"=ANY($1::uuid[]) AND "Status"=\'PENDING\'',[orders]);
};
try{
 // Previous tests use other users; avoid accidentally matching them.
 await query('UPDATE dbo."WorkerAvailability" SET "RevokedAt"=now() WHERE "RevokedAt" IS NULL');
 for(const id of workers){
  await query(`INSERT INTO dbo."Users" ("Id","FullName","Role","Email","IsActive","DepartmentOrTrade") VALUES ($1,$2,'WORKER',$3,true,'Fixture Electrical')`,[id,"Fixture crew "+id.slice(-1),id+"@example.invalid"]);
  await query(`INSERT INTO dbo."WorkerQualifications" ("UserId","SkillId","Proficiency","EvidenceReference","VerifiedBy","ExpiresAt") VALUES ($1,$2,5,'fixture',$3,now()+interval '1 day')`,[id,skill,sup]);
  await query(`INSERT INTO dbo."WorkerAvailability" ("UserId","AvailableFrom","AvailableUntil","RecordedBy") VALUES ($1,now(),now()+interval '1 day',$2)`,[id,sup]);
 }
 for(let i=0;i<orders.length;i++){
  await query(`INSERT INTO dbo."Reports" ("Id","ReportNo","Status","AgentStatus","ScopeDecision","AiRecommendedUrgency","AiNeedsReview","RiskImmediateDanger","RiskElectricalExposure","RiskFireOrSmokeIndicator","RiskStructuralInstabilityIndicator","RiskActiveFlooding","RiskBlockedAccessOrExit","RiskPublicAccessExposure","ReporterId") VALUES ($1,$2,'PENDING_REVIEW','COMPLETED','Facility Issue','Low',false,false,false,false,false,false,false,false,$3)`,[reports[i],"RPT-CONCURRENT-"+i,sup]);
  await query('INSERT INTO dbo."MaintenanceRequests" ("Id","ReportId","Status") VALUES ($1,$2,\'AUTHORIZED\')',[requests[i],reports[i]]);
  await query('INSERT INTO dbo."MaintenanceReviews" ("Id","Status","Decision","FinalUrgency") VALUES ($1,\'COMPLETED\',\'INTERNAL\',\'Low\')',[reviews[i]]);
  await query('INSERT INTO dbo."MaintenanceRequestSkills" ("MaintenanceRequestId","SkillId","MinimumProficiencyLevel","IsRequired","IsLeadSkill") VALUES ($1,$2,3,true,true)',[requests[i],skill]);
  await query(`INSERT INTO dbo."WorkOrders" ("Id","WorkOrderNo","ReportId","Status","ExecutionType","RouteType","MaintenanceReviewId","MaintenanceRequestId","PlannedStartAt","PlannedLaborHours","PlannedCrewSize") VALUES ($1,$2,$3,'PENDING_ASSIGNMENT','INTERNAL','INTERNAL',$4,$5,now()+interval '1 hour',2,2)`,[orders[i],"WO-CONCURRENT-"+i,reports[i],reviews[i],requests[i]]);
  await query(`INSERT INTO dbo."DispatchReadiness" ("WorkOrderId","WorkOrderUpdatedAt","MaterialsReady","EquipmentReady","AccessReady","AuthorizationReady","EvidenceReference","VerifiedBy","ExpiresAt","RequiredDepartment") SELECT "Id","UpdatedAt",true,true,true,true,'fixture',$2,now()+interval '1 day','Fixture Electrical' FROM dbo."WorkOrders" WHERE "Id"=$1`,[orders[i],sup]);
 }
 await query(`UPDATE dbo."AutomationControl" SET "Mode"='AUTONOMOUS',"InternalDispatchEnabled"=true,"ApprovedBy"=$1,"ApprovalReference"='Fixture institutional policy DP-001',"ExpiresAt"=now()+interval '1 day',"Revision"="Revision"+1 WHERE "Id"=1`,[sup]);
 await discover();
 // Claim both different orders before either executes; the actual execution is concurrent.
 const a=await claim("fixture-concurrent-a"),b=await claim("fixture-concurrent-b");
 assert.notEqual(a.entity,b.entity);
 const results=await Promise.all([executeWorkflowJob(a),executeWorkflowJob(b)]);
 assert.equal(results.filter(x=>x.executed===true).length,1,JSON.stringify(results));
 const winner=results.find(x=>x.executed===true).workOrderId,loser=orders.find(x=>x!==winner);
 const current=(await query('SELECT "Id","Status" FROM dbo."WorkOrders" WHERE "Id"=ANY($1::uuid[])',[orders])).rows;
 assert.equal(current.find(x=>x.Id===winner).Status,"ASSIGNED");
 assert.equal(current.find(x=>x.Id===loser).Status,"PENDING_ASSIGNMENT");
 const assigned=(await query('SELECT "ResponsibleLeadUserId","AssignedPartyName" FROM dbo."WorkOrders" WHERE "Id"=$1',[winner])).rows[0];
 assert.equal(assigned.AssignedPartyName,"Fixture Electrical maintenance crew");
 const member=workers.find(x=>x!==assigned.ResponsibleLeadUserId);
 assert.equal((await workOrderAccess(winner,{id:member,role:"WORKER"},{readOnly:true})).accessMode,"READ_ONLY");
 await assert.rejects(workOrderAccess(winner,{id:member,role:"WORKER"}),e=>e.code==="FORBIDDEN");
 await assert.rejects(workOrderAccess(winner,{id:"10000000-0000-0000-0000-000000000001",role:"WORKER"},{readOnly:true}),e=>e.code==="FORBIDDEN");
 const reservations=(await query('SELECT "WorkOrderId","UserId" FROM dbo."DispatchReservations" WHERE "UserId"=ANY($1::uuid[]) AND "ReleasedAt" IS NULL',[workers])).rows;
 assert.equal(reservations.length,2);assert.ok(reservations.every(x=>x.WorkOrderId===winner));
 await discover();
 const pending=await claim("fixture-concurrent-wait");assert.equal(pending.entity,loser);
 assert.equal((await executeWorkflowJob(pending)).status,"WAITING_DEPENDENCY");
 await query('UPDATE dbo."WorkOrders" SET "Status"=\'COMPLETED\' WHERE "Id"=$1',[winner]);
 assert.equal((await query('SELECT count(*)::int AS n FROM dbo."DispatchReservations" WHERE "WorkOrderId"=$1 AND "ReleasedAt" IS NULL',[winner])).rows[0].n,0);
 await assert.rejects(workOrderAccess(winner,{id:member,role:"WORKER"},{readOnly:true}),e=>e.code==="FORBIDDEN");
 await discover();
 const resume=await claim("fixture-concurrent-resume");assert.equal(resume.entity,loser);
 assert.equal((await executeWorkflowJob(resume)).executed,true);
 assert.equal((await query('SELECT count(*)::int AS n FROM dbo."DispatchReservations" WHERE "WorkOrderId"=$1 AND "ReleasedAt" IS NULL',[loser])).rows[0].n,2);
 console.log("Concurrent real dispatch, exclusive multi-worker reservations, completion release and waiting order resume passed.");
}finally{await pool.end();}
