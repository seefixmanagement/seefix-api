// Explicit test-only acceptance. Original public-domain photos, no actual campus incident.
import {createHash} from "node:crypto";
import {writeFile} from "node:fs/promises";
import {runReportRegression} from "./run-report-regression.js";
const adminPassword=process.env.SEEFIX_REGRESSION_PASSWORD,reporterPassword=process.env.SEEFIX_REGRESSION_REPORTER_PASSWORD;
if(!adminPassword||!reporterPassword)throw Error("Both dedicated test-account repository secrets are required.");
const files=[
 {name:"Concrete_cracked.jpg",sha1:"0f6059311383c0fec6b7dadf0520c3e5807fe56b"},
 {name:"Worn_cracked_asphalt_pavement.jpg",sha1:"0dc81f8771cd6b52e59c2f8997fdf94ede2df42e"}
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
const building="REGRESSION TEST ONLY - public image samples; no campus incident";
const common={building,approvedForTransfer:true,transport:"direct",expectedMinUrgency:"Low"};
const cases=[
 {...common,name:"public-single-image",description:"TEST ONLY. Public-domain concrete surface crack photograph by John Harvey, Wikimedia Commons (2013 upload). Not a UCLM location or real incident. Assess visible condition only; no dispatch or repair requested.",images:[files[0].name],files:[files[0]]},
 {...common,name:"public-multiple-images",description:"TEST ONLY. Two independent public-domain examples of cracked concrete and worn asphalt by John Harvey, Wikimedia Commons (2013 uploads). Not the same asset or actual campus damage. Assess the visible surfaces only. No dispatch or repair requested.",images:files.map(f=>f.name),files}
];
const out=await runReportRegression({cases,admin:{email:"admin.test@seefix.local",password:adminPassword},reporter:{email:"reporter@seefix.local",password:reporterPassword},waitSeconds:240,approvedImageTransfer:true,cancelCreated:true,onProgress:async r=>{await writeFile("public-report-results.json",JSON.stringify(r,null,2),{mode:0o600});console.log(JSON.stringify({progress:r.cases.map(c=>({name:c.name,reportNo:c.reportNo,state:c.state,assertions:c.assertions,cleanup:c.cleanup,agentProcessingMs:c.agentProcessingMs,submissionToAssessmentMs:c.submissionToAssessmentMs}))}));}});
console.log(JSON.stringify({scope:out.scope,checks:out.checks,cases:out.cases,allPassed:out.allPassed,fullAutonomousWorkflowVerified:false,limitations:["Sequential report cases on one dedicated reporter; multi-image test is not concurrent report submission.","Public sample photos are not evidence of a campus incident, actual repair or independently verified engineering severity.","Global SHADOW maintained; run-owned reports cancelled when eligible."]},null,2));
if(!out.allPassed)process.exitCode=1;
