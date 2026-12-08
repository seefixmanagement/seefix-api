import test from "node:test";
import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {runLifecycle,validateLifecycle} from "../scripts/run-autonomous-lifecycle.js";
const id=n=>"10000000-0000-4000-8000-"+String(n).padStart(12,"0");
const admin=id(1),reporter=id(2),worker=id(3),report=id(4),order=id(5),client=id(6),location=id(7),system="f3000000-0000-4000-8000-000000000001";
const ref="REGRESSION TEST: lifecycle-fixture",email="regression-lifecycle-fixture-";
const manifest={confirmDemoOnly:true,approvedImageTransfer:true,simulateDemoReadiness:true,approvalReference:ref,reporterEmail:email+"reporter@seefix.local",workerEmail:email+"worker@seefix.local",locationId:location,description:"Isolated demonstration only",before:["before.jpg"],after:["after.jpg"],expectedCompletion:"COMPLETED",waitSeconds:30};
const image=n=>{const bytes=Buffer.from([255,216,255,n]);return {bytes,type:"image/jpeg",sha256:createHash("sha256").update(bytes).digest("hex")};};
const before=[image(1)],after=[image(2)];
function fixture({authentic=true,ready=true,buildingOnly=false,registeredBuilding=true,routine=false,notice=true,prior=false,review=false,cleanup=true}={}){
 const selected=buildingOnly?{...manifest,locationId:undefined,building:"Fixture Building"}:manifest;
 const calls=[],stages=[],clock=()=>1700000000000;
 const control={Mode:"SHADOW",TestExecution:null,RoutingEnabled:false,InternalDispatchEnabled:false,ExternalDispatchEnabled:false,HybridDispatchEnabled:false,CompletionEnabled:false};
 let description="",w=null,routingReview=null,status="PENDING_REVIEW",upload=0,priorStatus="PENDING_REVIEW";
 const json=(body,status=200)=>({status,json:async()=>body});
 const fetcher=async(url,opts)=>{
  const path=new URL(url).pathname,method=opts.method??"GET",token=opts.headers?.Authorization;
  const body=typeof opts.body==="string"?JSON.parse(opts.body):null;
  calls.push({path,method,token,body});
  if(path==="/api/auth/login"){
   const a=body.email==="admin.test@seefix.local",r=body.email===manifest.reporterEmail;
   return json({user:{id:a?admin:r?reporter:worker,email:body.email,role:a?"ADMIN":r?"REPORTER":"WORKER"},accessToken:a?"admin":r?"reporter":"worker"});
  }
  if(path==="/api/automation/workflow/control")return json({control,machineExecutionAvailable:true});
  if(path==="/api/automation/policies")return json({active:{ApprovalReference:ref,ExpiresAt:new Date(clock()+3600000).toISOString()}});
  if(path==="/api/reports/my/active")return json({canSubmit:priorStatus==="CANCELLED"||!prior,activeReport:prior&&priorStatus!=="CANCELLED"?{Id:id(8)}:null});
  if(path==="/api/reports/"+id(8)&&method==="GET")return json({report:{Id:id(8),ReportNo:"RPT-2026-000054",ReporterId:reporter,Description:"REGRESSION TEST fixture | prior negative",AgentStatus:"COMPLETED",ScopeDecision:"Insufficient Image",Status:priorStatus},maintenanceRequest:null,workOrder:null});
  if(path==="/api/reports/"+id(8)+"/cancel"){assert.equal(token,"Bearer reporter");priorStatus="CANCELLED";return json({status:"CANCELLED"});}
  if(path==="/api/reference/buildings")return json({items:registeredBuilding?[{name:"Fixture Building",isActive:true}]:[]});
  if(path==="/api/uploads/sign")return json({uploadUrl:"https://api.cloudinary.com/v1_1/fixture/image/upload",fields:{signature:"fixture"}});
  if(path==="/v1_1/fixture/image/upload"){assert.equal(token,undefined);return json({public_id:"fixture/"+ ++upload});}
  if(path==="/api/reports"&&method==="POST"){
   assert.equal(token,"Bearer reporter");assert.equal(body.locationId,selected.locationId);assert.equal(body.building,selected.building);assert.deepEqual(body.imageDigests,[before[0].sha256]);
   description=body.description;assert.equal(body.clientReportId,client);return json({id:report,reportNo:"RPT-2026-000001",imageCount:1},201);
  }
  if(path==="/api/reports/"+report)return json({report:{Id:report,ReporterId:reporter,ClientReportId:client,Description:description,ReportNo:"RPT-2026-000001",LocationId:selected.locationId??null,Building:selected.building??null,AgentStatus:"COMPLETED",Status:status},maintenanceRequest:{Id:id(9),Status:"DRAFT"},images:[{}],maintenanceReview:routingReview,workOrder:w});
  if(path==="/api/automation/decisions/reports/"+report)return json({proposal:{action:authentic?"INTERNAL":"HUMAN_REVIEW",...(routine?{simpleRoutine:true,ruleIds:["S06_ROUTINE_INTERNAL"]}:{}),facts:routine?{authenticityAdvisory:true,safetyReviewRequired:false,knownLocation:true,categoryEligible:true,internalCapabilityVerified:true}:{authenticityPassed:authentic,safetyReviewRequired:false}}});
  if(path==="/api/work-orders/"+order&&method==="GET")return json({workOrder:w});
  if(path==="/api/automation/operations/work-orders/"+order+"/readiness"){
   assert.equal(token,"Bearer admin");assert.equal(body.demoSimulation,true);assert.equal(body.demoWorkerId,worker);assert.equal(body.demoApprovalReference,ref);
   assert.match(body.evidenceReference,/SIMULATED readiness/);assert.equal(body.expectedUpdatedAt,w.UpdatedAt);
   return ready?json({readiness:{WorkOrderId:order}}):json({},409);
  }
  if(path==="/api/work-orders/"+order+"/dispatch-preview")return json({preview:{action:"RECOMMEND_INTERNAL",leadUserId:worker}});
  if(path==="/api/work-orders/"+order+"/start"){assert.equal(token,"Bearer worker");w={...w,Status:"IN_PROGRESS",StartedBy:worker};return json({workOrder:w});}
  if(path==="/api/work-orders/"+order+"/completion"){
   assert.equal(token,"Bearer worker");assert.deepEqual(body.imageDigests,[after[0].sha256]);assert.match(body.repairNotes,/REGRESSION TEST ONLY/);
   w={...w,Status:"COMPLETION_SUBMITTED",CompletionAgentStatus:"COMPLETED",CompletionSubmittedBy:worker};return json({workOrder:w});
  }
  if(path==="/api/automation/decisions/work-orders/"+order)return json({proposal:review?{action:"HUMAN_REVIEW",reason:"No active scoped completion policy."}:{action:"COMPLETE",facts:{authenticityPassed:true}}});
  if(path==="/api/notifications")return token==="Bearer worker"?json({items:notice?[{id:id(10),entityId:order,type:"WORK_ORDER_ASSIGNED",createdAt:new Date(clock()).toISOString()}]:[]}):json({items:[{entityId:report,type:"REPORT_RESOLVED"}]});
  throw Error("Unexpected request "+method+" "+path);
 };
 const scoped=async({manifest:m,approved,save})=>{
  assert.equal(approved,true);assert.deepEqual(m.cases.map(c=>c.id),[report]);assert.equal(m.approvalReference,ref);
  stages.push(m.paths[0]);
  if(m.paths[0]==="ROUTING"){
   routingReview={ReviewedBy:system,Decision:"INTERNAL"};w={Id:order,ReportId:report,RouteType:"INTERNAL",CreatedBy:system,Status:"PENDING_ASSIGNMENT",UpdatedAt:new Date(clock()).toISOString()};
  }else if(m.paths[0]==="DISPATCH"){w={...w,Status:"ASSIGNED",AssignedBy:system,ResponsibleLeadUserId:worker};}
  else if(m.paths[0]==="COMPLETION"){assert.equal(w.CompletionSubmittedBy,worker);w={...w,Status:"COMPLETED",CompletedBy:system};status="RESOLVED";}
  else throw Error("Unexpected scoped path");
  const result={allPassed:true,cleanup:cleanup?"REVOKED_VERIFIED":"UNVERIFIED_NO_UNRELATED_CONTROL_WRITE"};await save(result);return result;
 };
 return {calls,stages,opts:{manifest:{...selected,...(prior?{priorNegativeReport:{id:id(8),reportNo:"RPT-2026-000054"}}:{})},before,after,adminPassword:"fixture",demoPassword:"fixture",approved:true,fetcher,scoped,clock,newId:()=>client}};
}
test("one lifecycle uses only scoped agent decisions and worker API actions",async()=>{
 const f=fixture(),v=await runLifecycle(f.opts);
 assert.equal(v.status,"PASS",JSON.stringify(v));assert.equal(v.scopedLifecycleVerified,true);
 assert.equal(v.fullAutonomousWorkflowVerified,false);assert.equal(v.globalActivationAuthorized,false);
 assert.deepEqual(f.stages,["ROUTING","DISPATCH","COMPLETION"]);
 assert.ok(f.calls.some(c=>c.path==="/api/notifications"));
 assert.ok(!f.calls.some(c=>/\/assign$|\/approve$|\/signoff$|\/review$/.test(c.path)));
});
test("no fabricated authenticity: stop before routing",async()=>{
 const f=fixture({authentic:false}),v=await runLifecycle(f.opts);
 assert.equal(v.status,"BLOCKED");assert.deepEqual(f.stages,[]);
 assert.ok(v.blocker.includes("authoritative screening"));
});
test("missing or rejected readiness stops before dispatch and worker actions",async()=>{
 const f=fixture({ready:false}),v=await runLifecycle(f.opts);
 assert.equal(v.status,"BLOCKED");assert.deepEqual(f.stages,["ROUTING"]);
 assert.ok(!f.calls.some(c=>c.path.endsWith("/start")||c.path.endsWith("/completion")));
});
test("reject unrelated demo account or duplicate evidence before network access",async()=>{
 assert.throws(()=>validateLifecycle({...manifest,workerEmail:"worker@seefix.local"}));
 const f=fixture();
 await assert.rejects(runLifecycle({...f.opts,after:before}),/Duplicate/);
 assert.equal(f.calls.length,0);
});

test("lifecycle CLI explains missing arguments and supports help without execution",async()=>{
 const {spawnSync}=await import("node:child_process");
 const script=new URL("../scripts/run-autonomous-lifecycle.js",import.meta.url);
 const {fileURLToPath}=await import("node:url");
 const help=spawnSync(process.execPath,[fileURLToPath(script),"--help"],{encoding:"utf8"});
 assert.equal(help.status,0,help.stderr);assert.match(help.stdout,/--case-file PRIVATE.json/);assert.match(help.stdout,/--approved-image-transfer/);
 const missing=spawnSync(process.execPath,[fileURLToPath(script)],{encoding:"utf8"});
 assert.equal(missing.status,1);assert.match(missing.stderr,/Missing --case-file or --output/);
});

test("existing building works without fabricated facility location",async()=>{
 const f=fixture({buildingOnly:true}),v=await runLifecycle(f.opts);
 assert.equal(v.status,"PASS",JSON.stringify(v));assert.ok(f.calls.some(c=>c.path==="/api/reference/buildings"));
});
test("unknown building stops before image upload or report creation",async()=>{
 const f=fixture({buildingOnly:true,registeredBuilding:false}),v=await runLifecycle(f.opts);
 assert.equal(v.status,"BLOCKED");assert.match(v.blocker,/registered building/);assert.ok(!f.calls.some(c=>c.path==="/api/uploads/sign"));
 assert.throws(()=>validateLifecycle({...manifest,building:"Fixture Building"}));
});
test("bounded routine advisory, owned negative cancellation and S12 notification",async()=>{
 const f=fixture({routine:true,prior:true}),v=await runLifecycle(f.opts);
 assert.equal(v.status,"PASS",JSON.stringify(v));assert.equal(v.s12Verified,true);
 assert.equal(v.negativeReport.status,"CANCELLED");assert.equal(v.assignment.workerId,worker);
 assert.deepEqual(f.stages,["ROUTING","DISPATCH","COMPLETION"]);
});
test("wrong negative report owner blocks before cancellation and new submission",async()=>{
 const f=fixture({prior:true});f.opts.manifest.priorNegativeReport.id=id(11);
 const v=await runLifecycle(f.opts);
 assert.equal(v.status,"BLOCKED");assert.deepEqual(f.stages,[]);
 assert.ok(!f.calls.some(c=>c.path.endsWith("/cancel")||c.path==="/api/reports"));
});
test("missing assigned-worker notification stops before start or completion",async()=>{
 const f=fixture({notice:false}),v=await runLifecycle(f.opts);
 assert.equal(v.status,"BLOCKED");assert.equal(v.s12Verified,undefined);
 assert.deepEqual(f.stages,["ROUTING","DISPATCH"]);
 assert.ok(!f.calls.some(c=>c.path.endsWith("/start")||c.path.endsWith("/completion")));
});
test("S12 can pass independently without submitting completion",async()=>{
 const f=fixture({routine:true,prior:true});f.opts.manifest={...f.opts.manifest,expectedCompletion:"S12_ONLY",after:[]};f.opts.after=[];
 const v=await runLifecycle(f.opts);
 assert.equal(v.status,"PASS_S12",JSON.stringify(v));assert.equal(v.s12Verified,true);
 assert.deepEqual(f.stages,["ROUTING","DISPATCH"]);
 assert.ok(!f.calls.some(c=>c.path.endsWith("/start")));
});
test("assessed completion held for genuine manual review stays unresolved",async()=>{
 const f=fixture({review:true,prior:true});f.opts.manifest={...f.opts.manifest,expectedCompletion:"HUMAN_REVIEW"};
 const v=await runLifecycle(f.opts);
 assert.equal(v.status,"PASS_HUMAN_REVIEW",JSON.stringify(v));assert.equal(v.s13Verified,true);
 assert.deepEqual(f.stages,["ROUTING","DISPATCH"]);assert.equal(v.completion.orderStatus,"COMPLETION_SUBMITTED");
});
test("unverified scoped grant cleanup cannot pass S12",async()=>{
 const f=fixture({cleanup:false}),v=await runLifecycle(f.opts);
 assert.equal(v.status,"BLOCKED");assert.equal(v.s12Verified,undefined);
 assert.deepEqual(f.stages,["ROUTING"]);
 assert.ok(!f.calls.some(c=>c.path.endsWith("/start")));
});

