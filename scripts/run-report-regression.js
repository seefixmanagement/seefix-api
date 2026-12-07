// Explicit live test report submission; never approves, dispatches or completes maintenance.
import {createHash,randomUUID} from "node:crypto";
import {readFile,realpath,stat,writeFile} from "node:fs/promises";
import {fileURLToPath} from "node:url";
import {parseArgs} from "node:util";
import path from "node:path";
const levels=["Low","Medium","High","Critical"];
export function validateReportCases(cases){
 if(!Array.isArray(cases)||cases.length<1||cases.length>20)throw Error("Provide 1–20 reviewed report cases.");
 const names=new Set();
 for(const c of cases){
  if(!c||typeof c.name!=="string"||!/^[a-zA-Z0-9_-]{1,60}$/.test(c.name)||names.has(c.name))throw Error("Distinct safe case names required.");
  names.add(c.name);
  if(c.approvedForTransfer!==true||!["direct","multipart"].includes(c.transport)||!Array.isArray(c.images)||c.images.length<1||c.images.length>5||c.images.some(p=>typeof p!=="string"||!p.trim()))throw Error("Explicit image transfer, transport and 1–5 images required.");
  if(typeof c.building!=="string"||!c.building.trim()||c.building.length>300||typeof c.description!=="string"||!c.description.trim()||c.description.length>3500||!levels.includes(c.expectedMinUrgency))throw Error("Building, description and independently reviewed urgency floor required.");
  for(const k of ["floor","roomOrArea","expectedCategory"])if(c[k]!==undefined&&(typeof c[k]!=="string"||c[k].length>300))throw Error("Invalid optional case field.");
  if(c.expectedSafetySignal!==undefined&&!["REPORTER_TEXT","ASSESSMENT_CRITICAL"].includes(c.expectedSafetySignal))throw Error("Invalid safety signal expectation.");
 }
 return cases;
}
export function imageType(bytes){
 if(bytes.length>=3&&bytes[0]===255&&bytes[1]===216&&bytes[2]===255)return "image/jpeg";
 if(bytes.length>=8&&[137,80,78,71,13,10,26,10].every((v,i)=>bytes[i]===v))return "image/png";
 if(bytes.length>=12&&[82,73,70,70].every((v,i)=>bytes[i]===v)&&[87,69,66,80].every((v,i)=>bytes[8+i]===v))return "image/webp";
 return null;
}
export async function runReportRegression({cases,admin,reporter,fetcher=fetch,makeForm=()=>new FormData(),makeBlob=(bytes,type)=>new Blob([bytes],{type}),signalFactory=ms=>AbortSignal.timeout(ms),newId=randomUUID,delay=ms=>new Promise(r=>setTimeout(r,ms)),clock=Date.now,onProgress=async()=>{},waitSeconds=180,approvedImageTransfer=false,cancelCreated=false}){
 validateReportCases(cases);
 if(!approvedImageTransfer||!cancelCreated)throw Error("Explicit image transfer and cancellation of only run-created reports required.");
 if(!Number.isInteger(waitSeconds)||waitSeconds<10||waitSeconds>300)throw Error("Wait must be 10–300 seconds.");
 if(!admin?.password||!reporter?.password||!/^.+@seefix\.local$/i.test(admin.email)||!/^.+@seefix\.local$/i.test(reporter.email))throw Error("Dedicated local test account credentials required.");
 // All original files must be loaded and validated before any network activity.
 for(const c of cases){
  if(!Array.isArray(c.files)||c.files.length!==c.images.length||c.files.some(f=>!f.bytes||f.bytes.length===0||f.bytes.length>10*1024*1024||imageType(f.bytes)!==f.type||!/^[a-f0-9]{64}$/.test(f.sha256)))throw Error("Invalid prepared image.");
  if(c.transport==="multipart"&&c.files.reduce((n,f)=>n+f.bytes.length,0)>3*1024*1024)throw Error("Multipart fixtures must total at most 3 MiB; use direct upload for larger files.");
 }
 const origin="https://seefix-api.vercel.app",result={scope:"LIVE_REPORT_SUBMISSION_AND_ASSESSMENT_SHADOW",checks:[],cases:[],allPassed:false,fullAutonomousWorkflowVerified:false};
 const add=(name,ok,detail)=>{result.checks.push({name,status:ok?"PASS":"FAIL",...(detail?{detail}:{})});return ok;};
 const requireOk=(ok,message)=>{if(!ok)throw Error(message);};
 async function request(path,{token,method="GET",json,form,timeout=15000}={}){
  const headers={Accept:"application/json",...(token?{Authorization:"Bearer "+token}:{})};
  if(json!==undefined)headers["Content-Type"]="application/json";
  try{
   const res=await fetcher(origin+path,{method,headers,body:form??(json===undefined?undefined:JSON.stringify(json)),redirect:"error",signal:signalFactory(timeout)});
   return {status:res.status,body:await res.json().catch(()=>null)};
  }catch{return {status:0,body:null};}
 }
 async function login(role,account){
  const res=await request("/api/auth/login",{method:"POST",json:{email:account.email,password:account.password}});
  const u=res.body?.user;
  requireOk(res.status===200&&u?.role===role&&typeof u.id==="string"&&typeof res.body?.accessToken==="string"&&String(u.email).toLowerCase()===account.email.toLowerCase(),"Test login failed or role/account mismatch.");
  return {id:u.id,token:res.body.accessToken};
 }
 const a=await login("ADMIN",admin),r=await login("REPORTER",reporter);
 add("Dedicated Admin and Reporter authenticated",true);
 async function shadow(){
  const c=await request("/api/automation/workflow/control",{token:a.token});
  return c.status===200&&c.body?.control?.Mode==="SHADOW"&&["RoutingEnabled","InternalDispatchEnabled","ExternalDispatchEnabled","HybridDispatchEnabled","CompletionEnabled"].every(k=>c.body.control[k]===false)&&c.body.control.TestExecution==null;
 }
 async function noActive(){
  const active=await request("/api/reports/my/active",{token:r.token});
  return active.status===200&&active.body?.canSubmit===true&&active.body?.activeReport===null;
 }
 async function detail(id,token=r.token){return request("/api/reports/"+id,{token});}
 const safeId=id=>typeof id==="string"&&/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(id);
 function owned(d,entry,marker){
  const v=d.body?.report;
  return d.status===200&&safeId(v?.Id)&&v.ReporterId===r.id&&v.ClientReportId===entry.clientReportId&&typeof v.Description==="string"&&v.Description.startsWith(marker);
 }
 async function cleanup(entry,marker){
  // Recover an ambiguous submit only if the active record proves exact run ownership.
  let id=entry.reportId;
  if(!id){
   const active=await request("/api/reports/my/active",{token:r.token});
   if(active.status===200&&active.body?.canSubmit===true&&active.body?.activeReport===null)return {status:"NO_REPORT_CREATED"};
   const candidate=active.body?.activeReport?.id;
   if(!safeId(candidate))return {status:"UNVERIFIED_ACTIVE_REPORT"};
   const d=await detail(candidate);
   if(!owned(d,entry,marker))return {status:"UNRELATED_ACTIVE_REPORT_UNTOUCHED"};
   id=candidate;entry.reportId=id;entry.reportNo=d.body.report.ReportNo;
  }
  const d=await detail(id);
  if(!owned(d,entry,marker))return {status:"OWNERSHIP_UNVERIFIED_NO_CANCELLATION"};
  if(d.body.report.Status!=="CANCELLED"){
   if(d.body.report.canCancel!==true||d.body.maintenanceReview||d.body.workOrder||d.body.procurementHandoff)return {status:"NO_LONGER_ELIGIBLE_NO_CANCELLATION"};
   const cancelled=await request("/api/reports/"+id+"/cancel",{token:r.token,method:"POST",json:{reason:"Automated regression test cleanup"}});
   if(cancelled.status!==200)return {status:"CANCELLATION_FAILED",http:cancelled.status};
  }
  const final=await detail(id);
  if(!owned(final,entry,marker)||final.body.report.Status!=="CANCELLED"||!await noActive())return {status:"CLEANUP_UNVERIFIED"};
  return {status:"CANCELLED_VERIFIED"};
 }
 if(!add("SHADOW preflight; all execution switches off",await shadow())||!add("Reporter has no active report; existing reports preserved",await noActive())){await onProgress(result);return result;}
 for(const c of cases){
  const entry={name:c.name,clientReportId:newId(),transport:c.transport,reportId:null,reportNo:null,state:"PREPARING",assertions:[]};
  result.cases.push(entry);
  const marker="REGRESSION TEST "+entry.clientReportId+" | ";
  const verify=(name,ok,detail)=>{entry.assertions.push({name,status:ok?"PASS":"FAIL",...(detail?{detail}:{})});return ok;};
  let attempted=false;
  try{
   requireOk(await shadow(),"Automation mode changed; stop.");
   requireOk(await noActive(),"Reporter already has an active report; do not touch it.");
   await onProgress(result);
   const fields={description:marker+c.description,building:c.building,floor:c.floor??"",roomOrArea:c.roomOrArea??"",clientReportId:entry.clientReportId};
   let payload;
   if(c.transport==="direct"){
    const publicIds=[];
    const signed=await request("/api/uploads/sign",{token:r.token,method:"POST",json:{purpose:"report-image"}});
    const url=signed.body?.uploadUrl,params=signed.body?.fields;
    requireOk(signed.status===200&&typeof url==="string"&&/^https:\/\/api\.cloudinary\.com\/v1_1\/[a-zA-Z0-9_-]+\/image\/upload$/.test(url)&&params&&typeof params==="object","Invalid signed Cloudinary upload destination.");
    for(const file of c.files){
     const f=makeForm();for(const [k,v] of Object.entries(params))f.append(k,String(v));
     f.append("file",makeBlob(file.bytes,file.type),file.type==="image/png"?"test.png":file.type==="image/webp"?"test.webp":"test.jpg");
     const res=await fetcher(url,{method:"POST",body:f,redirect:"error",signal:signalFactory(60000)});
     const body=await res.json().catch(()=>null);
     requireOk(res.status===200&&typeof body?.public_id==="string"&&body.public_id.length<=255,"Direct fixture upload failed; pending uploads use existing cleanup.");
     publicIds.push(body.public_id);
    }
    payload={json:{...fields,imagePublicIds:publicIds,imageDigests:c.files.map(f=>f.sha256)}};
   }else{
    const f=makeForm();for(const [k,v] of Object.entries(fields))f.append(k,v);
    for(const file of c.files)f.append("images",makeBlob(file.bytes,file.type),file.type==="image/png"?"test.png":file.type==="image/webp"?"test.webp":"test.jpg");
    payload={form:f};
   }
   requireOk(await shadow(),"Automation mode changed before report creation.");
   requireOk(await noActive(),"Active report appeared before creation.");
   attempted=true;entry.state="SUBMITTING";await onProgress(result);
   const started=clock(),created=await request("/api/reports",{token:r.token,method:"POST",...payload,timeout:90000});
   if(safeId(created.body?.id)){entry.reportId=created.body.id;entry.reportNo=created.body.reportNo;}
   requireOk(verify("Report accepted",created.status===201&&safeId(entry.reportId)&&created.body?.imageCount===c.files.length,{http:created.status}),"Report submission failed or was ambiguous.");
   entry.state="ASSESSING";await onProgress(result);
   const deadline=clock()+waitSeconds*1000;
   let d;
   do{
    d=await detail(entry.reportId,a.token);
    if(d.status===200&&d.body?.report?.AgentStatus==="COMPLETED"&&d.body?.report?.Status==="PENDING_REVIEW")break;
    if(d.status===200&&["CANCELLED","RESOLVED","NO_ACTION","DUPLICATE"].includes(d.body?.report?.Status))break;
    if(clock()>=deadline)break;
    await delay(Math.min(3000,Math.max(0,deadline-clock())));
   }while(clock()<deadline);
   requireOk(owned(d,entry,marker),"Created report identity not verified.");
   const v=d.body.report;
   verify("Real agent assessment complete",v.AgentStatus==="COMPLETED"&&v.Status==="PENDING_REVIEW",{agentStatus:v.AgentStatus,businessStatus:v.Status});
   verify("Minimum reviewed urgency",levels.indexOf(v.AiRecommendedUrgency)>=levels.indexOf(c.expectedMinUrgency),{expected:c.expectedMinUrgency,actual:v.AiRecommendedUrgency??null});
   verify("All submitted images attached",Array.isArray(d.body.images)&&d.body.images.length===c.files.length);
   verify("No unauthorized downstream work",!d.body.maintenanceReview&&!d.body.workOrder&&!d.body.procurementHandoff&&await shadow());
   if(c.expectedCategory)verify("Expected category",v.AiCategory===c.expectedCategory,{expected:c.expectedCategory,actual:v.AiCategory??null});
   if(c.expectedSafetySignal){
    let safety=null;
    do{
     const jobs=await request("/api/automation/workflow/jobs",{token:a.token});
     safety=jobs.status===200&&Array.isArray(jobs.body?.safety)?jobs.body.safety.find(s=>s.ReportNo===entry.reportNo&&s.Signal===c.expectedSafetySignal):null;
     if(safety||clock()>=deadline)break;
     await delay(Math.min(2000,Math.max(0,deadline-clock())));
    }while(clock()<deadline);
    verify("Expected safety escalation observed",!!safety);
    const age=Date.parse(safety?.CreatedAt)-Date.parse(v.CreatedAt);
    entry.submissionToSafetyEscalationMs=Number.isFinite(age)&&age>=0?age:null;
   }
   const elapsed=Date.parse(v.AgentCompletedAt)-Date.parse(v.AgentStartedAt),total=Date.parse(v.AgentCompletedAt)-Date.parse(v.CreatedAt);
   entry.reportCreatedAt=v.CreatedAt??null;entry.agentStartedAt=v.AgentStartedAt??null;entry.agentCompletedAt=v.AgentCompletedAt??null;entry.recordedAiProcessingMs=Number.isFinite(Number(v.AiProcessingTimeMs))&&v.AiProcessingTimeMs!=null?Number(v.AiProcessingTimeMs):null;
   entry.agentProcessingMs=Number.isFinite(elapsed)&&elapsed>=0?elapsed:null;
   entry.submissionToAssessmentMs=Number.isFinite(total)&&total>=0?total:null;
   entry.observedWallMs=clock()-started;
  }catch(error){entry.assertions.push({name:"Case execution",status:"FAIL",detail:typeof error?.message==="string"&&/^(Automation mode changed|Reporter already|Active report appeared|Invalid signed|Direct fixture upload failed|Report submission failed|Created report identity)/.test(error.message)?error.message:"Case did not complete; inspect the saved evidence."});}
  finally{
   if(attempted){
    try{entry.cleanup=await cleanup(entry,marker);}catch{entry.cleanup={status:"CLEANUP_UNVERIFIED"};}
   }else entry.cleanup={status:"NO_REPORT_SUBMISSION_ATTEMPTED"};
   const cleaned=["CANCELLED_VERIFIED","NO_REPORT_CREATED","NO_REPORT_SUBMISSION_ATTEMPTED"].includes(entry.cleanup.status);
   verify("Only run-created report cancelled; no unrelated mutation",cleaned,entry.cleanup);
   entry.state=entry.assertions.every(x=>x.status==="PASS")?"PASS":"FAIL";
   await onProgress(result);
  }
  // Stop on the first failure rather than submit additional reports with uncertain state.
  if(entry.state!=="PASS")break;
 }
 result.allPassed=result.checks.every(x=>x.status==="PASS")&&result.cases.length===cases.length&&result.cases.every(x=>x.state==="PASS");
 await onProgress(result);return result;
}
async function main(){
 const {values}=parseArgs({options:{"case-file":{type:"string"},output:{type:"string"},"approved-image-transfer":{type:"boolean"},"cancel-created":{type:"boolean"},"wait-seconds":{type:"string",default:"180"}}});
 if(!values["case-file"]||!values["approved-image-transfer"]||!values["cancel-created"])throw Error("Missing case file or explicit approvals.");
 const manifest=await realpath(values["case-file"]),root=path.dirname(manifest);
 const cases=validateReportCases(JSON.parse(await readFile(manifest,"utf8")));
 for(const c of cases){
  c.files=[];
  for(const relative of c.images){
   if(path.isAbsolute(relative))throw Error("Images must be relative to manifest.");
   const absolute=await realpath(path.resolve(root,relative)),rel=path.relative(root,absolute);
   if(!rel||rel===".."||rel.startsWith(".."+path.sep)||path.isAbsolute(rel))throw Error("Image outside manifest directory.");
   const info=await stat(absolute);if(!info.isFile()||info.size<1||info.size>10*1024*1024)throw Error("Image size invalid.");
   const bytes=await readFile(absolute),type=imageType(bytes);if(!type)throw Error("Unsupported image bytes.");
   c.files.push({bytes,type,sha256:createHash("sha256").update(bytes).digest("hex")});
  }
 }
 const output=values.output??"report-regression-"+Date.now()+".json";
 await writeFile(output,"",{flag:"wx",mode:0o600});
 const e=process.env;
 const save=result=>writeFile(output,JSON.stringify(result,null,2),{mode:0o600});
 try{
  const result=await runReportRegression({cases,admin:{email:e.SEEFIX_REGRESSION_ADMIN_EMAIL||"admin.test@seefix.local",password:e.SEEFIX_REGRESSION_ADMIN_PASSWORD||e.SEEFIX_REGRESSION_PASSWORD},reporter:{email:e.SEEFIX_REGRESSION_REPORTER_EMAIL||"reporter@seefix.local",password:e.SEEFIX_REGRESSION_REPORTER_PASSWORD||e.SEEFIX_REGRESSION_PASSWORD},approvedImageTransfer:true,cancelCreated:true,waitSeconds:Number(values["wait-seconds"]),onProgress:save});
  await save(result);console.log(JSON.stringify(result,null,2));if(!result.allPassed)process.exitCode=1;
 }catch{console.error("Report regression stopped. Inspect the output journal and any created report before retrying.");process.exitCode=1;}
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url))main().catch(()=>{console.error("Report regression could not start. Verify approved local images, explicit flags, credentials and a new output file.");process.exitCode=1;});
