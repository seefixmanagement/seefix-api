// Explicit test-only acceptance. Original public-domain photos, no actual campus incident.
import {createHash} from "node:crypto";
import {writeFile} from "node:fs/promises";
import {runReportRegression} from "./run-report-regression.js";
const adminPassword=process.env.SEEFIX_REGRESSION_PASSWORD,reporterPassword=process.env.SEEFIX_REGRESSION_REPORTER_PASSWORD;
if(!adminPassword||!reporterPassword)throw Error("Both dedicated test-account repository secrets are required.");
const files=[
 {name:"Concrete_cracked.jpg",sha1:"0f6059311383c0fec6b7dadf0520c3e5807fe56b"},
 {name:"Worn_cracked_asphalt_pavement.jpg",sha1:"0dc81f8771cd6b52e59c2f8997fdf94ede2df42e"},
 {name:"Wet_cement_with_wet_sand_and_pebbles.jpg",sha1:"631bd163bfaf756363d81b69511e59dd7a278828"},
 {name:"Asphalt_high_resolution_texture.jpg",sha1:"afe7fbc7b0ce5d01cfc0ca09dfbfdc41e187a8a8"}
];
for(const f of files){
 const p=createHash("md5").update(f.name).digest("hex");
 const url="https://upload.wikimedia.org/wikipedia/commons/"+p[0]+"/"+p.slice(0,2)+"/"+f.name;
 const res=await fetch(url,{redirect:"error",signal:AbortSignal.timeout(20000),headers:{"User-Agent":"SEEFIX public-domain acceptance research/1.0"}});
 if(!res.ok)throw Error("Public evidence download HTTP "+res.status);
 f.bytes=Buffer.from(await res.arrayBuffer());
 if(f.bytes.length>10*1024*1024||createHash("sha1").update(f.bytes).digest("hex")!==f.sha1)throw Error("Public evidence checksum mismatch.");
 f.type="image/jpeg";f.sha256=createHash("sha256").update(f.bytes).digest("hex");
}
// One temporary marked reporter is provisioned separately, never a real user.
const emails=["reporter@seefix.local","regression-concurrent-dec08-reporter@seefix.local"];
const building="REGRESSION TEST ONLY - public image samples; no campus incident";
const rounds=[];
for(const round of [1,2]){
 const cases=[[files[0],...(round===2?[files[2]]:[])],[files[1],...(round===2?[files[3]]:[])]].map((images,i)=>({name:"concurrent-"+round+"-"+i,building,description:"TEST ONLY. Controlled concurrent report benchmark using independent public-domain surface texture photos (John Harvey; Wikimedia Commons 2013 uploads). No real campus incident or actual repair. Assess visible condition only.",approvedForTransfer:true,transport:"direct",expectedMinUrgency:"Low",images:images.map(f=>f.name),files:images}));
 const result=await Promise.allSettled(cases.map((c,i)=>runReportRegression({cases:[c],admin:{email:"admin.test@seefix.local",password:adminPassword},reporter:{email:emails[i],password:reporterPassword},waitSeconds:300,approvedImageTransfer:true,cancelCreated:true,onProgress:async r=>{await writeFile("concurrent-"+round+"-"+i+".json",JSON.stringify(r,null,2),{mode:0o600});console.log(JSON.stringify({round,slot:i,progress:r.cases.map(x=>({reportNo:x.reportNo,state:x.state,assertions:x.assertions,cleanup:x.cleanup}))}));}})));
 const reports=result.map(x=>x.status==="fulfilled"?x.value:null);
 const entries=reports.map(r=>r?.cases?.[0]??null);
 const overlap=entries.every(x=>x?.reportCreatedAt&&x?.agentCompletedAt)?Math.max(0,Math.min(...entries.map(x=>Date.parse(x.agentCompletedAt)))-Math.max(...entries.map(x=>Date.parse(x.reportCreatedAt)))):null;
 const pass=reports.every(r=>r?.allPassed===true)&&overlap>0;
 const evidence={round,imagesPerReport:round,reports:entries.map(x=>x&&({reportNo:x.reportNo,state:x.state,cleanup:x.cleanup,recordedAiProcessingMs:x.recordedAiProcessingMs,agentProcessingMs:x.agentProcessingMs,submissionToAssessmentMs:x.submissionToAssessmentMs,reportCreatedAt:x.reportCreatedAt,agentStartedAt:x.agentStartedAt,agentCompletedAt:x.agentCompletedAt})),overlappingReportLifetimeMs:overlap,pass};
 rounds.push(evidence);console.log(JSON.stringify(evidence));if(!pass)break;
}
const report={scope:"REPEATED_CONCURRENT_LIVE_TEST_REPORTS",rounds,passed:rounds.length===2&&rounds.every(x=>x.pass),limitations:["Overlapping report lifetime is not proof of simultaneous model kernels. Independent public images are not real repair evidence or calibrated severity labels. No global activation."]};
await writeFile("concurrent-summary.json",JSON.stringify(report,null,2),{mode:0o600});console.log(JSON.stringify(report,null,2));if(!report.passed)process.exitCode=1;
