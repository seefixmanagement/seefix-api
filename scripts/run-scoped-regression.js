// Activate only an explicitly approved bounded regression grant; never change global execution flags.
import {randomUUID} from "node:crypto";
import {readFile,writeFile} from "node:fs/promises";
import {parseArgs} from "node:util";
import {fileURLToPath} from "node:url";
import path from "node:path";
const fields=["reportStatus","route","workOrderStatus","procurementHandoffStatus"];
export function validateManifest(input){
 if(!input||typeof input!=="object"||!Array.isArray(input.cases)||!input.cases.length||input.cases.length>10||typeof input.approvalReference!=="string"||!input.approvalReference.startsWith("REGRESSION TEST:")||input.approvalReference.length>500)throw Error("Reviewed regression-only reference and 1–10 cases required.");
 if(!Array.isArray(input.paths)||!input.paths.length||new Set(input.paths).size!==input.paths.length||input.paths.some(p=>!["ROUTING","DISPATCH","COMPLETION"].includes(p)))throw Error("Explicit permitted paths required.");
 if(!Number.isInteger(input.waitSeconds)||input.waitSeconds<10||input.waitSeconds>600)throw Error("Wait must be 10–600 seconds.");
 const seen=new Set();
 for(const c of input.cases){
  if(!c||typeof c.id!=="string"||!/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(c.id)||seen.has(c.id.toLowerCase())||typeof c.reportNo!=="string"||!/^RPT-\d{4}-\d{6}$/.test(c.reportNo)||!c.expected||typeof c.expected!=="object"||Array.isArray(c.expected)||!Object.keys(c.expected).length||Object.keys(c.expected).some(k=>!fields.includes(k)))throw Error("Invalid distinct report ID, report number or expected state.");
  seen.add(c.id.toLowerCase());
  for(const [k,v] of Object.entries(c.expected))if(typeof v!=="string"||!/^[A-Z_]{2,60}$/.test(v)||k==="route"&&!["INTERNAL","PROCUREMENT"].includes(v))throw Error("Invalid workflow expectation.");
 }
 return input;
}
export async function runScopedRegression({manifest,password,approved=false,fetcher=fetch,newId=randomUUID,clock=Date.now,delay=ms=>new Promise(r=>setTimeout(r,ms)),signalFactory=()=>AbortSignal.timeout(15000),save=async()=>{}}){
 validateManifest(manifest);
 if(approved!==true||!password)throw Error("Explicit test execution authorization and local test Admin password required.");
 const origin="https://seefix-api.vercel.app";
 const result={scope:"BOUNDED_LIVE_AUTONOMOUS_REGRESSION",grantId:newId(),checks:[],cases:[],allPassed:false,cleanup:"NOT_ARMED",limitations:["No global activation","No physical repair or independent evidence fabrication","External/hybrid live dispatch blocked","Existing matrix, reviewed scopes, screening, readiness and qualified test records required"]};
 let token,attempted=false;
 const off={mode:"SHADOW",internalDispatchEnabled:false,externalDispatchEnabled:false,hybridDispatchEnabled:false,routingEnabled:false,completionEnabled:false};
 const disabled=c=>c?.Mode==="SHADOW"&&["RoutingEnabled","InternalDispatchEnabled","ExternalDispatchEnabled","HybridDispatchEnabled","CompletionEnabled"].every(k=>c[k]===false);
 const add=(name,ok,detail)=>{result.checks.push({name,status:ok?"PASS":"FAIL",...(detail?{detail}:{})});return ok;};
 const ensure=(ok,message)=>{if(!ok)throw Error(message);};
 async function request(path,method="GET",body){
  try{
   const res=await fetcher(origin+path,{method,headers:{Accept:"application/json",...(token?{Authorization:"Bearer "+token}:{}),...(body?{"Content-Type":"application/json"}:{})},body:body?JSON.stringify(body):undefined,redirect:"error",signal:signalFactory()});
   return {status:res.status,body:await res.json().catch(()=>null)};
  }catch{return {status:0,body:null};}
 }
 const control=async()=>{const r=await request("/api/automation/workflow/control");return r.status===200?r.body:null;};
 async function observe(c){
  const res=await request("/api/reports/"+c.id);
  const d=res.body,r=d?.report;
  if(res.status!==200||typeof r?.Id!=="string"||r.Id.toLowerCase()!==c.id.toLowerCase()||r.ReportNo!==c.reportNo)return null;
  return {reportStatus:r.Status??null,route:d.maintenanceReview?.Decision??null,workOrderStatus:d.workOrder?.Status??null,procurementHandoffStatus:d.procurementHandoff?.Status??null};
 }
 const matches=(observed,expected)=>!!observed&&Object.entries(expected).every(([k,v])=>observed[k]===v);
 try{
  const login=await request("/api/auth/login","POST",{email:"admin.test@seefix.local",password});
  ensure(add("Dedicated test Admin login",login.status===200&&login.body?.user?.role==="ADMIN"&&login.body?.user?.email?.toLowerCase()==="admin.test@seefix.local"&&typeof login.body?.accessToken==="string"),"Test Admin authentication failed.");
  token=login.body.accessToken;
  const initial=await control();
  ensure(add("Global SHADOW, machine available, no existing grant",disabled(initial?.control)&&Object.hasOwn(initial.control,"TestExecution")&&initial.control.TestExecution===null&&initial.machineExecutionAvailable===true),"Migration, machine configuration or clean SHADOW preflight missing.");
  const policies=await request("/api/automation/policies");
  ensure(add("Exact active reviewed regression matrix",policies.status===200&&policies.body?.active?.ApprovalReference===manifest.approvalReference&&Date.parse(policies.body.active.ExpiresAt)>clock()+manifest.waitSeconds*1000+30000),"Approved active regression matrix missing or expiring.");
  for(const c of manifest.cases){
   const before=await observe(c);
   ensure(add(c.reportNo+" baseline and pending transition",!!before&&!matches(before,c.expected)),"Report inaccessible or all expected states were already true; no new transition can be proved.");
   result.cases.push({reportNo:c.reportNo,before,expected:c.expected,observed:before,status:"PENDING"});
  }
  const expiresAt=new Date(clock()+manifest.waitSeconds*1000+30000).toISOString();
  attempted=true;result.cleanup="PENDING";await save(result);
  const armed=await request("/api/automation/workflow/control","PUT",{...off,testExecution:{confirmTestOnly:true,grantId:result.grantId,approvalReference:manifest.approvalReference,reportIds:manifest.cases.map(c=>c.id),paths:manifest.paths,expiresAt}});
  ensure(add("Explicit scoped grant installed",armed.status===200&&disabled(armed.body?.control)&&armed.body.control.TestExecution?.grantId===result.grantId),"Scoped grant was rejected or response ambiguous.");
  const started=clock(),deadline=started+manifest.waitSeconds*1000;
  do{
   const current=await control();
   ensure(disabled(current?.control)&&current.control.TestExecution?.grantId===result.grantId&&Date.parse(current.control.TestExecution.expiresAt)>clock(),"Grant expired, changed or global control changed.");
   for(let i=0;i<manifest.cases.length;i++){
    const c=manifest.cases[i],entry=result.cases[i];
    const observed=await observe(c);entry.observed=observed;
    entry.status=matches(observed,c.expected)?"PASS":"PENDING";
    if(entry.status==="PASS"&&entry.elapsedMs===undefined)entry.elapsedMs=clock()-started;
   }
   await save(result);
   if(result.cases.every(c=>c.status==="PASS")||clock()>=deadline)break;
   await delay(Math.min(3000,Math.max(0,deadline-clock())));
  }while(clock()<deadline);
  for(const c of result.cases){if(c.status!=="PASS")c.status="FAIL";add(c.reportNo+" expected autonomous state",c.status==="PASS");}
 }catch(e){result.checks.push({name:"Execution stopped",status:"FAIL",detail:"Preflight, grant or state check failed; inspect named checks."});}
 finally{
  if(attempted&&token){
   try{
    const current=await control();
    if(current?.control?.TestExecution?.grantId===result.grantId&&disabled(current.control)){
     const cleared=await request("/api/automation/workflow/control","PUT",{...off,clearTestGrantId:result.grantId});
     const after=await control();
     result.cleanup=cleared.status===200&&disabled(after?.control)&&after.control.TestExecution===null?"REVOKED_VERIFIED":"UNVERIFIED";
    }else if(current&&disabled(current.control)&&current.control.TestExecution===null)result.cleanup="NO_GRANT_REMAINS";
    else result.cleanup="UNVERIFIED_NO_UNRELATED_CONTROL_WRITE";
   }catch{result.cleanup="UNVERIFIED";}
   add("Only own scoped grant removed or confirmed absent",["REVOKED_VERIFIED","NO_GRANT_REMAINS"].includes(result.cleanup));
  }
  result.allPassed=result.checks.every(c=>c.status==="PASS")&&result.cases.length===manifest.cases.length&&result.cases.every(c=>c.status==="PASS")&&result.cleanup==="REVOKED_VERIFIED";
  await save(result);
 }
 return result;
}
async function main(){
 const {values}=parseArgs({options:{"case-file":{type:"string"},"approve-test-execution":{type:"boolean"},output:{type:"string"}}});
 if(!values["case-file"]||!values["approve-test-execution"])throw Error("Reviewed case file and explicit execution approval required.");
 const manifest=validateManifest(JSON.parse(await readFile(values["case-file"],"utf8")));
 const output=values.output??"autonomous-regression-"+Date.now()+".json";
 await writeFile(output,"",{flag:"wx",mode:0o600});
 const save=result=>writeFile(output,JSON.stringify(result,null,2),{mode:0o600});
 const result=await runScopedRegression({manifest,password:process.env.SEEFIX_REGRESSION_ADMIN_PASSWORD||process.env.SEEFIX_REGRESSION_PASSWORD,approved:true,save});
 console.log(JSON.stringify(result,null,2));if(!result.allPassed)process.exitCode=1;
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url))main().catch(()=>{console.error("Autonomous regression stopped. Inspect journal; a grant has a bounded expiry. Never clear another run's grant.");process.exitCode=1;});
