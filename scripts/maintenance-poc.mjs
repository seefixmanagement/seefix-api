import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
if(process.env.PGDATABASE!=="seefix_shadow_test"||process.env.PGHOST!=="localhost")throw Error("Not a disposable database");
process.env.DATABASE_URL="postgresql://test:fixture-only@localhost:5432/seefix_shadow_test";process.env.DATABASE_SSLMODE="disable";
const {query,pool,withTransaction}=await import("../src/database.js");
const {executeWorkflowJob,SYSTEM_ACTOR}=await import("../src/services/automation-workflow-execution.js");
const {createCapability,activePolicy}=await import("../src/services/automation-policy-governance.js");
const {routingDecision,completionDecision,recordRoutingEvidence,createCompletionPolicy,recordCompletionSignoff}=await import("../src/services/automation-decisions.js");
const sup="10000000-0000-0000-0000-000000000002",reporter="10000000-0000-0000-0000-000000000003",skill="20000000-0000-0000-0000-000000000001",category="97000000-0000-4000-8000-000000000001";
const tx=fn=>withTransaction(sup,fn),expiry=()=>new Date(Date.now()+86400000).toISOString();
const get=async(table,id)=>(await query('SELECT * FROM dbo."'+table+'" WHERE "Id"=$1',[id])).rows[0];
const state=async(id)=> (await get("Reports",id)).Status;
const claim=async(type,id)=>{
 await query('SELECT dbo."AutomationDiscoverWorkflowJobs"()');
 await query('UPDATE dbo."AutomationWorkflowJobs" SET "Priority"=9000000 WHERE "TaskType"=$1 AND "EntityId"=$2 AND "Status"=\'PENDING\'',[type,id]);
 const owner="fixture-decision-"+randomUUID();
 const job=(await query('SELECT * FROM dbo."AutomationClaimWorkflowJob"($1,90)',[owner])).rows[0];
 assert.equal(job.TaskType,type);assert.equal(job.EntityId,id);
 return {jobId:String(job.Id),owner,attempt:job.Attempts};
};
async function image(purpose,id,hash,at=null){
 const asset=randomUUID(),publicId="fixture/"+asset;
 if(purpose==="report-image")await query('INSERT INTO dbo."ReportImages" ("ReportId","CloudinaryAssetId","PublicId","Version") VALUES ($1,$2,$3,1)',[id,asset,publicId]);
 else await query('INSERT INTO dbo."WorkOrderImages" ("WorkOrderId","ImageType","CloudinaryAssetId","PublicId","Version","CreatedAt") VALUES ($1,\'COMPLETION\',$2,$3,1,$4)',[id,asset,publicId,at]);
 await query(`INSERT INTO dbo."ImageAuthenticityChecks" ("UserId","Purpose","AssetId","PublicId","AssetVersion","Sha256","ProviderVersion","Status","EntityId","BoundAt") VALUES ($1,$2,$3,$4,1,$5,'deepai-upload-query-v2-quality','PASS',$6,now())`,[reporter,purpose,asset,publicId,hash,id]);
}
async function report({route=null,location=randomUUID(),status="PENDING_REVIEW",risk=false,screened=true}={}){
 const id=randomUUID(),requestId=route?randomUUID():null;
 await query(`INSERT INTO dbo."Reports" ("Id","ReportNo","ReporterId","Status","AgentStatus","ScopeDecision","AiRecommendedUrgency","AiCategory","AiNeedsReview","AiAnalysisCertainty","RiskImmediateDanger","RiskElectricalExposure","RiskFireOrSmokeIndicator","RiskStructuralInstabilityIndicator","RiskActiveFlooding","RiskBlockedAccessOrExit","RiskPublicAccessExposure","AssessmentJson","LocationId","PriorityScore","AgentAttemptCount")
 VALUES ($1,$2,$3,$4,'COMPLETED','Facility Issue','Low','Fixture Category',false,'High',false,$5,false,false,false,false,false,'{"assessment":{"field_safety_review_required":false}}'::jsonb,$6,25,1)`,[id,"RPT-"+id,reporter,status,risk,location]);
 if(screened)await image("report-image",id,"a".repeat(64));
 if(requestId){
  await query(`INSERT INTO dbo."MaintenanceRequests" ("Id","ReportId","Status","EffectiveCategory","EffectiveUrgency","RequiredService","RequiredCapability","ScopeOfWork","EstimatedLaborHoursMax") VALUES ($1,$2,'DRAFT','Fixture Category','Low',$3,'Fixture maintenance','Fixture exact scope',2)`,[requestId,id,"Fixture "+route]);
  await query('INSERT INTO dbo."MaintenanceRequestSkills" ("MaintenanceRequestId","SkillId","MinimumProficiencyLevel","IsRequired","IsLeadSkill") VALUES ($1,$2,3,true,true)',[requestId,skill]);
 }
 await query('INSERT INTO dbo."WorkflowActionItems" ("EntityType","EntityId","ActionType","Status") VALUES (\'REPORT\',$1,\'REVIEW_REPORT\',\'OPEN\')',[id]);
 return {id,requestId,location};
}
async function verify(r,kind,target=null){
 const current=await tx(c=>routingDecision(c,r.id));
 return tx(c=>recordRoutingEvidence(c,sup,r.id,{kind,duplicateTargetId:target,expectedRevision:current.sourceRevision,evidenceReference:"Fixture independent verification",confirmIndependentEvidence:true,expiresAt:expiry()}));
}
const execute=async(type,id)=>executeWorkflowJob(await claim(type,id));
// One deliberately simulated POC, in a disposable PostgreSQL only.
 // The ordinary production gates remain unchanged. No real image verdict,
 // institutional approval or worker qualification is claimed.
 const {prepareDemo}=await import("./bootstrap-demo.js");
 try{
  await query('ALTER TABLE dbo."Reports" ADD COLUMN IF NOT EXISTS "ClientReportId" uuid');
  await query('UPDATE dbo."Users" SET "Role"=\'ADMIN\',"Email"=\'admin.test@seefix.local\' WHERE "Id"=$1',[sup]);
  await query('INSERT INTO dbo."DamageCategories" ("Id","Name","IsActive") VALUES ($1,\'Fixture Category\',true)',[category]);
  await query('INSERT INTO dbo."CategorySkillRequirements" ("CategoryId","SkillId","MinimumProficiencyLevel","IsRequired","IsLeadSkill") VALUES ($1,$2,3,true,true)',[category,skill]);
  const demo=await tx(c=>prepareDemo(c,{runId:"poc-routine-01",confirmDemoOnly:true,confirmReviewedScopes:true,capabilities:[{category:"Fixture Category",defectCode:"fixture_routine",requiredService:"Fixture INTERNAL",requiredCapability:"Fixture maintenance",exactScopeOfWork:"Fixture exact scope",scopeConditions:"Simulated routine visual maintenance POC only; no real physical work",route:"INTERNAL",verificationMode:"VISUAL_ROUTINE",minimumImages:1,allowRoutineRework:true}]},"$2b$fixture-only"));
  const demoReporter=demo.accounts.find(x=>x.role==="REPORTER"),worker=demo.accounts.find(x=>x.role==="WORKER");
  const matrix=await activePolicy({query});assert.equal(matrix.ApprovalReference,demo.reference);
  const r=await report({route:"INTERNAL"}),clientId=randomUUID();
  // Input evidence and model output are fixture data, not real-world certification.
  await query('UPDATE dbo."Reports" SET "ReporterId"=$2,"ClientReportId"=$3,"Description"=$4 WHERE "Id"=$1',[r.id,demoReporter.id,clientId,"REGRESSION TEST "+clientId+" | Simulated routine maintenance POC"]);
  const expiresAt=new Date(Date.now()+1200000).toISOString();
  await query('UPDATE dbo."AutomationControl" SET "TestExecution"=$1::jsonb,"Revision"="Revision"+1 WHERE "Id"=1',[JSON.stringify({grantId:randomUUID(),approvalId:String(matrix.Id),approvedBy:sup,approvalReference:demo.reference,reportIds:[r.id],paths:["ROUTING","DISPATCH"],expiresAt})]);
  const proposal=await tx(c=>routingDecision(c,r.id));assert.equal(proposal.action,"INTERNAL",JSON.stringify(proposal));
  const routed=await execute("ROUTING",r.id);assert.equal(routed.executed,true,JSON.stringify(routed));assert.equal(routed.action,"INTERNAL");
  const wo=(await query('SELECT * FROM dbo."WorkOrders" WHERE "ReportId"=$1',[r.id])).rows[0];assert.equal(wo.Status,"PENDING_ASSIGNMENT");assert.equal(wo.CreatedBy,SYSTEM_ACTOR);
  // Explicit simulated readiness, limited to this disposable fixture work order.
  await query('UPDATE dbo."WorkOrders" SET "PlannedStartAt"=now()+interval \'2 minutes\',"PlannedLaborHours"=0.1,"PlannedCrewSize"=1,"UpdatedAt"=clock_timestamp() WHERE "Id"=$1',[wo.Id]);
  await query(`INSERT INTO dbo."DispatchReadiness" ("WorkOrderId","WorkOrderUpdatedAt","MaterialsReady","EquipmentReady","AccessReady","AuthorizationReady","RequiredDepartment","EvidenceReference","VerifiedBy","ExpiresAt") SELECT "Id","UpdatedAt",true,true,true,true,$2,'REGRESSION TEST: simulated readiness only',$3,$4 FROM dbo."WorkOrders" WHERE "Id"=$1`,[wo.Id,"REGRESSION TEST poc-routine-01",sup,expiresAt]);
  const {dispatchPreview}=await import("../src/services/automation-dispatch-preview.js");
  const preview=await tx(c=>dispatchPreview(c,wo.Id));assert.equal(preview.action,"RECOMMEND_INTERNAL",JSON.stringify(preview));assert.equal(preview.leadUserId,worker.id);
  const assigned=await execute("DISPATCH",wo.Id);assert.equal(assigned.executed,true,JSON.stringify(assigned));
  const final=await get("WorkOrders",wo.Id);assert.equal(final.Status,"ASSIGNED");assert.equal(final.AssignedBy,SYSTEM_ACTOR);assert.equal(final.ResponsibleLeadUserId,worker.id);
  assert.equal((await query('SELECT count(*)::int AS n FROM dbo."Notifications" WHERE "EntityId"=$1 AND "UserId"=$2 AND "Type"=\'WORK_ORDER_ASSIGNED\'',[wo.Id,worker.id])).rows[0].n,1);
  await query('UPDATE dbo."AutomationControl" SET "TestExecution"=NULL,"Revision"="Revision"+1 WHERE "Id"=1');
  const control=(await query('SELECT * FROM dbo."AutomationControl" WHERE "Id"=1')).rows[0];assert.equal(control.Mode,"SHADOW");assert.equal(control.TestExecution,null);assert.ok(["RoutingEnabled","InternalDispatchEnabled","ExternalDispatchEnabled","HybridDispatchEnabled","CompletionEnabled"].every(k=>control[k]===false));
  console.log(JSON.stringify({scope:"SINGLE_CASE_DISPOSABLE_POC",report:"SIMULATED_ASSESSED_REPORT",maintenanceRequest:"DRAFT",routing:routed.action,workOrder:"CREATED_BY_SYSTEM",dispatch:final.Status,assignedBySystem:true,selectedDedicatedTestWorker:true,notificationPersisted:true,globalMode:"SHADOW",passed:true,liveProductionActivation:false}));
 }finally{await pool.end();}
