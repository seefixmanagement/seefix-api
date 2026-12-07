// Dedicated SEEFIX test accounts only. No business mutations or image transfers.
import {writeFile} from "node:fs/promises";
const origin="https://seefix-api.vercel.app";
const password=process.env.SEEFIX_REGRESSION_PASSWORD;
if(!password){console.error("Missing SEEFIX_REGRESSION_PASSWORD repository secret.");process.exit(1);}
const accounts=[["admin.test","ADMIN"],["maintenance.staff","MAINTENANCE_STAFF"],["maintenance.supervisor","MAINTENANCE_SUPERVISOR"],["procurement","PROCUREMENT"],["worker","WORKER"],["reporter","REPORTER"]];
const checks=[],tokens=new Map();
const check=(name,ok,http)=>{checks.push({name,status:ok?"PASS":"FAIL",...(http===undefined?{}:{http})});return ok;};
async function request(path,token,body){
 try{
  const res=await fetch(origin+path,{method:body?"POST":"GET",redirect:"error",signal:AbortSignal.timeout(20000),headers:{Accept:"application/json",...(token?{Authorization:"Bearer "+token}:{}),...(body?{"Content-Type":"application/json"}:{})},...(body?{body:JSON.stringify(body)}:{})});
  return {http:res.status,data:await res.json().catch(()=>null)};
 }catch{return {http:0,data:null};}
}
const health=await request("/health");
check("API/database/Rust/Ollama health",health.http===200&&health.data?.status==="ok"&&health.data?.components?.agent?.response?.components?.ollama?.modelAvailable===true,health.http);
const anon=await request("/api/automation/workflow/control");
check("Anonymous workflow denied",anon.http===401,anon.http);
for(const [name,role] of accounts){
 const credential=role==="REPORTER"?process.env.SEEFIX_REGRESSION_REPORTER_PASSWORD:password;
 if(!credential){check(role+" configured credential",false);continue;}
 const login=await request("/api/auth/login",null,{email:name+"@seefix.local",password:credential});
 const token=login.data?.accessToken;
 if(!check(role+" login",login.http===200&&login.data?.user?.role===role&&typeof token==="string",login.http))continue;
 const me=await request("/api/auth/me",token);
 if(check(role+" identity",me.http===200&&me.data?.user?.role===role,me.http))tokens.set(role,token);
}
for(const [role,token] of tokens){
 const refs=await request("/api/reference/buildings",token);
 check(role+" registered buildings",refs.http===200&&Array.isArray(refs.data?.items)&&refs.data.items.some(b=>b.isActive===true),refs.http);
 const control=await request("/api/automation/workflow/control",token);
 const privileged=["ADMIN","MAINTENANCE_SUPERVISOR"].includes(role);
 check(role+" workflow authorization",control.http===(privileged?200:403),control.http);
 if(privileged&&control.http===200){
  const c=control.data?.control;
  check(role+" clean SHADOW and no execution grant",c?.Mode==="SHADOW"&&c.TestExecution==null&&["RoutingEnabled","InternalDispatchEnabled","ExternalDispatchEnabled","HybridDispatchEnabled","CompletionEnabled"].every(k=>c[k]===false));
  check(role+" machine execution configured",control.data?.machineExecutionAvailable===true);
 }
 const orders=await request("/api/work-orders",token);
 check(role+" work order list authorization",["PROCUREMENT","REPORTER"].includes(role)?orders.http===403:orders.http===200&&Array.isArray(orders.data?.items),orders.http);
}
const admin=tokens.get("ADMIN");
if(admin){
 const jobs=await request("/api/automation/workflow/jobs",admin);
 check("Live queue telemetry",jobs.http===200&&Array.isArray(jobs.data?.items)&&Array.isArray(jobs.data?.workers)&&Array.isArray(jobs.data?.safety),jobs.http);
 for(const lane of ["SAFETY","WORKFLOW"])check(lane+" recent healthy heartbeat",jobs.data?.workers?.some(w=>w.Lane===lane&&w.Recent===true&&["IDLE","RUNNING","COMPLETED","PROCESSING","OK"].includes(w.Status))===true);
 const list=await request("/api/work-orders",admin);
 for(const [reportNo,orderNo] of [["RPT-2026-000047","WO-2026-000010"],["RPT-2026-000043","WO-2026-000009"]]){
  const row=list.data?.items?.find(x=>x.workOrderNo===orderNo&&x.reportNo===reportNo);
  if(!check(orderNo+" existing test work order",!!row&&row.status==="COMPLETED"))continue;
  const detail=await request("/api/work-orders/"+row.id,admin);
  const w=detail.data?.workOrder;
  if(!check(orderNo+" completion assessment and images",detail.http===200&&w?.Status==="COMPLETED"&&w.CompletionAgentStatus==="COMPLETED"&&detail.data?.images?.length>0,detail.http))continue;
  const report=await request("/api/reports/"+w.ReportId,admin);
  check(reportNo+" persisted report and review",report.http===200&&report.data?.report?.ReportNo===reportNo&&report.data.report.Status==="RESOLVED"&&report.data.report.AgentStatus==="COMPLETED"&&report.data?.images?.length>0&&!!report.data?.maintenanceReview,report.http);
  if(tokens.has("REPORTER")){
   const own=await request("/api/reports/"+w.ReportId,tokens.get("REPORTER"));
   check(reportNo+" reporter sees own resolved report",own.http===200&&own.data?.report?.ReportNo===reportNo&&own.data.report.Status==="RESOLVED",own.http);
  }
  const routing=await request("/api/automation/decisions/reports/"+w.ReportId,admin);
  check(reportNo+" terminal routing defers to review",routing.http===200&&routing.data?.proposal?.action==="HUMAN_REVIEW",routing.http);
  const completion=await request("/api/automation/decisions/work-orders/"+row.id,admin);
  check(orderNo+" terminal completion defers to review",completion.http===200&&completion.data?.proposal?.action==="HUMAN_REVIEW",completion.http);
 }
}else check("Administrator required for historical test records",false);
const report={scope:"AUTHENTICATED_LIVE_TEST_ACCOUNT_READ_ONLY",checks,passed:checks.filter(x=>x.status==="PASS").length,failed:checks.filter(x=>x.status==="FAIL").length,reporterLoginTested:tokens.has("REPORTER"),autonomousLifecycleVerified:false,globalActivationAuthorized:false,limitations:["Login updates last-login timestamps and rate-limit counters only; no business mutations requested.","Existing terminal test records, not new autonomous workflow execution.","No reporter password reset."]};
await writeFile("live-test-account-results.json",JSON.stringify(report,null,2));
console.log(JSON.stringify(report,null,2));if(report.failed)process.exitCode=1;
