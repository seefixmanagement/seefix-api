// One-command closure evidence. Missing external inputs are BLOCKED, never silently passed.
import fs from "node:fs/promises";
import {spawn} from "node:child_process";
import {fileURLToPath} from "node:url";
import path from "node:path";
import {replayCases} from "./automation-policy-replay.js";
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),"..");
export function validateCatalog(catalog){
 if(catalog?.status!=="DRAFT_UNVALIDATED"||!Array.isArray(catalog.items)||!catalog.items.length)throw Error("Expected unapproved review catalog.");
 const codes=new Set(),counts={};
 for(const i of catalog.items){
  if(typeof i.category!=="string"||!i.category.trim()||typeof i.defectCode!=="string"||!i.defectCode.trim()||codes.has(i.defectCode)||i.approved!==false||i.candidateRoute!=="HUMAN_REVIEW"||typeof i.capability!=="string"||!i.capability.trim()||typeof i.completionEvidence!=="string"||!i.completionEvidence.trim())throw Error("Invalid or unsafe draft entry.");
  codes.add(i.defectCode);counts[i.category]=(counts[i.category]||0)+1;
 }
 return {scope:"CATALOG_STRUCTURE_ONLY",count:codes.size,categories:counts,approved:0,technicalValidationVerified:false};
}
export function buildPlan(input,folder,out,root){
 if(!input||typeof input!=="object"||Array.isArray(input))throw Error("Invalid regression configuration.");
 const target="ep-dry-mud-bd6ff816-pooler.c-8.us-east-2.aws.neon.tech/seefixdb";
 const resolve=k=>path.resolve(folder,input[k]);
 const have=(...keys)=>keys.every(k=>typeof input[k]==="string"&&input[k].trim());
 const step=(name,args,needs,enabled=true,extra={})=>({name,command:process.execPath,args,cwd:root,inputs:needs,enabled,...extra});
 const node=(name,script,args,keys,enabled=true,extra={})=>step(name,[path.join(root,"scripts",script),...args],keys.map(resolve),enabled,extra);
 const pathOr=(k)=>have(k)?resolve(k):"";
 const file=name=>path.join(out,name);
 const plan=[
 node("readiness","verify-release-readiness.js",[pathOr("apiEnv"),target,file("readiness.json")],have("apiEnv")?["apiEnv"]:[],have("apiEnv")),
 node("bootstrap","bootstrap-demo.js",["--case-file",pathOr("bootstrapManifest"),"--output",file("bootstrap.json"),"--env-file",pathOr("apiEnv"),"--confirm-target",target,"--apply-demo"],have("apiEnv","bootstrapManifest")?["apiEnv","bootstrapManifest"]:[],have("apiEnv","bootstrapManifest")&&input.approveDemoBootstrap===true,{mutating:true}),
 node("detector","detector-acceptance.js",[pathOr("detectorManifest"),file("detector.json"),pathOr("providerEnv"),"--approved-image-transfer"],have("detectorManifest","providerEnv")?["detectorManifest","providerEnv"]:[],have("detectorManifest","providerEnv")&&input.approvedImageTransfer===true),
 node("existing-live","run-live-regression.js",["--case-file",pathOr("liveManifest"),"--output",file("live.json")],have("liveManifest")?["liveManifest"]:[],have("liveManifest")),
 node("report-assessment","run-report-regression.js",["--case-file",pathOr("reportManifest"),"--output",file("reports.json"),"--approved-image-transfer","--cancel-created"],have("reportManifest")?["reportManifest"]:[],have("reportManifest")&&input.approvedImageTransfer===true&&input.approveReportCreationAndCancellation===true,{mutating:true}),
 node("scoped-autonomous","run-scoped-regression.js",["--case-file",pathOr("scopedManifest"),"--output",file("autonomous.json"),"--approve-test-execution"],have("scopedManifest")?["scopedManifest"]:[],have("scopedManifest")&&input.approveScopedExecution===true,{mutating:true}),
 node("live-lifecycle","run-autonomous-lifecycle.js",["--case-file",pathOr("lifecycleManifest"),"--output",file("lifecycle.json"),"--execute-demo","--approved-image-transfer"],have("lifecycleManifest")?["lifecycleManifest"]:[],have("lifecycleManifest")&&input.approveLifecycleExecution===true&&input.approvedImageTransfer===true,{mutating:true}),
 node("historical","automation-policy-replay.js",[pathOr("historicalManifest"),"--require-agreement"],have("historicalManifest")?["historicalManifest"]:[],have("historicalManifest"),{stdout:file("historical.json")}),
 {name:"ollama",command:"cargo",cwd:pathOr("rustRepo"),args:["run","--release","--locked","--example","assessment_benchmark","--",pathOr("assessmentManifest"),file("ollama.json"),String(input.repeats??3)],inputs:have("rustRepo","assessmentManifest")?[resolve("assessmentManifest"),path.join(resolve("rustRepo"),"Cargo.toml")]:[],enabled:have("rustRepo","assessmentManifest")&&input.controlledBenchmarkSession===true}
 ];
 if(input.repeats!==undefined&&(!Number.isInteger(input.repeats)||input.repeats<1||input.repeats>20))throw Error("Repeats must be 1–20.");
 // Prevent any mutating stage without inventory and fail closed if an earlier enabled stage fails.
 for(const s of plan.filter(x=>x.mutating))if(s.enabled&&!plan[0].enabled)throw Error("Database readiness input required before mutation.");
 return plan;
}
export function assessOffline(catalog,replay){
 const result=validateCatalog(catalog),agreement=replayCases(replay);
 if(replay.some(c=>c.provenance!=="SYNTHETIC_DEMONSTRATION_NOT_HISTORICAL")||!agreement.count||agreement.unlabeled||agreement.disagreements)throw Error("Demo replay must be labeled, nonempty and agree with expectations.");
 return {catalog:result,demoReplay:{...agreement,provenance:"SYNTHETIC_DEMONSTRATION_NOT_HISTORICAL",independentHistoricalValidation:false}};
}
function execute(step){
 return new Promise(resolve=>{
  const started=Date.now();let child,done=false;const chunks=[];
  const end=(status,exitCode)=>{if(done)return;done=true;resolve({name:step.name,status,exitCode,elapsedMs:Date.now()-started,stdout:step.stdout?Buffer.concat(chunks).toString("utf8"):undefined});};
  try{child=spawn(step.command,step.args,{cwd:step.cwd,stdio:["ignore",step.stdout?"pipe":"inherit","inherit"],shell:false});}
  catch{return end("FAILED_TO_START",null);}
  if(step.stdout)child.stdout.on("data",b=>chunks.push(b));
  child.once("error",()=>end("FAILED_TO_START",null));child.once("close",code=>end(code===0?"PASS":"FAIL",code));
 });
}
async function main(){
 const args=process.argv.slice(2);
 let input={},folder=process.cwd(),out;
 if(args.length===2&&args[0]==="--offline"){out=path.resolve(args[1]);}
 else if(args.length===3&&args[2]==="--run"){folder=path.dirname(path.resolve(args[0]));input=JSON.parse(await fs.readFile(args[0],"utf8"));out=path.resolve(args[1]);}
 else throw Error("Usage: npm run regression:full -- --offline NEW_DIR OR INPUT.json NEW_DIR --run");
 const plan=buildPlan(input,folder,out,root);
 const offline=assessOffline(JSON.parse(await fs.readFile(path.join(root,"docs/automation-defect-catalog-draft-v2.json"),"utf8")),JSON.parse(await fs.readFile(path.join(root,"docs/automation-demo-replay-cases.json"),"utf8")));
 // Check every enabled input before any external action.
 for(const s of plan.filter(s=>s.enabled))for(const p of s.inputs)if(!(await fs.stat(p)).isFile())throw Error("Required input missing.");
 await fs.mkdir(out);
 await fs.writeFile(path.join(out,"offline.json"),JSON.stringify(offline,null,2),{flag:"wx"});
 const report={scope:"CONSOLIDATED_DEVELOPMENT_ACCEPTANCE",generatedAt:new Date().toISOString(),offline:{catalogCount:offline.catalog.count,demoCases:offline.demoReplay.count,demoAgreement:offline.demoReplay.agreementRate},steps:[],activationAuthorized:false,fullAutonomousWorkflowVerified:false,limitations:["Demo replay is not historical validation","No synthetic detector verdicts or physical repair/signoff","Scoped regression requires existing approved test records; live lifecycle submits reviewed before/after evidence using dedicated accounts and scoped grants","Actual external/hybrid delivery and concurrent live workloads not certified","CI code and mutation suites must be verified separately"]};
 const save=()=>fs.writeFile(path.join(out,"summary.json"),JSON.stringify(report,null,2));
 let earlierFailure=false;
 for(const step of plan){
  if(!step.enabled){report.steps.push({name:step.name,status:"BLOCKED",reason:"Missing input or explicit approval"});}
  else if(step.mutating&&earlierFailure){report.steps.push({name:step.name,status:"BLOCKED",reason:"Earlier enabled stage failed"});}
  else{
   const v=await execute(step);
   if(step.stdout){await fs.writeFile(step.stdout,v.stdout??"",{flag:"wx"});delete v.stdout;}
   report.steps.push(v);if(v.status!=="PASS")earlierFailure=true;
  }
  await save();
 }
 const requested=report.steps.filter((_,i)=>plan[i].enabled);
 report.allRequestedStagesPassed=requested.length>0&&!earlierFailure&&requested.every(x=>x.status==="PASS");
 report.allStagesPassed=report.steps.every(x=>x.status==="PASS");await save();console.log(JSON.stringify(report,null,2));
 if(!report.allStagesPassed)process.exitCode=1;
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url))main().catch(()=>{console.error("Consolidated regression stopped. Check input manifest, new output directory and approval flags.");process.exitCode=1;});
