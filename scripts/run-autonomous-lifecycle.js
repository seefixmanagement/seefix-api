// Single-case live lifecycle observer. Uses actual API/agents and scoped execution.
// This runner never approves a model-generated scope, changes global execution
// flags, or supplies detector/sign-off verdicts. Explicit test-only simulated
// readiness is isolated by the API to the marked demonstration order.
import {randomUUID,createHash} from "node:crypto";
import {readFile,realpath,stat,writeFile} from "node:fs/promises";
import {parseArgs} from "node:util";
import {fileURLToPath} from "node:url";
import path from "node:path";
import {imageType} from "./run-report-regression.js";
import {runScopedRegression} from "./run-scoped-regression.js";
const origin="https://seefix-api.vercel.app";
const SYSTEM_ACTOR="f3000000-0000-4000-8000-000000000001";
const uuid=v=>typeof v==="string"&&/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(v);
const testAccount=v=>typeof v==="string"&&/^regression-[a-z0-9._-]{1,70}@seefix\.local$/i.test(v);
const requireFact=(ok,msg)=>{if(!ok)throw Error(msg);};
const cleanShadow=c=>c?.Mode==="SHADOW"&&c.TestExecution===null&&["RoutingEnabled","InternalDispatchEnabled","ExternalDispatchEnabled","HybridDispatchEnabled","CompletionEnabled"].every(k=>c[k]===false);
export function validateLifecycle(input){
 requireFact(input?.confirmDemoOnly===true&&input.approvedImageTransfer===true,"Explicit demonstration and image-transfer authorization required.");
 requireFact(typeof input.approvalReference==="string"&&input.approvalReference.startsWith("REGRESSION TEST:")&&input.approvalReference.length<=500,"Existing approved demo policy reference required.");
 requireFact(testAccount(input.reporterEmail)&&testAccount(input.workerEmail)&&input.reporterEmail!==input.workerEmail,"Distinct dedicated test reporter and worker required.");
 if(input.simulateDemoReadiness===true){
  const runId=input.approvalReference.slice("REGRESSION TEST: ".length);
  requireFact(/^[a-z0-9-]{8,32}$/.test(runId)&&input.approvalReference==="REGRESSION TEST: "+runId&&input.reporterEmail==="regression-"+runId+"-reporter@seefix.local"&&input.workerEmail==="regression-"+runId+"-worker@seefix.local","Simulated readiness requires matching bootstrap-created demonstration identities.");
 }
 const registered=uuid(input.locationId)&&input.building===undefined&&input.floor===undefined&&input.roomOrArea===undefined;
 const buildingOnly=input.locationId===undefined&&typeof input.building==="string"&&input.building.trim()===input.building&&input.building.length>0&&input.building.length<=300&&input.floor===undefined&&input.roomOrArea===undefined;
 requireFact((registered||buildingOnly)&&typeof input.description==="string"&&input.description.trim()&&input.description.length<=3500,"Provide exactly one registered facility location ID or existing building name, and a test description.");
 requireFact(Number.isInteger(input.waitSeconds)&&input.waitSeconds>=30&&input.waitSeconds<=600,"Wait must be 30-600 seconds.");
 for(const field of ["before","after"]){
  const files=input[field];
  const minimum=field==="after"&&input.expectedCompletion==="S12_ONLY"?0:1;
  requireFact(Array.isArray(files)&&files.length>=minimum&&files.length<=5&&files.every(x=>typeof x==="string"&&x.trim())&&new Set(files).size===files.length,"Provide "+minimum+"-5 distinct existing "+field+" evidence paths.");
 }
 requireFact(["COMPLETED","REWORK_REQUIRED","HUMAN_REVIEW","S12_ONLY"].includes(input.expectedCompletion),"Explicit reviewed completion expectation required.");
 if(input.priorNegativeReport!==undefined){
  requireFact(uuid(input.priorNegativeReport.id)&&/^RPT-\d{4}-\d{6}$/.test(input.priorNegativeReport.reportNo),"Exact prior negative report identity required.");
 }
 if(["S12_ONLY","HUMAN_REVIEW"].includes(input.expectedCompletion))requireFact(!!input.priorNegativeReport,"S12/S13 acceptance requires the exact prior negative report evidence.");
 return input;
}
async function loadFiles(names,root){
 const result=[];
 for(const name of names){
  requireFact(!path.isAbsolute(name),"Use relative evidence paths.");
  const resolved=await realpath(path.resolve(root,name)),relative=path.relative(root,resolved);
  requireFact(relative&&relative!==".."&&!relative.startsWith(".."+path.sep)&&!path.isAbsolute(relative),"Evidence path outside manifest directory.");
  const info=await stat(resolved);
  requireFact(info.isFile()&&info.size>0&&info.size<=10*1024*1024,"Invalid evidence size.");
  const bytes=await readFile(resolved),type=imageType(bytes);
  requireFact(type,"Unsupported evidence type.");
  result.push({bytes,type,sha256:createHash("sha256").update(bytes).digest("hex")});
 }
 return result;
}
export async function runLifecycle({manifest,before,after,adminPassword,demoPassword,approved=false,fetcher=fetch,scoped=runScopedRegression,clock=Date.now,delay=ms=>new Promise(r=>setTimeout(r,ms)),save=async()=>{},newId=randomUUID}){
 validateLifecycle(manifest);
 requireFact(approved===true&&adminPassword&&demoPassword,"Explicit live demo execution and local test credentials required.");
 for(const [files,names] of [[before,manifest.before],[after,manifest.after]]){
  requireFact(Array.isArray(files)&&files.length===names.length&&files.every(f=>f.bytes?.length>0&&f.bytes.length<=10*1024*1024&&imageType(f.bytes)===f.type&&createHash("sha256").update(f.bytes).digest("hex")===f.sha256),"Evidence bytes or digest mismatch.");
 }
 const hashes=[...before,...after].map(f=>f.sha256);
 requireFact(new Set(hashes).size===hashes.length,"Duplicate before/after evidence is not eligible.");
 const result={scope:"LIVE_SCOPED_AUTONOMOUS_LIFECYCLE",status:"BLOCKED",globalActivationAuthorized:false,fullAutonomousWorkflowVerified:false,scopedLifecycleVerified:false,checks:[],stages:[],limitations:["Existing reviewed demo policy and actual authoritative server screening required.","If explicitly requested, test-only readiness is simulated and labeled; it is not physical readiness. No detector verdict or technical sign-off is supplied.","Worker start and completion submission represent demonstration actions only. No physical repair is claimed."]};
 const check=async(name,ok,detail)=>{result.checks.push({name,status:ok?"PASS":"BLOCKED",...(detail?{detail}:{})});await save(result);requireFact(ok,name);};
 async function request(endpoint,{token,method="GET",body,timeout=15000}={}){
  const res=await fetcher(origin+endpoint,{method,headers:{Accept:"application/json",...(token?{Authorization:"Bearer "+token}:{}),...(body===undefined?{}:{"Content-Type":"application/json"})},body:body===undefined?undefined:JSON.stringify(body),redirect:"error",signal:AbortSignal.timeout(timeout)});
  return {status:res.status,body:await res.json().catch(()=>null)};
 }
 async function login(email,password,role){
  const v=await request("/api/auth/login",{method:"POST",body:{email,password}});
  requireFact(v.status===200&&v.body?.user?.email?.toLowerCase()===email.toLowerCase()&&v.body.user.role===role&&uuid(v.body.user.id)&&typeof v.body.accessToken==="string","Dedicated test login failed.");
  return {id:v.body.user.id,token:v.body.accessToken};
 }
 async function upload(token,purpose,files){
  const ids=[];
  for(const file of files){
   const sign=await request("/api/uploads/sign",{token,method:"POST",body:{purpose}});
   const url=sign.body?.uploadUrl,fields=sign.body?.fields;
   requireFact(sign.status===200&&typeof url==="string"&&/^https:\/\/api\.cloudinary\.com\/v1_1\/[a-zA-Z0-9_-]+\/image\/upload$/.test(url)&&fields&&typeof fields==="object","Signed upload unavailable.");
   const form=new FormData();
   for(const [k,v] of Object.entries(fields))form.append(k,String(v));
   form.append("file",new Blob([file.bytes],{type:file.type}),file.type==="image/png"?"evidence.png":file.type==="image/webp"?"evidence.webp":"evidence.jpg");
   const r=await fetcher(url,{method:"POST",body:form,redirect:"error",signal:AbortSignal.timeout(60000)});
   const b=await r.json().catch(()=>null);
   requireFact(r.status===200&&typeof b?.public_id==="string"&&b.public_id.length<=255,"Evidence transfer failed.");
   ids.push(b.public_id);
  }
  return {imagePublicIds:ids,imageDigests:files.map(f=>f.sha256)};
 }
 let admin,reporter,worker,reportId,reportNo,clientId,marker,orderId;
 const control=async()=>{const r=await request("/api/automation/workflow/control",{token:admin.token});return r.status===200?r.body:null;};
 const shadow=async()=>{const v=await control();return cleanShadow(v?.control)&&v.machineExecutionAvailable===true;};
 const own=async()=>{
  const r=await request("/api/reports/"+reportId,{token:admin.token});
  const d=r.body,v=d?.report;
  requireFact(r.status===200&&v?.Id===reportId&&v.ReporterId===reporter.id&&v.ClientReportId===clientId&&v.Description?.startsWith(marker)&&v.ReportNo===reportNo,"Run-owned report identity not verified.");
  return d;
 };
 const getOrder=async()=>{
  const r=await request("/api/work-orders/"+orderId,{token:admin.token});
  const w=r.body?.workOrder;
  requireFact(r.status===200&&w?.Id===orderId&&w.ReportId===reportId&&w.RouteType==="INTERNAL","Run-owned internal work order not verified.");
  return w;
 };
 async function poll(read,ready,label){
  const deadline=clock()+manifest.waitSeconds*1000;
  do{
   const v=await read();
   if(ready(v))return v;
   if(clock()>=deadline)break;
   await delay(Math.min(3000,Math.max(0,deadline-clock())));
  }while(clock()<deadline);
  throw Error(label);
 }
 async function stage(name,paths,expected){
  const evidence=await scoped({manifest:{approvalReference:manifest.approvalReference,paths,waitSeconds:manifest.waitSeconds,cases:[{id:reportId,reportNo,expected}]},password:adminPassword,approved:true,fetcher,clock,delay,save:async v=>{result.currentStage={name,evidence:v};await save(result);}});
  result.stages.push({name,evidence});delete result.currentStage;
  await check(name,evidence.allPassed===true&&evidence.cleanup==="REVOKED_VERIFIED");
 }
 try{
  admin=await login("admin.test@seefix.local",adminPassword,"ADMIN");
  reporter=await login(manifest.reporterEmail,demoPassword,"REPORTER");
  worker=await login(manifest.workerEmail,demoPassword,"WORKER");
  await check("Dedicated accounts authenticated",reporter.id!==worker.id);
  await check("Clean SHADOW; machine execution available",await shadow());
  const policy=await request("/api/automation/policies",{token:admin.token});
  await check("Existing reviewed demo approval",policy.status===200&&policy.body?.active?.ApprovalReference===manifest.approvalReference&&Date.parse(policy.body.active.ExpiresAt)>clock()+(manifest.waitSeconds*5+180)*1000);
  if(manifest.priorNegativeReport){
   const prior=manifest.priorNegativeReport;
   const old=await request("/api/reports/"+prior.id,{token:admin.token});
   const v=old.body?.report;
   await check("Exact owned negative test report and assessment",old.status===200&&v?.Id===prior.id&&v.ReportNo===prior.reportNo&&v.ReporterId===reporter.id&&v.Description?.startsWith("REGRESSION TEST ")&&v.AgentStatus==="COMPLETED"&&v.ScopeDecision==="Insufficient Image"&&!old.body?.maintenanceRequest&&!old.body?.workOrder);
   result.negativeReport={id:prior.id,reportNo:prior.reportNo,scopeDecision:v.ScopeDecision,status:v.Status};await save(result);
   if(v.Status==="PENDING_REVIEW"||v.Status==="SUBMITTED"){
    const cancelled=await request("/api/reports/"+prior.id+"/cancel",{token:reporter.token,method:"POST",body:{reason:"REGRESSION TEST ONLY - insufficient image evidence; cancelling this exact owned test report before the S12/S13 demonstration."}});
    await check("Authorized cancellation of exact negative test report",cancelled.status===200,{httpStatus:cancelled.status,errorCode:cancelled.body?.error?.code??cancelled.body?.code??null});
   }
   const verified=await request("/api/reports/"+prior.id,{token:admin.token});
   await check("Negative test report cancellation persisted",verified.status===200&&verified.body?.report?.Id===prior.id&&verified.body.report.Status==="CANCELLED");
   result.negativeReport.status="CANCELLED";await save(result);
  }
  const active=await request("/api/reports/my/active",{token:reporter.token});
  await check("Dedicated reporter has no active report",active.status===200&&active.body?.canSubmit===true&&active.body?.activeReport===null);
  if(manifest.building!==undefined){
   const buildings=await request("/api/reference/buildings",{token:reporter.token});
   await check("Existing active registered building",buildings.status===200&&Array.isArray(buildings.body?.items)&&buildings.body.items.filter(b=>b.name===manifest.building&&b.isActive===true).length===1);
  }
  clientId=newId();marker="REGRESSION TEST "+clientId+" | ";result.clientReportId=clientId;await save(result);
  const payload=await upload(reporter.token,"report-image",before);
  await check("SHADOW retained before report submission",await shadow());
  const created=await request("/api/reports",{token:reporter.token,method:"POST",timeout:90000,body:{...payload,...(manifest.locationId!==undefined?{locationId:manifest.locationId}:{building:manifest.building}),description:marker+manifest.description,clientReportId:clientId}});
  if(uuid(created.body?.id)){reportId=created.body.id;reportNo=created.body.reportNo;result.reportId=reportId;result.reportNo=reportNo;await save(result);}
  await check("Report submitted through normal reporter API",created.status===201&&uuid(reportId)&&/^RPT-\d{4}-\d{6}$/.test(reportNo)&&created.body.imageCount===before.length);
  const assessed=await poll(own,d=>d.report.AgentStatus==="COMPLETED"&&d.report.Status==="PENDING_REVIEW"&&d.maintenanceRequest?.Status==="DRAFT","Assessment or draft did not finish.");
  await check("Assessment, draft and exact evidence persisted",assessed.images?.length===before.length&&!assessed.workOrder&&!assessed.maintenanceReview&&(manifest.locationId!==undefined?assessed.report.LocationId===manifest.locationId:assessed.report.LocationId===null&&assessed.report.Building===manifest.building));
  result.assessment={agentStatus:assessed.report.AgentStatus,scopeDecision:assessed.report.ScopeDecision??null,requestId:assessed.maintenanceRequest.Id??null,requestNo:assessed.maintenanceRequest.RequestNo??null};await save(result);
  const routing=await request("/api/automation/decisions/reports/"+reportId,{token:admin.token});
  const p=routing.body?.proposal;
  const supportedRoutine=p?.simpleRoutine===true&&p.ruleIds?.includes("S06_ROUTINE_INTERNAL")&&p.facts?.authenticityAdvisory===true&&p.facts?.knownLocation===true&&p.facts?.categoryEligible===true&&p.facts?.internalCapabilityVerified===true;
  await check("Real authoritative screening and reviewed routine scope",routing.status===200&&p?.action==="INTERNAL"&&p.facts?.safetyReviewRequired===false&&(supportedRoutine||p.facts?.authenticityPassed===true),{action:p?.action??null,reason:p?.reason??null,simpleRoutine:supportedRoutine});
  await stage("Agent routing and work order creation",["ROUTING"],{route:"INTERNAL",workOrderStatus:"PENDING_ASSIGNMENT"});
  const routed=await own();orderId=routed.workOrder?.Id;result.workOrderId=orderId;
  await check("System actor created the internal work order",uuid(orderId)&&routed.maintenanceReview?.ReviewedBy===SYSTEM_ACTOR&&routed.workOrder.CreatedBy===SYSTEM_ACTOR);
  result.workOrderNo=routed.workOrder?.WorkOrderNo??null;result.maintenanceRequestId=routed.maintenanceRequest?.Id??null;await save(result);
  if(manifest.simulateDemoReadiness===true){
   await check("SHADOW retained before explicitly simulated readiness",await shadow());
   const w=await getOrder(),runId=manifest.approvalReference.slice("REGRESSION TEST: ".length);
   const readiness=await request("/api/automation/operations/work-orders/"+orderId+"/readiness",{token:admin.token,method:"PUT",body:{
    demoSimulation:true,demoApprovalReference:manifest.approvalReference,demoWorkerId:worker.id,
    expectedUpdatedAt:w.UpdatedAt,materialsReady:true,equipmentReady:true,accessReady:true,authorizationReady:true,
    requiredDepartment:"REGRESSION TEST "+runId,plan:{plannedStartAt:new Date(clock()+120000).toISOString(),plannedLaborHours:0.1,plannedCrewSize:1},
    evidenceReference:manifest.approvalReference+" | SIMULATED readiness for isolated software regression; not actual facility authorization",
    expiresAt:new Date(Math.min(Date.parse(policy.body.active.ExpiresAt),clock()+1800000)).toISOString()
   }});
   await check("Explicit isolated demo readiness recorded",readiness.status===200&&readiness.body?.readiness?.WorkOrderId===orderId);
  }
  const preview=await request("/api/work-orders/"+orderId+"/dispatch-preview",{token:admin.token});
  const proposal=preview.body?.preview??preview.body?.proposal??preview.body;
  await check("Independent current operational readiness and test personnel",preview.status===200&&proposal?.action==="RECOMMEND_INTERNAL"&&proposal.leadUserId===worker.id,{action:proposal?.action??null,reason:proposal?.reason??null});
  await stage("Agent personnel selection and dispatch",["DISPATCH"],{route:"INTERNAL",workOrderStatus:"ASSIGNED"});
  const assigned=await getOrder();
  await check("System assigned only dedicated test worker",assigned.Status==="ASSIGNED"&&assigned.AssignedBy===SYSTEM_ACTOR&&assigned.ResponsibleLeadUserId===worker.id);
  const notices=await request("/api/notifications",{token:worker.token});
  const assignment=notices.body?.items?.filter(n=>n.entityId===orderId&&n.type==="WORK_ORDER_ASSIGNED");
  await check("Assigned worker notification persisted",notices.status===200&&assignment?.length===1&&!!assignment[0].id&&!!assignment[0].createdAt);
  result.assignment={orderId,workerId:worker.id,assignedBy:assigned.AssignedBy,notificationId:assignment[0].id,notificationCreatedAt:assignment[0].createdAt};await save(result);
  await check("S12 grants cleared; global SHADOW unchanged",await shadow());
  result.s12Verified=!!result.negativeReport;await save(result);
  if(manifest.expectedCompletion==="S12_ONLY"){
   result.status="PASS_S12";return result;
  }
  await check("SHADOW retained before worker action",await shadow());
  const started=await request("/api/work-orders/"+orderId+"/start",{token:worker.token,method:"POST"});
  await check("Worker-role start API",started.status===200&&started.body?.workOrder?.Status==="IN_PROGRESS"&&started.body.workOrder.StartedBy===worker.id);
  const completionPayload=await upload(worker.token,"completion-image",after);
  await check("SHADOW retained before completion evidence",await shadow());
  const submitted=await request("/api/work-orders/"+orderId+"/completion",{token:worker.token,method:"POST",timeout:90000,body:{...completionPayload,repairNotes:"REGRESSION TEST ONLY - demonstration evidence; no actual repair or technical certification is claimed."}});
  await check("Worker-role completion evidence API",submitted.status===200&&submitted.body?.workOrder?.Status==="COMPLETION_SUBMITTED"&&submitted.body.workOrder.CompletionSubmittedBy===worker.id);
  await poll(getOrder,w=>w.Status==="COMPLETION_SUBMITTED"&&w.CompletionAgentStatus==="COMPLETED","Completion assessment did not finish.");
  const decision=await request("/api/automation/decisions/work-orders/"+orderId,{token:admin.token});
  if(manifest.expectedCompletion==="HUMAN_REVIEW"){
   const pending=await getOrder(),reason=decision.body?.proposal?.reason;
   await check("Assessed completion held for human review",decision.status===200&&decision.body?.proposal?.action==="HUMAN_REVIEW"&&typeof reason==="string"&&reason.length>0&&reason!=="Work order completion is not assessed or no longer pending."&&pending.Status==="COMPLETION_SUBMITTED"&&pending.CompletionAgentStatus==="COMPLETED"&&pending.CompletionSubmittedBy===worker.id);
   result.completion={action:"HUMAN_REVIEW",reason,orderStatus:pending.Status,completionAgentStatus:pending.CompletionAgentStatus};
   const reportFinal=await own();
   await check("Manual exception leaves report unresolved",reportFinal.report.Status!=="RESOLVED"&&await shadow());
   result.s13Verified=true;result.status="PASS_HUMAN_REVIEW";return result;
  }
  const expectedAction=manifest.expectedCompletion==="COMPLETED"?"COMPLETE":"REWORK";
  await check("Real completion policy permits expected transition",decision.status===200&&decision.body?.proposal?.action===expectedAction&&decision.body.proposal.facts?.authenticityPassed===true,{action:decision.body?.proposal?.action??null,reason:decision.body?.proposal?.reason??null});
  const expected={route:"INTERNAL",workOrderStatus:manifest.expectedCompletion,...(expectedAction==="COMPLETE"?{reportStatus:"RESOLVED"}:{})};
  await stage("Agent completion or rework",["COMPLETION"],expected);
  const final=await own(),work=await getOrder();
  await check("Final persisted state and system actor",work.Status===manifest.expectedCompletion&&(expectedAction==="COMPLETE"?work.CompletedBy===SYSTEM_ACTOR&&final.report.Status==="RESOLVED":final.report.Status!=="RESOLVED"));
  if(expectedAction==="COMPLETE"){
   const notices=await request("/api/notifications",{token:reporter.token});
   await check("Reporter resolution notification persisted",notices.status===200&&notices.body?.items?.some(n=>n.entityId===reportId&&n.type==="REPORT_RESOLVED"));
  }
  await check("All grants cleared; global SHADOW unchanged",await shadow());
  result.status="PASS";result.scopedLifecycleVerified=true;result.s13Verified=true;
 }catch(e){
  // Preserve run identities for review; never cancel or approve a partly
  // executed lifecycle, never retry an ambiguous mutation automatically.
  result.status="BLOCKED";result.blocker=result.checks.at(-1)?.status==="BLOCKED"?result.checks.at(-1).name:"Lifecycle stopped; inspect the last recorded stage and run-owned identities.";
 }finally{
  await save(result);
 }
 return result;
}
const usage="Usage: npm run regression:lifecycle -- --case-file PRIVATE.json --output NEW.json [--execute-demo --approved-image-transfer]";
async function main(){
 let values;
 try{({values}=parseArgs({options:{help:{type:"boolean",short:"h"},"case-file":{type:"string"},output:{type:"string"},"execute-demo":{type:"boolean"},"approved-image-transfer":{type:"boolean"}}}));}
 catch{console.error("Invalid command arguments. "+usage);process.exitCode=1;return;}
 if(values.help){console.log(usage+"\nWithout both execution flags, validates local evidence only and records PLAN_ONLY; no network requests. Live execution requires reviewed demo policy, dedicated accounts, registered location or active building, original before/after images and local SEEFIX_REGRESSION_ADMIN_PASSWORD (or SEEFIX_REGRESSION_PASSWORD) plus SEEFIX_DEMO_PASSWORD.");return;}
 if(!values["case-file"]||!values.output){console.error("Missing --case-file or --output. "+usage);process.exitCode=1;return;}
 let file,manifest,before,after;
 try{file=await realpath(values["case-file"]);manifest=JSON.parse(await readFile(file,"utf8"));}
 catch{console.error("Case manifest could not be read or parsed as JSON. No network requests made.");process.exitCode=1;return;}
 try{validateLifecycle(manifest);}
 catch(e){console.error("Invalid case manifest: "+e.message);process.exitCode=1;return;}
 try{before=await loadFiles(manifest.before,path.dirname(file));after=await loadFiles(manifest.after,path.dirname(file));requireFact(new Set([...before,...after].map(f=>f.sha256)).size===before.length+after.length,"Duplicate before/after evidence.");}
 catch{console.error("Evidence preflight failed: use distinct supported images, 1-5 per group, relative to the manifest, each at most 10 MiB. No network requests made.");process.exitCode=1;return;}
 try{await writeFile(values.output,"",{flag:"wx",mode:0o600});}
 catch{console.error("Cannot create new output journal. Choose an unused writable file in an existing directory.");process.exitCode=1;return;}
 const save=result=>writeFile(values.output,JSON.stringify(result,null,2),{mode:0o600});
 if(!values["execute-demo"]||!values["approved-image-transfer"]){
  const plan={scope:"PLAN_ONLY",status:"BLOCKED",reason:"Explicit live execution and transfer flags absent.",beforeCount:before.length,afterCount:after.length};await save(plan);console.log(JSON.stringify(plan,null,2));
  process.exitCode=1;return;
 }
 const adminPassword=process.env.SEEFIX_REGRESSION_ADMIN_PASSWORD||process.env.SEEFIX_REGRESSION_PASSWORD,demoPassword=process.env.SEEFIX_DEMO_PASSWORD;
 if(!adminPassword||!demoPassword){const blocked={scope:"LIVE_SCOPED_AUTONOMOUS_LIFECYCLE",status:"BLOCKED",blocker:"Missing local test credentials: SEEFIX_REGRESSION_ADMIN_PASSWORD (or SEEFIX_REGRESSION_PASSWORD) and SEEFIX_DEMO_PASSWORD.",globalActivationAuthorized:false,scopedLifecycleVerified:false};await save(blocked);console.error(blocked.blocker);process.exitCode=1;return;}
 const result=await runLifecycle({manifest,before,after,approved:true,adminPassword,demoPassword,save});
 console.log(JSON.stringify(result,null,2));if(result.status!=="PASS")process.exitCode=1;
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url))main().catch(()=>{console.error("Lifecycle stopped before or during setup. Check the journal; no automatic approval or global activation.");process.exitCode=1;});

