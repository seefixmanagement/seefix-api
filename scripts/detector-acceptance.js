// Real provider acceptance runner. Only explicit owner-approved local image bytes are sent.
// No live database writes, no upload to Cloudinary, no policy activation.
import fs from "node:fs/promises";
import path from "node:path";
import {fileURLToPath} from "node:url";
import {performance} from "node:perf_hooks";
import dotenv from "dotenv";
import {detectImage,detectorSettings} from "../src/services/automation-image-authenticity.js";

const EXPECTED=["PASS","SUSPECTED_SYNTHETIC","INCONCLUSIVE"];
const MAX_BYTES=10*1024*1024;
export function validateDetectorManifest(input){
 if(!Array.isArray(input)||input.length<1||input.length>1000)throw Error("Use 1–1000 independently labeled cases.");
 const ids=new Set();
 for(const c of input){
  if(!c||typeof c.id!=="string"||!c.id.trim()||ids.has(c.id)||typeof c.image!=="string"||!c.image.trim()||path.isAbsolute(c.image)||!EXPECTED.includes(c.expectedStatus)||c.approvedForTransfer!==true)throw Error("Each case needs a unique id, relative image path, independent expectedStatus and approvedForTransfer=true.");
  ids.add(c.id);
 }
 return input;
}
export function summarizeDetector(samples){
 const count=samples.length,correct=samples.filter(x=>x.status===x.expectedStatus).length;
 const unavailable=samples.filter(x=>x.status==="UNAVAILABLE").length;
 const falsePass=samples.filter(x=>x.expectedStatus!=="PASS"&&x.status==="PASS").length;
 const deniedGenuine=samples.filter(x=>x.expectedStatus==="PASS"&&x.status!=="PASS").length;
 const byExpected=Object.fromEntries(EXPECTED.map(expected=>{
  const a=samples.filter(x=>x.expectedStatus===expected);
  return [expected,{count:a.length,matched:a.filter(x=>x.status===expected).length}];
 }));
 const times=samples.map(x=>x.latencyMs).sort((a,b)=>a-b);
 const percentile=p=>times.length?times[Math.max(0,Math.ceil(times.length*p)-1)]:null;
 return {count,correct,agreementRate:count?correct/count:null,unavailable,falsePass,deniedGenuine,byExpected,p50Ms:percentile(.5),p95Ms:percentile(.95)};
}
export async function benchmarkDetector({cases,folder,settings,detect=detectImage}){
 validateDetectorManifest(cases);
 const root=await fs.realpath(folder);
 const approved=[];
 // Check all paths before making any external request, including symlink targets.
 for(const c of cases){
  const target=await fs.realpath(path.resolve(root,c.image));
  const rel=path.relative(root,target);
  if(!rel||rel===".."||rel.startsWith(".."+path.sep)||path.isAbsolute(rel))throw Error("Image must remain inside the manifest folder.");
  const stat=await fs.stat(target);
  if(!stat.isFile()||stat.size<1||stat.size>MAX_BYTES)throw Error("Each image must be a regular file of 1–10 MB.");
  approved.push({c,target});
 }
 const samples=[];
 for(const {c,target} of approved){
  const started=performance.now();
  let result;
  try{
   const bytes=await fs.readFile(target);
   if(bytes.length>MAX_BYTES)throw Error("Image changed");
   result=await detect(bytes,settings);
  }catch{result={status:"UNAVAILABLE",score:null,version:settings.version};}
  samples.push({id:c.id,expectedStatus:c.expectedStatus,status:result.status,score:result.score??null,quality:result.quality??null,latencyMs:Math.round(performance.now()-started)});
 }
 return {kind:"detector-provider-acceptance",providerVersion:settings.version,generatedAt:new Date().toISOString(),...summarizeDetector(samples),samples,
 limitations:"Expected labels and transfer approval are supplied by the owner; no independent provenance or institutional approval is inferred. Agreement is not proof of authenticity. No production state changed."};
}
async function main(){
 const [manifest,output,envPath,flag,...extra]=process.argv.slice(2);
 if(!manifest||!output||!envPath||flag!=="--approved-image-transfer"||extra.length)throw Error("Usage: node scripts/detector-acceptance.js MANIFEST.json OUTPUT.json APPROVED_PROVIDER.env --approved-image-transfer");
 const env=dotenv.parse(await fs.readFile(envPath));
 const settings=detectorSettings(env);
 if(!settings)throw Error("Use an approved local DeepAI configuration with screening enabled for this benchmark; do not change deployment settings.");
 const cases=validateDetectorManifest(JSON.parse(await fs.readFile(manifest,"utf8")));
 const report=await benchmarkDetector({cases,folder:path.dirname(path.resolve(manifest)),settings});
 await fs.writeFile(output,JSON.stringify(report,null,2),{flag:"wx"});
 console.log(JSON.stringify({count:report.count,correct:report.correct,falsePass:report.falsePass,deniedGenuine:report.deniedGenuine,unavailable:report.unavailable,p95Ms:report.p95Ms}));
 // This conservative mechanical gate does not authorize deployment.
 if(report.correct!==report.count||report.unavailable||report.falsePass||EXPECTED.slice(0,2).some(k=>report.byExpected[k].count===0))process.exitCode=1;
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url))main().catch(()=>{console.error("Detector acceptance failed. Check the approved manifest, provider configuration and output path; no credentials are printed.");process.exitCode=1;});
