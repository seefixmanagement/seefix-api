import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
if(process.env.PGDATABASE!=="seefix_shadow_test"||process.env.PGHOST!=="localhost")throw Error("Not a disposable database");
process.env.DATABASE_URL="postgresql://test:fixture-only@localhost:5432/seefix_shadow_test";process.env.DATABASE_SSLMODE="disable";process.env.IMAGE_DETECTOR_VERSION="fixture-decision-v1";
const {query,pool,withTransaction}=await import("../../src/database.js");
const {executeWorkflowJob,SYSTEM_ACTOR}=await import("../../src/services/automation-workflow-execution.js");
const {createCapability,activePolicy}=await import("../../src/services/automation-policy-governance.js");
const {routingDecision,completionDecision,recordRoutingEvidence,createCompletionPolicy,recordCompletionSignoff}=await import("../../src/services/automation-decisions.js");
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
 await query(`INSERT INTO dbo."ImageAuthenticityChecks" ("UserId","Purpose","AssetId","PublicId","AssetVersion","Sha256","ProviderVersion","Status","EntityId","BoundAt") VALUES ($1,$2,$3,$4,1,$5,'fixture-decision-v1','PASS',$6,now())`,[reporter,purpose,asset,publicId,hash,id]);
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
try{
 const matrix=await activePolicy({query});assert.ok(matrix);
 const cap=await tx(c=>createCapability(c,sup,{categoryId:category,defectCode:"fixture_routine",requiredService:"Fixture INTERNAL",requiredCapability:"Fixture maintenance",route:"INTERNAL",scopeReference:"Fixture internal SOP",scopeConditions:"Exact routine fixture scope",exactScopeOfWork:"Fixture exact scope",confirmReviewedVariants:true,scopeVariants:[{requiredService:"Fixture alternate service",requiredCapability:"Fixture maintenance",scopeOfWork:"Fixture alternate scope"}]}));
 await tx(c=>createCapability(c,sup,{categoryId:category,defectCode:"fixture_procurement",requiredService:"Fixture PROCUREMENT",requiredCapability:"Fixture maintenance",route:"PROCUREMENT",scopeReference:"Fixture procurement SOP",scopeConditions:"Exact routine fixture scope",exactScopeOfWork:"Fixture exact scope"}));
 await query(`UPDATE dbo."AutomationControl" SET "Mode"='AUTONOMOUS',"InternalDispatchEnabled"=false,"ExternalDispatchEnabled"=false,"RoutingEnabled"=true,"CompletionEnabled"=true,"ApprovedBy"=$1,"ApprovalReference"=$2,"ExpiresAt"=$3,"Revision"="Revision"+1 WHERE "Id"=1`,[sup,matrix.ApprovalReference,expiry()]);
 const internal=await report({route:"INTERNAL"}),proc=await report({route:"PROCUREMENT"}),no=await report(),dup=await report(),target=await report({location:dup.location,status:"IN_PROGRESS"});
 const danger=await report({route:"INTERNAL",risk:true}),missing=await report({route:"INTERNAL",screened:false});
 await query('UPDATE dbo."MaintenanceRequests" SET "RequiredService"=$2,"ScopeOfWork"=$3 WHERE "Id"=$1',[internal.requestId,"Fixture alternate service","Fixture alternate scope"]);
 await verify(no,"NO_ACTION_VERIFIED");await verify(dup,"DUPLICATE_VERIFIED",target.id);
 for(const [r,expected] of [[internal,"INTERNAL"],[proc,"PROCUREMENT"],[no,"NO_ACTION"],[dup,"DUPLICATE"]]){
  const preview=await tx(c=>routingDecision(c,r.id));assert.equal(preview.action,expected,JSON.stringify(preview));
  const out=await execute("ROUTING",r.id);assert.equal(out.executed,true,JSON.stringify(out));assert.equal(out.action,expected);
  const review=(await query('SELECT * FROM dbo."MaintenanceReviews" WHERE "ReportId"=$1',[r.id])).rows[0];assert.equal(review.Decision,expected);assert.equal(review.ReviewedBy,SYSTEM_ACTOR);
  assert.equal((await query('SELECT "Status" FROM dbo."WorkflowActionItems" WHERE "EntityId"=$1',[r.id])).rows[0].Status,"COMPLETED");
 }
 assert.equal(await state(no.id),"NO_ACTION");assert.equal(await state(dup.id),"DUPLICATE");assert.equal((await get("Reports",dup.id)).ParentReportId,target.id);
 assert.equal((await query('SELECT count(*)::int n FROM dbo."ProcurementHandoffs" WHERE "MaintenanceRequestId"=$1',[proc.requestId])).rows[0].n,1);
 const wo=(await query('SELECT * FROM dbo."WorkOrders" WHERE "ReportId"=$1',[internal.id])).rows[0];assert.equal(wo.Status,"PENDING_ASSIGNMENT");
 for(const r of [danger,missing]){
  const preview=await tx(c=>routingDecision(c,r.id));
  assert.equal(preview.action,"HUMAN_REVIEW");
  assert.equal(preview.planning.routeCandidate,"INTERNAL");
  assert.equal(preview.planning.executionAuthorized,false);
  assert.ok(preview.planning.blockingReasons.includes(r===danger?"SAFETY_REVIEW_REQUIRED":"SERVER_SCREENING_INCOMPLETE"));
  assert.equal((await execute("ROUTING",r.id)).status,"HUMAN_REVIEW_REQUIRED");
  assert.equal(await state(r.id),"PENDING_REVIEW");
 }
 const stale=await report({route:"INTERNAL"}),lease=await claim("ROUTING",stale.id);
 await query('UPDATE dbo."MaintenanceRequests" SET "ScopeOfWork"=\'different\',"UpdatedAt"=clock_timestamp() WHERE "Id"=$1',[stale.requestId]);
 assert.equal((await executeWorkflowJob(lease)).status,"SUPERSEDED");assert.equal(await state(stale.id),"PENDING_REVIEW");
 const policy=await tx(c=>createCompletionPolicy(c,sup,{capabilityPolicyId:String(cap.Id),verificationMode:"VISUAL_ROUTINE",minimumImages:1,allowRoutineRework:true,evidenceReference:"Fixture approved visual scope"}));
 async function submit(w,{resolved=true,still=false,risk=false,afterHash="b".repeat(64),old=false}={}){
  const at=new Date(Date.now()-1000);
  await query('UPDATE dbo."Reports" SET "RiskElectricalExposure"=$2 WHERE "Id"=$1',[w.ReportId,risk]);
  const visual=still?"ISSUE_STILL_VISIBLE":"VISIBLE_IMPROVEMENT";
  const assessment={work_order_id:w.Id,visual_result:visual,model_response:{visible_issue_improved:true,visible_issue_still_present:still,visible_issue_no_longer_observed:resolved,insufficient_completion_image:false,additional_visible_concern:false},evidence_contract:{version:"maintenance-visual-evidence-1",completion_submitted_at:(old?new Date(at.getTime()-30000):at).toISOString(),before_count:1,after_count:1,distinct_after_count:1}};
  await query(`UPDATE dbo."WorkOrders" SET "Status"='COMPLETION_SUBMITTED',"CompletionAgentStatus"='COMPLETED',"CompletionSubmittedAt"=$2,"CompletionAgentCompletedAt"=now(),"CompletionSubmittedBy"=$3,"CompletionVisualResult"=$4,"CompletionAssessmentJson"=$5::jsonb,"UpdatedAt"=clock_timestamp() WHERE "Id"=$1`,[w.Id,at,reporter,visual,JSON.stringify(assessment)]);
  await image("completion-image",w.Id,afterHash,at);
 }
 await submit(wo,{resolved:false});assert.equal((await tx(c=>completionDecision(c,wo.Id))).action,"HUMAN_REVIEW");
 // Same before/after bytes never pass.
 await query('DELETE FROM dbo."WorkOrderImages" WHERE "WorkOrderId"=$1',[wo.Id]);await submit(wo,{afterHash:"a".repeat(64)});assert.equal((await tx(c=>completionDecision(c,wo.Id))).action,"HUMAN_REVIEW");
 await query('DELETE FROM dbo."WorkOrderImages" WHERE "WorkOrderId"=$1',[wo.Id]);await submit(wo,{old:true});assert.equal((await tx(c=>completionDecision(c,wo.Id))).action,"HUMAN_REVIEW");
 await query('DELETE FROM dbo."WorkOrderImages" WHERE "WorkOrderId"=$1',[wo.Id]);await submit(wo,{resolved:false,still:true});
 const rw=await execute("COMPLETION",wo.Id);assert.equal(rw.action,"REWORK",JSON.stringify(rw));assert.equal((await get("WorkOrders",wo.Id)).Status,"REWORK_REQUIRED");
 await query('DELETE FROM dbo."WorkOrderImages" WHERE "WorkOrderId"=$1',[wo.Id]);await submit(wo,{risk:true});
 // A legacy one-before assessment cannot authorize multi-before completion.
 await image("report-image",wo.ReportId,"c".repeat(64));
 const updateContract=async (contract)=>query('UPDATE dbo."WorkOrders" SET "CompletionAssessmentJson"=jsonb_set("CompletionAssessmentJson",\'{evidence_contract}\',$2::jsonb) WHERE "Id"=$1',[wo.Id,JSON.stringify(contract)]);
 const original=(await get("WorkOrders",wo.Id)).CompletionAssessmentJson.evidence_contract;
 assert.equal((await tx(c=>completionDecision(c,wo.Id))).action,"HUMAN_REVIEW");
 await updateContract({...original,version:"maintenance-visual-evidence-2",before_count:2,distinct_before_count:1});
 assert.equal((await tx(c=>completionDecision(c,wo.Id))).action,"HUMAN_REVIEW");
 await updateContract({...original,version:"maintenance-visual-evidence-2",before_count:2,distinct_before_count:2});
 const preview=await tx(c=>completionDecision(c,wo.Id));assert.equal(preview.action,"HUMAN_REVIEW");assert.match(preview.reason,/sign-off/);
 const inspector=randomUUID();
 await query(`INSERT INTO dbo."Users" ("Id","Role","IsActive","FullName","Email","PasswordHash","EmailVerificationRequired") VALUES ($1,'WORKER',true,'Fixture Independent Inspector',$2,'fixture',false)`,[inspector,inspector+"@example.invalid"]);
 await query(`INSERT INTO dbo."WorkerQualifications" ("UserId","SkillId","Proficiency","EvidenceReference","VerifiedBy","ExpiresAt") VALUES ($1,$2,4,'fixture qualification',$3,now()+interval '1 day')`,[inspector,skill,sup]);
 const sign={expectedRevision:preview.sourceRevision,inspectorUserId:inspector,outcome:"ACCEPTABLE",evidenceReference:"Fixture qualified inspection",confirmIndependentInspection:true,expiresAt:expiry()};
 await assert.rejects(tx(c=>recordCompletionSignoff(c,sup,wo.Id,{...sign,inspectorUserId:reporter})),e=>e.code==="AUTOMATION_SIGNOFF_REQUIRED");
 await tx(c=>recordCompletionSignoff(c,sup,wo.Id,sign));
 const closed=await execute("COMPLETION",wo.Id);assert.equal(closed.action,"COMPLETE",JSON.stringify(closed));assert.equal((await get("WorkOrders",wo.Id)).CompletedBy,SYSTEM_ACTOR);assert.equal(await state(internal.id),"RESOLVED");
 const audit=(await query('SELECT count(*)::int n FROM dbo."AuditLogs" WHERE "ActorType"=\'SYSTEM\' AND "Action" IN (\'AUTOMATION_ROUTING_INTERNAL\',\'AUTOMATION_ROUTING_PROCUREMENT\',\'AUTOMATION_ROUTING_NO_ACTION\',\'AUTOMATION_ROUTING_DUPLICATE\',\'AUTOMATION_COMPLETION_REWORK\',\'AUTOMATION_COMPLETION_COMPLETE\')')).rows[0].n;assert.equal(audit,6);
 console.log("Four routing mutations, atomic downstream creation, stale lease, risk and authenticity gates, rework and qualified finalization passed.");
 // Regression-only matrix cannot authorize global execution; scoped grant leaves unrelated reports in SHADOW.
 await query('ALTER TABLE dbo."Reports" ADD COLUMN IF NOT EXISTS "ClientReportId" uuid');
 const scopedReport=await report({route:"INTERNAL"}),outside=await report({route:"INTERNAL"}),clientId=randomUUID();
 const previousReporter=await get("Users",reporter),previousSup=await get("Users",sup);
 await query('UPDATE dbo."Users" SET "Email"=$2,"Role"=$3 WHERE "Id"=$1',[reporter,"regression-fixture@seefix.local","REPORTER"]);
 await query('UPDATE dbo."Users" SET "Email"=$2,"Role"=\'ADMIN\' WHERE "Id"=$1',[sup,"admin.test@seefix.local"]);
 await query('UPDATE dbo."Reports" SET "ClientReportId"=$2,"Description"=$3 WHERE "Id"=$1',[scopedReport.id,clientId,"REGRESSION TEST "+clientId+" | fixture"]);
 const testRef="REGRESSION TEST: disposable CI",testExpiry=new Date(Date.now()+60000).toISOString();
 await query('UPDATE dbo."PolicyApprovals" SET "ApprovalReference"=$2 WHERE "Id"=$1',[matrix.Id,testRef]);
 await query(`UPDATE dbo."AutomationControl" SET "Mode"='SHADOW',"RoutingEnabled"=false,"CompletionEnabled"=false,"InternalDispatchEnabled"=false,"ExternalDispatchEnabled"=false,"HybridDispatchEnabled"=false,"Revision"="Revision"+1,"TestExecution"=$1::jsonb WHERE "Id"=1`,[JSON.stringify({approvalId:String(matrix.Id),approvedBy:sup,approvalReference:testRef,reportIds:[scopedReport.id],paths:["ROUTING"],expiresAt:testExpiry})]);
 const untouched=await execute("ROUTING",outside.id);assert.equal(untouched.executed,undefined);assert.equal(await state(outside.id),"PENDING_REVIEW");
 const scopedResult=await execute("ROUTING",scopedReport.id);assert.equal(scopedResult.executed,true,JSON.stringify({result:scopedResult,latest:(await query('SELECT "LastReason" FROM dbo."AutomationWorkflowJobs" WHERE "EntityId"=$1 ORDER BY "Id" DESC LIMIT 1',[scopedReport.id])).rows[0]}));assert.equal(scopedResult.action,"INTERNAL");
 assert.equal((await query('SELECT "Mode","RoutingEnabled" FROM dbo."AutomationControl" WHERE "Id"=1')).rows[0].Mode,"SHADOW");
 await query('UPDATE dbo."AutomationControl" SET "TestExecution"=NULL,"Revision"="Revision"+1 WHERE "Id"=1');
 await query('UPDATE dbo."PolicyApprovals" SET "ApprovalReference"=$2 WHERE "Id"=$1',[matrix.Id,matrix.ApprovalReference]);
 await query('UPDATE dbo."Users" SET "Email"=$2,"Role"=$3 WHERE "Id"=$1',[reporter,previousReporter.Email,previousReporter.Role]);
 await query('UPDATE dbo."Users" SET "Email"=$2,"Role"=$3 WHERE "Id"=$1',[sup,previousSup.Email,previousSup.Role]);
 console.log("Scoped regression routing executed only for marked fixture report; global control stayed SHADOW.");
 const {prepareDemo}=await import("../../scripts/bootstrap-demo.js");
 const bc=await pool.connect();
 try{
  await bc.query("BEGIN");
  await bc.query('UPDATE dbo."PolicyApprovals" SET "Active"=false WHERE "Active"');
  await bc.query('UPDATE dbo."Users" SET "Email"=$2,"Role"=$3 WHERE "Id"=$1',[sup,"admin.test@seefix.local","ADMIN"]);
  const result=await prepareDemo(bc,{"runId":"demo-routine-01","confirmDemoOnly":true,"confirmReviewedScopes":true,"capabilities":[{"category":"Fixture Category","defectCode":"fixture_routine","requiredService":"Fixture INTERNAL","requiredCapability":"Fixture maintenance","exactScopeOfWork":"Fixture exact scope","scopeConditions":"Disposable demonstration only","route":"INTERNAL","verificationMode":"VISUAL_ROUTINE","minimumImages":1,"allowRoutineRework":true}]},"$2b$fixture-only");
  assert.equal(result.accounts.length,2);assert.equal(result.capabilities.length,1);
  assert.equal(result.simulatedQualifications,1);assert.equal(result.grantInstalled,false);assert.equal(result.detectorVerdictsCreated,false);
  assert.equal((await bc.query('SELECT "Mode" FROM dbo."AutomationControl" WHERE "Id"=1')).rows[0].Mode,"SHADOW");
  await assert.rejects(prepareDemo(bc,{"runId":"demo-routine-01","confirmDemoOnly":true,"confirmReviewedScopes":true,"capabilities":[{"category":"Fixture Category","defectCode":"fixture_routine","requiredService":"Fixture INTERNAL","requiredCapability":"Fixture maintenance","exactScopeOfWork":"Fixture exact scope","scopeConditions":"Disposable demonstration only","route":"INTERNAL","verificationMode":"VISUAL_ROUTINE","minimumImages":1,"allowRoutineRework":true}]},"$2b$fixture-only"),/Existing active policy/);
  console.log("Demo bootstrap transaction creates only marked accounts and scoped matrix, with no grant or screening override.");
 }finally{await bc.query("ROLLBACK");bc.release();}

}finally{await pool.end();}
