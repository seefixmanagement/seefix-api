import test from "node:test";
import assert from "node:assert/strict";
import {runScopedRegression} from "../scripts/run-scoped-regression.js";
const id="00000000-0000-4000-8000-000000000001",gid="00000000-0000-4000-8000-000000000002",manifest={"approvalReference":"REGRESSION TEST: fixture","paths":["ROUTING"],"waitSeconds":10,"cases":[{"id":"00000000-0000-4000-8000-000000000001","reportNo":"RPT-2026-000001","expected":{"route":"INTERNAL","workOrderStatus":"PENDING_ASSIGNMENT"}}]};
function fake({existing=false,reject=false,ambiguous=false}={}){
 let grant=existing?{grantId:"other"}:null,armed=false,cleared=false,puts=0;
 const c=()=>({Mode:"SHADOW",RoutingEnabled:false,InternalDispatchEnabled:false,ExternalDispatchEnabled:false,HybridDispatchEnabled:false,CompletionEnabled:false,TestExecution:grant});
 const fetcher=async(url,opts)=>{
  const p=url.slice("https://seefix-api.vercel.app".length);
  let status=200,b;
  if(p==="/api/auth/login")b={user:{role:"ADMIN",email:"admin.test@seefix.local"},accessToken:"fixture"};
  else if(p==="/api/automation/policies")b={active:{ApprovalReference:manifest.approvalReference,ExpiresAt:"2099-01-01T00:00:00Z"}};
  else if(p==="/api/reports/"+id)b={report:{Id:id,ReportNo:manifest.cases[0].reportNo,Status:armed?"REVIEWED":"PENDING_REVIEW"},maintenanceReview:armed?{Decision:"INTERNAL"}:null,workOrder:armed?{Status:"PENDING_ASSIGNMENT"}:null};
  else if(p.endsWith("/control")){
   if(opts.method==="PUT"){
    puts++;const data=JSON.parse(opts.body);
    if(data.testExecution){if(reject){status=409;}else{grant=data.testExecution;armed=true;if(ambiguous)throw Error("connection lost");}}
    else if(data.clearTestGrantId===grant?.grantId){grant=null;cleared=true;}else status=409;
   }
   b={control:c(),machineExecutionAvailable:true};
  }else{status=404;b={};}
  return {status,json:async()=>b};
 };
 return {fetcher,state:()=>({grant,armed,cleared,puts})};
}
const options={manifest,password:"fixture",approved:true,newId:()=>gid};
test("scope grant observes expected new transition and revokes only itself",async()=>{const m=fake(),v=await runScopedRegression({...options,fetcher:m.fetcher});assert.equal(v.allPassed,true,JSON.stringify(v));assert.equal(m.state().cleared,true);});
test("existing grant is untouched; ambiguous submit is cleared only by matching ID",async()=>{for(const p of [{existing:true},{reject:true},{ambiguous:true}]){const m=fake(p),v=await runScopedRegression({...options,fetcher:m.fetcher});assert.equal(v.allPassed,false);if(p.existing)assert.equal(m.state().puts,0);if(p.ambiguous)assert.equal(m.state().cleared,true);}});
