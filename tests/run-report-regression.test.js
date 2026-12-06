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

test("direct multi-image uploads use only signed Cloudinary destination without bearer token",async()=>{
 const f=mockScenario(),digests=["a".repeat(64),"b".repeat(64)];
 let uploads=0,posted=false;
 const files=digests.map(sha256=>({bytes:new Uint8Array([255,216,255,0]),type:"image/jpeg",sha256}));
 // The mock stores a multipart description; translate the JSON direct report to the same fixture.
 const fetcher=async(url,opts)=>{
  if(url.endsWith("/api/uploads/sign"))return {status:200,json:async()=>({uploadUrl:"https://api.cloudinary.com/v1_1/fixture/image/upload",fields:{signature:"fixture",timestamp:1}})};
  if(url.startsWith("https://api.cloudinary.com/")){
   assert.equal(opts.headers?.Authorization,undefined);
   assert.equal(opts.redirect,"error");
   uploads++;return {status:200,json:async()=>({public_id:"fixture/image-"+uploads})};
  }
  if(url.endsWith("/api/reports")&&opts.method==="POST"){
   const body=JSON.parse(opts.body);assert.deepEqual(body.imageDigests,digests);assert.deepEqual(body.imagePublicIds,["fixture/image-1","fixture/image-2"]);
   posted=true;const form=testForm();form.append("description",body.description);
   const res=await f.mock(url,{...opts,body:form});return {status:res.status,json:async()=>({...await res.json(),imageCount:2})};
  }
  const res=await f.mock(url,opts);
  if(url.endsWith("/api/reports/"+reportId))return {status:res.status,json:async()=>({...await res.json(),images:[{},{}]})};
  return res;
 };
 const result=await runReportRegression({...options,cases:[{...testCase,transport:"direct",images:["a.jpg","b.jpg"],files}],fetcher});
 assert.equal(result.allPassed,true,JSON.stringify(result));assert.equal(uploads,2);assert.equal(posted,true);assert.equal(f.state().cancelled,true);
});
test("unexpected signed upload destination is rejected before transferring any photo",async()=>{
 const f=mockScenario();let transfers=0;
 const fetcher=async(url,opts)=>{
  if(url.endsWith("/api/uploads/sign"))return {status:200,json:async()=>({uploadUrl:"https://example.invalid/upload",fields:{}})};
  if(!url.startsWith("https://seefix-api.vercel.app/")){transfers++;throw Error("unexpected transfer");}
  return f.mock(url,opts);
 };
 const result=await runReportRegression({...options,cases:[{...testCase,transport:"direct"}],fetcher});
 assert.equal(result.allPassed,false);assert.equal(transfers,0);assert.equal(f.state().created,false);assert.equal(f.state().cancelled,false);
});

test("installed scoped grant stops ordinary report submission",async()=>{
 const f=mockScenario();
 const result=await runReportRegression({...options,fetcher:async(url,opts)=>url.endsWith("/control")?{status:200,json:async()=>({control:{Mode:"SHADOW",RoutingEnabled:false,InternalDispatchEnabled:false,ExternalDispatchEnabled:false,HybridDispatchEnabled:false,CompletionEnabled:false,TestExecution:{expiresAt:new Date(Date.now()+60000).toISOString()}}})}:f.mock(url,opts)});
 assert.equal(result.allPassed,false);assert.equal(f.state().created,false);assert.equal(f.state().cancelled,false);
});
