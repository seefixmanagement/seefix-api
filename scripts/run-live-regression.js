// Live SEEFIX development/test API. Only login POSTs and authenticated GETs; no business writes.
import {readFile,writeFile} from "node:fs/promises";
import {parseArgs} from "node:util";
import {fileURLToPath} from "node:url";
import path from "node:path";
const allowedFields=["status","agentStatus","urgency","category","minPriority","imageCount","routingAction","routeCandidate","nextAction","routingJobStatus","safetySignal","draftStatus","reviewDecision","workOrderStatus","procurementHandoffStatus"];
export function validateCases(cases){
 if(!Array.isArray(cases)||cases.length<1||cases.length>30)throw Error("Provide 1–30 regression cases.");
 const seen=new Set();
 for(const c of cases){
  if(!c||typeof c.id!=="string"||!/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(c.id)||!/^RPT-\d{4}-\d{6}$/.test(c.reportNo)||seen.has(c.id.toLowerCase()))throw Error("Each case requires a distinct report UUID and report number.");
  seen.add(c.id.toLowerCase());
  if(!c.expected||typeof c.expected!=="object"||Array.isArray(c.expected)||typeof c.expected.status!=="string"||Object.keys(c.expected).some(k=>!allowedFields.includes(k)))throw Error("Each case requires an expected status and supported assertions.");
  for(const [k,v] of Object.entries(c.expected)){
   if(k==="minPriority"||k==="imageCount"){if(!Number.isInteger(v)||v<0||v>(k==="minPriority"?100:5))throw Error("Invalid numeric expectation.");}
   else if(k==="routeCandidate"){if(v!==null&&!["INTERNAL","PROCUREMENT"].includes(v))throw Error("Invalid route candidate.");}
   else if(typeof v!=="string"||!v||v.length>200)throw Error("Invalid string expectation.");
  }
  if(c.reporterAccess!==undefined&&typeof c.reporterAccess!=="boolean")throw Error("Invalid reporter access expectation.");
 }
 return cases;
}
export async function runLiveRegression({cases,admin,reporter,origin="https://seefix-api.vercel.app",fetcher=fetch,waitSeconds=0,delay=ms=>new Promise(resolve=>setTimeout(resolve,ms)),signalFactory=()=>AbortSignal.timeout(15000)}){
 validateCases(cases);
 if(origin!=="https://seefix-api.vercel.app")throw Error("Unexpected origin; refusing to transmit test credentials.");
 if(!Number.isInteger(waitSeconds)||waitSeconds<0||waitSeconds>180)throw Error("Wait must be 0–180 seconds.");
 if(!admin?.email||!admin?.password||!reporter?.email||!reporter?.password)throw Error("Admin and Reporter test credentials required.");
 const checks=[],measurements=[];
 const check=(name,ok,detail)=>{checks.push({name,status:ok?"PASS":"FAIL",...(detail===undefined?{}:{detail})});return ok;};
 const blocked=(name,detail)=>checks.push({name,status:"BLOCKED",detail});
 async function request(path,{token,method="GET",body}={}){
  const headers={Accept:"application/json",...(token?{Authorization:"Bearer "+token}:{})};
  if(body!==undefined)headers["Content-Type"]="application/json";
  try{
   const res=await fetcher(origin+path,{method,headers,body:body===undefined?undefined:JSON.stringify(body),redirect:"error",signal:signalFactory()});
   let json=null;try{json=await res.json();}catch{}
   return {status:res.status,json};
  }catch{return {status:0,json:null};}
 }
 async function login(role,account){
  const a=await request("/api/auth/login",{method:"POST",body:{email:account.email,password:account.password}});
  if(!check(role+" authentication",a.status===200&&a.json?.user?.role===role&&typeof a.json?.accessToken==="string",{http:a.status}))return null;
  const token=a.json.accessToken;
  const me=await request("/api/auth/me",{token});
  return check(role+" session identity",me.status===200&&me.json?.user?.role===role,{http:me.status})?token:null;
 }
 const health=await request("/health");
 check("Deployed API, database and Rust Agent health",health.status===200&&health.json?.status==="ok"&&health.json?.components?.database?.reachable===true&&health.json?.components?.agent?.reachable===true&&health.json?.components?.agent?.response?.status==="ok",{http:health.status});
 const anonymous=await request("/api/automation/workflow/control");
 check("Anonymous automation access denied",anonymous.status===401,{http:anonymous.status});
 const at=await login("ADMIN",admin),rt=await login("REPORTER",reporter);
 if(!at||!rt)blocked("Authenticated live regression","Required test account could not authenticate.");
 else{
  const control=await request("/api/automation/workflow/control",{token:at});
  const flags=["RoutingEnabled","InternalDispatchEnabled","ExternalDispatchEnabled","HybridDispatchEnabled","CompletionEnabled"];
  check("SHADOW mode with all autonomous execution paths disabled",control.status===200&&control.json?.control?.Mode==="SHADOW"&&flags.every(k=>control.json.control[k]===false)&&control.json.control.TestExecution==null,{http:control.status,mode:control.json?.control?.Mode??null});
  check("Automation machine endpoint configured",control.status===200&&control.json?.machineExecutionAvailable===true);
  for(const path of ["/api/automation/workflow/control","/api/automation/workflow/jobs","/api/automation/decisions/reports/"+cases[0].id]){
   const deny=await request(path,{token:rt});check("Reporter denied "+path.split("/").slice(3,5).join("/"),deny.status===403,{http:deny.status});
  }
  const healthJobs=await request("/api/automation/workflow/jobs",{token:at});
  const hj=healthJobs.json;
  const hasJobs=check("Live automation queue and telemetry",healthJobs.status===200&&Array.isArray(hj?.items)&&Array.isArray(hj?.workers)&&Array.isArray(hj?.safety),{http:healthJobs.status});
  if(hasJobs)for(const lane of ["SAFETY","WORKFLOW"])check(lane+" current healthy heartbeat",hj.workers.some(w=>w.Lane===lane&&w.Recent===true&&["IDLE","RUNNING","COMPLETED","PROCESSING","OK"].includes(w.Status)));
  for(const scenario of cases){
   const label=scenario.reportNo,expected=scenario.expected,deadline=Date.now()+waitSeconds*1000;
   let detail;
   do{
    detail=await request("/api/reports/"+scenario.id,{token:at});
    if(detail.status!==200||detail.json?.report?.Status===expected.status||["CANCELLED","RESOLVED","NO_ACTION","DUPLICATE"].includes(detail.json?.report?.Status)||Date.now()>=deadline)break;
    await delay(Math.min(3000,Math.max(0,deadline-Date.now())));
   }while(Date.now()<deadline);
   const d=detail.json,r=d?.report;
   if(!check(label+" report identity",detail.status===200&&typeof r?.Id==="string"&&r.Id.toLowerCase()===scenario.id.toLowerCase()&&r.ReportNo===label,{http:detail.status}))continue;
   const observed={status:r.Status,agentStatus:r.AgentStatus,urgency:r.AiRecommendedUrgency,category:r.AiCategory,minPriority:Number(r.PriorityScore),imageCount:Array.isArray(d.images)?d.images.length:null,draftStatus:d.maintenanceRequest?.Status??null,reviewDecision:d.maintenanceReview?.Decision??null,workOrderStatus:d.workOrder?.Status??null,procurementHandoffStatus:d.procurementHandoff?.Status??null};
   if(r.PriorityScore==null||!Number.isFinite(observed.minPriority))observed.minPriority=null;
   if(["routingAction","routeCandidate","nextAction"].some(k=>Object.hasOwn(expected,k))){
    const p=await request("/api/automation/decisions/reports/"+scenario.id,{token:at});
    check(label+" routing decision endpoint",p.status===200&&!!p.json?.proposal,{http:p.status});
    observed.routingAction=p.json?.proposal?.action;
    observed.routeCandidate=p.json?.proposal?.planning?.routeCandidate;
    observed.nextAction=p.json?.proposal?.planning?.nextAction;
    if(p.json?.proposal?.planning)check(label+" advisory plan cannot authorize execution",p.json.proposal.planning.executionAuthorized===false);
   }
   // Refresh telemetry after polling; the initial snapshot may precede the assessment.
   const telemetry=await request("/api/automation/workflow/jobs",{token:at});
   const jobs=telemetry.json;
   const currentJobs=telemetry.status===200&&Array.isArray(jobs?.items)&&Array.isArray(jobs?.safety);
   if(Object.hasOwn(expected,"routingJobStatus")){
    const matches=currentJobs?jobs.items.filter(j=>j.EntityId?.toLowerCase()===scenario.id.toLowerCase()&&j.TaskType==="ROUTING"):[];
    observed.routingJobStatus=matches[0]?.Status;
   }
   if(Object.hasOwn(expected,"safetySignal"))observed.safetySignal=currentJobs&&jobs.safety.some(s=>s.ReportNo===label&&s.Signal===expected.safetySignal)?expected.safetySignal:undefined;
   for(const [k,want] of Object.entries(expected)){
    if(observed[k]===undefined&&["routingJobStatus","safetySignal"].includes(k)){blocked(label+" "+k,"Not found in bounded recent telemetry; no evidence of a pass.");continue;}
    const actual=observed[k]??null;
    check(label+" "+k,k==="minPriority"?typeof actual==="number"&&actual>=want:actual===want&&observed[k]!==undefined,{expected:want,actual});
   }
   const rp=await request("/api/reports/"+scenario.id,{token:rt});
   if(scenario.reporterAccess===false)check(label+" cross-account report access denied",[403,404].includes(rp.status),{http:rp.status});
   else check(label+" Reporter and Admin see same report",rp.status===200&&rp.json?.report?.ReportNo===label&&rp.json?.report?.Status===r.Status&&Array.isArray(rp.json?.images)&&rp.json.images.length===observed.imageCount,{http:rp.status});
   const elapsed=(from,to)=>{const a=Date.parse(from),b=Date.parse(to);return Number.isFinite(a)&&Number.isFinite(b)&&b>=a?b-a:null;};
   const safety=currentJobs?jobs.safety.find(s=>s.ReportNo===label&&s.Signal==="ASSESSMENT_CRITICAL"):null;
   measurements.push({reportNo:label,agentProcessingMs:elapsed(r.AgentStartedAt,r.AgentCompletedAt),submissionToAssessmentMs:elapsed(r.CreatedAt,r.AgentCompletedAt),submissionToSafetyEscalationMs:elapsed(r.CreatedAt,safety?.CreatedAt)});
  }
 }
 return {scope:"LIVE_AUTHENTICATED_READ_ONLY",generatedAt:new Date().toISOString(),checks,measurements,allLiveAssertionsPassed:checks.length>0&&checks.every(c=>c.status==="PASS"),fullAutonomousWorkflowVerified:false,notCovered:["Creation of new reports or completion images","Autonomous business mutations and real external delivery","Independent image/model accuracy","Physical Android UI interactions","Concurrency and recovery under actual live load"]};
}
async function main(){
 const {values}=parseArgs({options:{"case-file":{type:"string"},"report-id":{type:"string"},"report-no":{type:"string"},"expect-status":{type:"string"},"expect-urgency":{type:"string"},"expect-priority-min":{type:"string"},"expect-safety":{type:"string"},"expect-routing":{type:"string"},"expect-next-action":{type:"string"},"expect-routing-job":{type:"string"},"wait-seconds":{type:"string",default:"0"},output:{type:"string"}}});
 let cases;
 if(values["case-file"]){
  if(values["report-id"]||values["report-no"]||Object.keys(values).some(k=>k.startsWith("expect-")))throw Error("Choose either a case file or a single report.");
  cases=JSON.parse(await readFile(values["case-file"],"utf8"));
 }else{
  const expected={status:values["expect-status"]};
  for(const [flag,key] of [["expect-urgency","urgency"],["expect-priority-min","minPriority"],["expect-safety","safetySignal"],["expect-routing","routingAction"],["expect-next-action","nextAction"],["expect-routing-job","routingJobStatus"]]){
   if(values[flag]!==undefined)expected[key]=key==="minPriority"?Number(values[flag]):values[flag];
  }
  if(expected.status==="PENDING_REVIEW")expected.agentStatus="COMPLETED";
  cases=[{id:values["report-id"],reportNo:values["report-no"],expected}];
 }
 validateCases(cases);
 const output=values.output??"live-regression-"+Date.now()+".json";
 await writeFile(output,"",{flag:"wx",mode:0o600});
 try{
  const e=process.env;
  const result=await runLiveRegression({cases,waitSeconds:Number(values["wait-seconds"]),admin:{email:e.SEEFIX_REGRESSION_ADMIN_EMAIL||"admin.test@seefix.local",password:e.SEEFIX_REGRESSION_ADMIN_PASSWORD||e.SEEFIX_REGRESSION_PASSWORD},reporter:{email:e.SEEFIX_REGRESSION_REPORTER_EMAIL||"reporter@seefix.local",password:e.SEEFIX_REGRESSION_REPORTER_PASSWORD||e.SEEFIX_REGRESSION_PASSWORD}});
  await writeFile(output,JSON.stringify(result,null,2),{mode:0o600});
  console.log(JSON.stringify(result,null,2));
  if(!result.allLiveAssertionsPassed)process.exitCode=1;
 }catch{await writeFile(output,JSON.stringify({scope:"LIVE_AUTHENTICATED_READ_ONLY",allLiveAssertionsPassed:false,error:"Regression could not run. Check credentials, input and connectivity."},null,2));throw Error("Regression could not run.");}
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url))main().catch(()=>{console.error("Live regression failed or could not start. Check arguments, test credentials, connectivity and a new output path.");process.exitCode=1;});
