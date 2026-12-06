import test from "node:test";
import assert from "node:assert/strict";
import {runLiveRegression,validateCases} from "../scripts/run-live-regression.js";
const sample=[{"id":"00000000-0000-4000-8000-000000000001","reportNo":"RPT-2026-000001","expected":{"status":"PENDING_REVIEW","agentStatus":"COMPLETED","urgency":"High","minPriority":75,"routingAction":"HUMAN_REVIEW","routeCandidate":null,"nextAction":"PROMPT_QUALIFIED_SAFETY_REVIEW","safetySignal":"ASSESSMENT_CRITICAL","routingJobStatus":"HUMAN_REVIEW_REQUIRED"}}];
const row={"Id":"00000000-0000-4000-8000-000000000001","ReportNo":"RPT-2026-000001","Status":"PENDING_REVIEW","AgentStatus":"COMPLETED","AiRecommendedUrgency":"High","PriorityScore":75,"CreatedAt":"2026-12-06T17:42:00Z","AgentStartedAt":"2026-12-06T17:42:01Z","AgentCompletedAt":"2026-12-06T17:42:20Z"};
function mockFetch(url,opts){
 const path=url.slice("https://seefix-api.vercel.app".length),auth=opts.headers.Authorization;
 const rep=opts.body?JSON.parse(opts.body).email==="reporter@example.invalid":auth==="Bearer reporter";
 let status=200,body;
 if(path==="/health")body={status:"ok",components:{database:{reachable:true},agent:{reachable:true,response:{status:"ok"}}}};
 else if(path==="/api/auth/login")body={user:{role:rep?"REPORTER":"ADMIN"},accessToken:rep?"reporter":"admin"};
 else if(path==="/api/auth/me")body={user:{role:rep?"REPORTER":"ADMIN"}};
 else if(path.startsWith("/api/automation/")&&!auth){status=401;body={};}
 else if(path.startsWith("/api/automation/")&&rep){status=403;body={};}
 else if(path.endsWith("/control"))body={control:{Mode:"SHADOW",RoutingEnabled:false,InternalDispatchEnabled:false,ExternalDispatchEnabled:false,HybridDispatchEnabled:false,CompletionEnabled:false},machineExecutionAvailable:true};
 else if(path.endsWith("/jobs"))body={items:[{EntityId:row.Id,TaskType:"ROUTING",Status:"HUMAN_REVIEW_REQUIRED"}],workers:[{Lane:"SAFETY",Recent:true,Status:"IDLE"},{Lane:"WORKFLOW",Recent:true,Status:"IDLE"}],safety:[{ReportNo:row.ReportNo,Signal:"ASSESSMENT_CRITICAL",CreatedAt:"2026-12-06T17:42:54Z"}]};
 else if(path.startsWith("/api/automation/decisions/reports/"))body={proposal:{action:"HUMAN_REVIEW",planning:{routeCandidate:null,nextAction:"PROMPT_QUALIFIED_SAFETY_REVIEW",executionAuthorized:false}}};
 else if(path.startsWith("/api/reports/"))body={report:row,images:[{}]};
 else{status=404;body={};}
 return Promise.resolve({status,json:async()=>body});
}
const auth={"admin":{"email":"admin@example.invalid","password":"fixture"},"reporter":{"email":"reporter@example.invalid","password":"fixture"}};
test("live runner only uses read-only endpoints and reports measured latency",async()=>{
 const calls=[];
 const result=await runLiveRegression({cases:sample,...auth,fetcher:(url,opts)=>{calls.push({path:new URL(url).pathname,method:opts.method});return mockFetch(url,opts);}});
 assert.equal(result.allLiveAssertionsPassed,true,JSON.stringify(result.checks));
 assert.equal(result.fullAutonomousWorkflowVerified,false);
 assert.equal(result.measurements[0].agentProcessingMs,19000);
 assert.equal(result.measurements[0].submissionToSafetyEscalationMs,54000);
 assert.ok(calls.every(c=>c.method==="GET"||c.method==="POST"&&c.path==="/api/auth/login"));
 assert.ok(!JSON.stringify(result).includes("fixture"));
});
test("wrong expectations, missing telemetry and connection failures fail closed",async()=>{
 const wrong=await runLiveRegression({cases:[{...sample[0],expected:{status:"RESOLVED"}}],...auth,fetcher:mockFetch});
 assert.equal(wrong.allLiveAssertionsPassed,false);
 const missing=await runLiveRegression({cases:sample,...auth,fetcher:async(url,opts)=>url.endsWith("/jobs")&&opts.headers.Authorization==="Bearer admin"?{status:200,json:async()=>({items:[],workers:[],safety:[]})}:mockFetch(url,opts)});
 assert.equal(missing.allLiveAssertionsPassed,false);assert.ok(missing.checks.some(c=>c.status==="BLOCKED"));
 const offline=await runLiveRegression({cases:sample,...auth,fetcher:async()=>{throw Error("offline")}});
 assert.equal(offline.allLiveAssertionsPassed,false);
});
test("invalid destination or expectation is rejected before any network request",async()=>{
 await assert.rejects(runLiveRegression({cases:sample,...auth,origin:"https://example.invalid",fetcher:()=>{throw Error("must not fetch")}}),/Unexpected origin/);
 assert.throws(()=>validateCases([{...sample[0],expected:{status:"PENDING_REVIEW",bogus:true}}]),/supported assertions/);
});

test("an installed scoped grant is not plain shadow regression",async()=>{
 const result=await runLiveRegression({cases:sample,...auth,fetcher:async(url,opts)=>url.endsWith("/control")&&opts.headers.Authorization==="Bearer admin"?{status:200,json:async()=>({control:{Mode:"SHADOW",RoutingEnabled:false,InternalDispatchEnabled:false,ExternalDispatchEnabled:false,HybridDispatchEnabled:false,CompletionEnabled:false,TestExecution:{expiresAt:new Date(Date.now()+60000).toISOString()}},machineExecutionAvailable:true})}:mockFetch(url,opts)});
 assert.equal(result.allLiveAssertionsPassed,false);
});
