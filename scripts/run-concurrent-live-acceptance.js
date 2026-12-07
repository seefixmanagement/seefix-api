// Explicit test-only acceptance. Original public-domain photos, no actual campus incident.
import {createHash} from "node:crypto";
import {writeFile} from "node:fs/promises";
import {runReportRegression} from "./run-report-regression.js";
const adminPassword=process.env.SEEFIX_REGRESSION_PASSWORD,reporterPassword=process.env.SEEFIX_REGRESSION_REPORTER_PASSWORD;
if(!adminPassword||!reporterPassword)throw Error("Both dedicated test-account repository secrets are required.");
// Reuse the exact public-domain originals from the earlier verified report.
const origin="https://seefix-api.vercel.app";
const login=await fetch(origin+"/api/auth/login",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({email:"reporter@seefix.local",password:reporterPassword}),redirect:"error",signal:AbortSignal.timeout(15000)});
const user=await login.json();
if(!login.ok||user.user?.role!=="REPORTER"||typeof user.accessToken!=="string")throw Error("Dedicated reporter login failed.");
const get=async endpoint=>{const r=await fetch(origin+endpoint,{headers:{Authorization:"Bearer "+user.accessToken,Accept:"application/json"},redirect:"error",signal:AbortSignal.timeout(15000)});if(!r.ok)throw Error("Test evidence metadata HTTP "+r.status);return r.json();};
const list=await get("/api/reports/my?limit=100");
const earlier=list.items?.find(x=>x.reportNo==="RPT-2026-000049"&&x.status==="CANCELLED");
if(!earlier)throw Error("Original public test report not found.");
const detail=await get("/api/reports/"+earlier.id);
if(detail.report?.Status!=="CANCELLED"||!detail.report?.Description?.includes("TEST ONLY. Two independent public-domain examples")||detail.images?.length!==2)throw Error("Original public test evidence not verified.");
const expected=new Map([["0f6059311383c0fec6b7dadf0520c3e5807fe56b","Concrete_cracked.jpg"],["0dc81f8771cd6b52e59c2f8997fdf94ede2df42e","Worn_cracked_asphalt_pavement.jpg"]]);
const files=[];
for(const img of detail.images){
 const url=img.secureUrl;
 if(typeof url!=="string"||!/^https:\/\/res\.cloudinary\.com\/[a-zA-Z0-9_-]+\/image\/upload\/v\d+\/[a-zA-Z0-9_/-]+\.jpg$/.test(url))throw Error("Original versioned test URL required.");
 const res=await fetch(url,{redirect:"error",signal:AbortSignal.timeout(20000)});
 if(!res.ok)throw Error("Public test original unavailable: HTTP "+res.status);
 const bytes=Buffer.from(await res.arrayBuffer()),hash=createHash("sha1").update(bytes).digest("hex");
 const name=expected.get(hash);
 if(!name||bytes.length>10*1024*1024)throw Error("Stored public image checksum mismatch.");
 files.push({name,bytes,type:"image/jpeg",sha256:createHash("sha256").update(bytes).digest("hex")});
 expected.delete(hash);
}
if(expected.size!==0)throw Error("Both distinct verified originals required.");
// One temporary marked reporter is provisioned separately, never a real user.
const emails=["reporter@seefix.local","regression-concurrent-dec08-reporter@seefix.local"];
const building="REGRESSION TEST ONLY - public image samples; no campus incident";
const rounds=[];
for(const round of [1,2]){
 const cases=[[files[0],...(round===2?[files[1]]:[])],[files[1],...(round===2?[files[0]]:[])]].map((images,i)=>({name:"concurrent-"+round+"-"+i,building,description:"TEST ONLY. Controlled concurrent report benchmark using independent public-domain surface texture photos (John Harvey; Wikimedia Commons 2013 uploads). No real campus incident or actual repair. Assess visible condition only.",approvedForTransfer:true,transport:"direct",expectedMinUrgency:"Low",images:images.map(f=>f.name),files:images}));
 const result=await Promise.allSettled(cases.map((c,i)=>runReportRegression({cases:[c],admin:{email:"admin.test@seefix.local",password:adminPassword},reporter:{email:emails[i],password:reporterPassword},waitSeconds:300,approvedImageTransfer:true,cancelCreated:true,onProgress:async r=>{await writeFile("concurrent-"+round+"-"+i+".json",JSON.stringify(r,null,2),{mode:0o600});console.log(JSON.stringify({round,slot:i,progress:r.cases.map(x=>({reportNo:x.reportNo,state:x.state,assertions:x.assertions,cleanup:x.cleanup}))}));}})));
 const reports=result.map(x=>x.status==="fulfilled"?x.value:null);
 const entries=reports.map(r=>r?.cases?.[0]??null);
 const overlap=entries.every(x=>x?.reportCreatedAt&&x?.agentCompletedAt)?Math.max(0,Math.min(...entries.map(x=>Date.parse(x.agentCompletedAt)))-Math.max(...entries.map(x=>Date.parse(x.reportCreatedAt)))):null;
 const pass=reports.every(r=>r?.allPassed===true)&&overlap>0;
 const evidence={round,imagesPerReport:round,reports:entries.map(x=>x&&({reportNo:x.reportNo,state:x.state,cleanup:x.cleanup,recordedAiProcessingMs:x.recordedAiProcessingMs,agentProcessingMs:x.agentProcessingMs,submissionToAssessmentMs:x.submissionToAssessmentMs,reportCreatedAt:x.reportCreatedAt,agentStartedAt:x.agentStartedAt,agentCompletedAt:x.agentCompletedAt})),overlappingReportLifetimeMs:overlap,pass};
 rounds.push(evidence);console.log(JSON.stringify(evidence));if(!pass)break;
}
const report={scope:"REPEATED_CONCURRENT_LIVE_TEST_REPORTS",rounds,passed:rounds.length===2&&rounds.every(x=>x.pass),limitations:["Overlapping report lifetime is not proof of simultaneous model kernels. Repeated checksum-verified public images intentionally exercise the same workload, not independent calibrated severity labels or representative category coverage. No global activation."]};
await writeFile("concurrent-summary.json",JSON.stringify(report,null,2),{mode:0o600});console.log(JSON.stringify(report,null,2));if(!report.passed)process.exitCode=1;
