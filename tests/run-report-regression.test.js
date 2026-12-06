import test from "node:test";
import assert from "node:assert/strict";
import {runReportRegression,validateReportCases,imageType} from "../scripts/run-report-regression.js";
const id="10000000-0000-4000-8000-000000000001",reportId="20000000-0000-4000-8000-000000000001",rid="30000000-0000-4000-8000-000000000001";
const testCase={...{"name":"routine","transport":"multipart","images":["fixture.jpg"],"approvedForTransfer":true,"building":"Fixture","description":"Fixture","expectedMinUrgency":"Low"},files:[{bytes:new Uint8Array([255,216,255,0]),type:"image/jpeg",sha256:"a".repeat(64)}]};
const credentials={"admin":{"email":"admin.test@seefix.local","password":"fixture"},"reporter":{"email":"reporter@seefix.local","password":"fixture"}};
function mockScenario({activeInitially=false,mode="SHADOW",ambiguous=false,unrelated=false,badUrgency=false}={}){
 let active=activeInitially,created=false,cancelled=false,marker="",calls=[];
 const mock=async(url,opts)=>{
  const p=url.slice("https://seefix-api.vercel.app".length),method=opts.method,body=typeof opts.body==="string"?JSON.parse(opts.body):opts.body,token=opts.headers?.Authorization;
  calls.push({p,method});
  let status=200,j;
  if(p==="/api/auth/login"){const admin=body.email==="admin.test@seefix.local";j={user:{role:admin?"ADMIN":"REPORTER",id:admin?"admin":rid,email:body.email},accessToken:admin?"admin":"reporter"};}
  else if(p.endsWith("/control"))j={control:{Mode:mode,RoutingEnabled:false,InternalDispatchEnabled:false,ExternalDispatchEnabled:false,HybridDispatchEnabled:false,CompletionEnabled:false}};
  else if(p.endsWith("/my/active"))j={canSubmit:!active,activeReport:active?{id:reportId}:null};
  else if(p==="/api/reports"&&method==="POST"){created=true;active=true;marker=body.get("description");j={id:reportId,reportNo:"RPT-2026-000001",imageCount:1};status=201;if(ambiguous)throw Error("connection lost");}
  else if(p.endsWith("/cancel")){cancelled=true;active=false;j={};}
  else if(p==="/api/reports/"+reportId)j={report:{Id:reportId,ReporterId:rid,ClientReportId:unrelated?"different":id,Description:marker,ReportNo:"RPT-2026-000001",Status:cancelled?"CANCELLED":"PENDING_REVIEW",AgentStatus:"COMPLETED",AiRecommendedUrgency:badUrgency?"unknown":"High",canCancel:!cancelled,CreatedAt:"2026-12-06T17:42:00Z",AgentStartedAt:"2026-12-06T17:42:01Z",AgentCompletedAt:"2026-12-06T17:42:20Z"},images:[{}]};
  else {status=404;j={};}
  return {status,json:async()=>j};
 };
 return {mock,calls,state:()=>({active,created,cancelled})};
}
function testForm(){const map=new Map();return {append:(k,v)=>map.set(k,v),get:k=>map.get(k)};}
const options={cases:[testCase],...credentials,newId:()=>id,makeForm:testForm,makeBlob:()=>null,approvedImageTransfer:true,cancelCreated:true};
test("real submission and cleanup contract uses only exact run-owned records",async()=>{
 const f=mockScenario(),o=await runReportRegression({...options,fetcher:f.mock});
 assert.equal(o.allPassed,true,JSON.stringify(o));
 assert.equal(o.fullAutonomousWorkflowVerified,false);
 assert.equal(o.cases[0].agentProcessingMs,19000);
 assert.equal(f.state().cancelled,true);
 assert.ok(f.calls.filter(x=>x.method==="POST").every(x=>["/api/auth/login","/api/reports","/api/reports/"+reportId+"/cancel"].includes(x.p)));
});
test("existing active report or autonomous mode blocks all report writes",async()=>{
 for(const opts of [{activeInitially:true},{mode:"AUTONOMOUS"}]){
  const f=mockScenario(opts),o=await runReportRegression({...options,fetcher:f.mock});
  assert.equal(o.allPassed,false);assert.equal(f.state().created,false);assert.equal(f.state().cancelled,false);
 }
});
test("ambiguous submit recovers and cancels own record only; failed urgency is not a pass",async()=>{
 for(const p of [{ambiguous:true},{ambiguous:true,unrelated:true},{badUrgency:true}]){
  const f=mockScenario(p),o=await runReportRegression({...options,fetcher:f.mock});
  assert.equal(o.allPassed,false);assert.equal(f.state().cancelled,!p.unrelated);
 }
});
test("explicit transfer and valid image format required",async()=>{
 assert.equal(imageType(new Uint8Array([0,0,0])),null);
 assert.throws(()=>validateReportCases([{...testCase,approvedForTransfer:false}]));
 await assert.rejects(runReportRegression({...options,approvedImageTransfer:false,fetcher:()=>{throw Error("must not fetch")}}),/Explicit image transfer/);
});
