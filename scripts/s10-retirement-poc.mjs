import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
import express from "express";
import {once} from "node:events";
if(process.env.PGDATABASE!=="seefix_shadow_test"||process.env.PGHOST!=="localhost")throw Error("Not a disposable database");
process.env.DATABASE_URL="postgresql://test:fixture-only@localhost:5432/seefix_shadow_test";process.env.DATABASE_SSLMODE="disable";
process.env.JWT_SECRET="s10-fixture-only-jwt-secret-not-production-123456789";
process.env.AUTOMATION_EXECUTION_ENABLED="on";
process.env.AUTOMATION_EXECUTION_KEY="s10-fixture-only-execution-secret-not-production-123456";
const {query,pool,withTransaction}=await import("../src/database.js");
const {executeWorkflowJob,SYSTEM_ACTOR}=await import("../src/services/automation-workflow-execution.js");
const {createCapability,activePolicy}=await import("../src/services/automation-policy-governance.js");
const {routingDecision,executeDecision,completionDecision,recordRoutingEvidence,createCompletionPolicy,recordCompletionSignoff}=await import("../src/services/automation-decisions.js");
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
// S10 uses the actual API control routes and the existing durable executor.
const {default:workflowRouter}=await import("../src/routes/automation-workflow.js");
const {default:policyRouter}=await import("../src/routes/automation-policies.js");
const {default:decisionRouter}=await import("../src/routes/automation-decisions.js");
const {signAccessToken}=await import("../src/middleware/auth.js");
const {errorHandler}=await import("../src/middleware/errors.js");
const app=express();app.use(express.json());app.use("/workflow",workflowRouter);app.use("/policies",policyRouter);app.use("/decisions",decisionRouter);app.use(errorHandler);
const server=app.listen(0,"127.0.0.1");await once(server,"listening");
const call=async(method,path,body,actor=sup)=>{
 const r=await fetch("http://127.0.0.1:"+server.address().port+path,{method,headers:{"Content-Type":"application/json",Authorization:"Bearer "+signAccessToken({id:actor,role:actor===sup?"MAINTENANCE_SUPERVISOR":"WORKER",email:"fixture@example.invalid"},0)},...(body===undefined?{}:{body:JSON.stringify(body)})});
 return {http:r.status,data:await r.json()};
};
try{
 const legacy={mode:"AUTONOMOUS",internalDispatchEnabled:true,approvalReference:"Fixture retired policy",expiresAt:expiry()};
 assert.equal((await call("PUT","/workflow/control",legacy)).http,400);
 assert.equal((await call("POST","/policies/approvals",{})).http,410);
 assert.equal((await call("POST","/policies/approvals/1/activate",{})).http,410);
 assert.equal((await call("POST","/policies/capabilities",{})).http,410);
 assert.equal((await call("POST","/decisions/completion-policies",{})).http,410);
 assert.equal((await call("GET","/policies")).http,200);
 assert.equal((await call("PUT","/workflow/control",{mode:"AUTOMATIC"},"10000000-0000-0000-0000-000000000001")).http,403);
 await query('ALTER TABLE dbo."DamageCategories" ADD COLUMN "RequiresMaintenanceReview" boolean');
 await query('ALTER TABLE dbo."Buildings" ADD COLUMN "Name" text');
 await query('ALTER TABLE dbo."FacilityLocations" ADD COLUMN "BuildingId" uuid');
 await query('ALTER TABLE dbo."MaintenanceRequests" ADD COLUMN "EstimatedManpowerMin" integer, ADD COLUMN "EstimatedManpowerMax" integer');
 await query('INSERT INTO dbo."DamageCategories" ("Id","Name","IsActive","RequiresMaintenanceReview","DefaultRequiredService","DefaultRequiredCapability") VALUES ($1,\'Sanitation and Environmental\',true,false,\'Routine cleaning\',\'General cleaning\')',[category]);
 await query('INSERT INTO dbo."CategorySkillRequirements" ("CategoryId","SkillId","MinimumProficiencyLevel","IsRequired","IsLeadSkill") VALUES ($1,$2,3,true,true)',[category,skill]);
 await query('INSERT INTO dbo."Buildings" ("Id","Name","IsActive") VALUES ($1,\'Fixture Building\',true)',[randomUUID()]);
 const r=await report({route:"INTERNAL",location:null,screened:false});
 const a={assessment:{field_safety_review_required:false,risk_verification:{status:"evidence_normalized",partial_evidence:false,scope_conflict_corrected:false,unsupported_claims:[]},defect_findings:[{component:"desk surface",condition:"ordinary dust",risk_flags:Object.fromEntries(["immediate_danger","electrical_exposure","fire_or_smoke_indicator","structural_instability_indicator","active_flooding","blocked_access_or_exit","public_access_exposure"].map(k=>[k,false]))}]}};
 await query('UPDATE dbo."Reports" SET "AiCategory"=\'Sanitation and Environmental\',"Building"=\'Fixture Building\',"AssessmentJson"=$2::jsonb WHERE "Id"=$1',[r.id,JSON.stringify(a)]);
 await query('UPDATE dbo."MaintenanceRequests" SET "EffectiveCategory"=\'Sanitation and Environmental\',"EstimatedManpowerMin"=1,"EstimatedManpowerMax"=1 WHERE "Id"=$1',[r.requestId]);
 await query('INSERT INTO dbo."ReportImages" ("ReportId","CloudinaryAssetId","PublicId","Version") VALUES ($1,$2,$3,1)',[r.id,randomUUID(),"fixture/public-photo"]);
 assert.equal(await activePolicy({query}),null);
 const proposal=await tx(c=>routingDecision(c,r.id));assert.equal(proposal.action,"INTERNAL",JSON.stringify(proposal));assert.equal(proposal.simpleRoutine,true);
 await query('UPDATE dbo."Reports" SET "RiskElectricalExposure"=true WHERE "Id"=$1',[r.id]);
 assert.equal((await tx(c=>routingDecision(c,r.id))).action,"HUMAN_REVIEW");
 await query('UPDATE dbo."Reports" SET "RiskElectricalExposure"=false WHERE "Id"=$1',[r.id]);
 // A stale stored legacy setting must not revive the retired execution path.
 await query(`UPDATE dbo."AutomationControl" SET "Mode"='AUTONOMOUS',"RoutingEnabled"=true,"InternalDispatchEnabled"=true,"ApprovalReference"='Retired fixture policy',"ApprovedBy"=$1,"ExpiresAt"=now()+interval '1 hour',"Revision"="Revision"+1 WHERE "Id"=1`,[sup]);
 const retired=await claim("ROUTING",r.id);
 assert.equal((await executeWorkflowJob(retired)).status,"WAITING_DEPENDENCY");
 assert.equal(await state(r.id),"PENDING_REVIEW");
 assert.equal((await query('SELECT count(*)::int AS n FROM dbo."AutomationJobAdvice" WHERE "JobId"=$1',[retired.jobId])).rows[0].n,0);
 const pause=await call("PUT","/workflow/control",{mode:"MANUAL"});assert.equal(pause.http,200);assert.equal(pause.data.automationMode,"MANUAL");
 const paused=await claim("ROUTING",r.id);
 assert.equal((await executeWorkflowJob(paused)).status,"WAITING_DEPENDENCY");
 const auto=await call("PUT","/workflow/control",{mode:"AUTOMATIC"});assert.equal(auto.http,200,JSON.stringify(auto.data));assert.equal(auto.data.automationMode,"AUTOMATIC");
 assert.equal(auto.data.control.ExternalDispatchEnabled,true);assert.equal(auto.data.control.HybridDispatchEnabled,true);assert.equal(auto.data.control.CompletionEnabled,false);
 const worker="10000000-0000-0000-0000-000000000001";
 // Disposable CI fixture: the internal-routing case has a qualified repair worker before routing. Availability/readiness are still recorded later.
 await query('INSERT INTO dbo."WorkerQualifications" ("UserId","SkillId","Proficiency","VerifiedBy","EvidenceReference","ExpiresAt") VALUES ($1,$2,3,$3,\'S06 fixture only\',now()+interval \'1 day\')',[worker,skill,sup]);
 const claimed=await claim("ROUTING",r.id);
 const repeats=await Promise.all([executeWorkflowJob(claimed),executeWorkflowJob(claimed)]);
 assert.equal(repeats.filter(x=>x.executed===true).length,1,JSON.stringify(repeats));
 assert.equal(repeats.filter(x=>x.status==="STALE_LEASE").length,1);
 const wo=(await query('SELECT * FROM dbo."WorkOrders" WHERE "ReportId"=$1',[r.id])).rows[0];assert.equal(wo.Status,"PENDING_ASSIGNMENT");assert.equal(wo.PlannedCrewSize,1);assert.equal(wo.CreatedBy,SYSTEM_ACTOR);
 const first=await claim("DISPATCH",wo.Id);
 assert.equal((await executeWorkflowJob(first)).status,"WAITING_DEPENDENCY");
 await query('INSERT INTO dbo."WorkerAvailability" ("UserId","AvailableFrom","AvailableUntil","RecordedBy") VALUES ($1,now()-interval \'1 hour\',now()+interval \'1 day\',$2)',[worker,sup]);
 // No readiness record or repair schedule is needed for lead assignment.
 const {dispatchPreview}=await import("../src/services/automation-dispatch-preview.js");
 const p=await tx(c=>dispatchPreview(c,wo.Id,{assignmentOnly:true}));assert.equal(p.action,"RECOMMEND_INTERNAL",JSON.stringify(p));assert.equal(p.leadUserId,worker);
 const dispatched=await claim("DISPATCH",wo.Id);
 const result=await executeWorkflowJob(dispatched);assert.equal(result.executed,true,JSON.stringify(result));
 assert.equal((await executeWorkflowJob(dispatched)).status,"STALE_LEASE");
 const final=await get("WorkOrders",wo.Id);assert.equal(final.Status,"ASSIGNED");assert.equal(final.AssignedBy,SYSTEM_ACTOR);assert.equal(final.ResponsibleLeadUserId,worker);
 const count=async(sql,args)=>(await query(sql,args)).rows[0].n;
 assert.equal(await count('SELECT count(*)::int AS n FROM dbo."DispatchReadiness" WHERE "WorkOrderId"=$1',[wo.Id]),0);
 const {assertAdministrativeStartClearance}=await import("../src/services/administrative-internal-readiness.js");
 await tx(c=>assertAdministrativeStartClearance(c,wo.Id));
 assert.equal((await get("WorkOrders",wo.Id)).Status,"ASSIGNED");
 assert.equal(await count('SELECT count(*)::int AS n FROM dbo."WorkOrders" WHERE "ReportId"=$1',[r.id]),1);
 assert.equal(await count('SELECT count(*)::int AS n FROM dbo."WorkOrderPeople" WHERE "WorkOrderId"=$1',[wo.Id]),1);
 assert.equal(await count('SELECT count(*)::int AS n FROM dbo."DispatchReservations" WHERE "WorkOrderId"=$1',[wo.Id]),1);
 assert.equal(await count(`SELECT count(*)::int AS n FROM dbo."Notifications" WHERE "EntityId"=$1 AND "UserId"=$2 AND "Type"='WORK_ORDER_ASSIGNED'`,[wo.Id,worker]),1);
 assert.equal(await count(`SELECT count(*)::int AS n FROM dbo."OutboxEvents" o JOIN dbo."Notifications" n ON n."Id"=o."AggregateId" WHERE n."EntityId"=$1 AND n."UserId"=$2 AND n."Type"='WORK_ORDER_ASSIGNED' AND o."EventName"='notification.created'`,[wo.Id,worker]),1);
 const off=await call("PUT","/workflow/control",{mode:"MANUAL"});assert.equal(off.http,200);assert.equal(off.data.automationMode,"MANUAL");
 console.log(JSON.stringify({scope:"S10_RETIRED_DEPENDENCIES_POC",legacyActivationRejected:true,legacyPolicyAuthoringRetired:true,legacyStoredModePaused:true,noShadowAdvice:true,manualPause:true,unauthorizedToggleRejected:true,oneOrder:true,oneAssignment:true,notificationOutbox:true,duplicateConcurrentLeaseRejected:true,automaticOrder:final.Status,passed:true,productionActivation:false}));
}finally{server.closeAllConnections();await new Promise(resolve=>server.close(resolve));await pool.end();}
