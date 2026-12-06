// One-pass evidence collection. Never migrates, deploys, activates, or writes business records.
import fs from "node:fs/promises";
import {createWriteStream} from "node:fs";
import {spawn} from "node:child_process";
import {fileURLToPath} from "node:url";
import path from "node:path";
const apiRoot=path.resolve(path.dirname(fileURLToPath(import.meta.url)),"..");
const needed=["apiEnv","databaseTarget","providerEnv","detectorManifest","historicalManifest","assessmentManifest","rustRepo"];
export function buildAcceptancePlan(input,folder,out,root=apiRoot){
 if(!input||typeof input!=="object"||Array.isArray(input)||needed.some(k=>typeof input[k]!=="string"||!input[k].trim()))throw Error("All required release inputs must be provided.");
 if(input.approvedImageTransfer!==true||input.controlledBenchmarkSession!==true)throw Error("Explicit approved image transfer and controlled Ollama benchmark session are required.");
 if(!Number.isInteger(input.repeats)||input.repeats<1||input.repeats>20)throw Error("Repeats must be an integer 1–20.");
 const absolute=k=>path.resolve(folder,input[k]);
 const node=(name,args)=>({name,command:process.execPath,args,cwd:root});
 return [
  {...node("readiness",["scripts/verify-release-readiness.js",absolute("apiEnv"),input.databaseTarget,path.join(out,"readiness.json")])},
  {...node("detector",["scripts/detector-acceptance.js",absolute("detectorManifest"),path.join(out,"detector.json"),absolute("providerEnv"),"--approved-image-transfer"])},
  {...node("historical",["scripts/automation-policy-replay.js",absolute("historicalManifest"),"--require-agreement"]),stdout:path.join(out,"historical.json")},
  {name:"ollama",command:"cargo",args:["run","--release","--locked","--example","assessment_benchmark","--",absolute("assessmentManifest"),path.join(out,"ollama.json"),String(input.repeats)],cwd:absolute("rustRepo")}
 ];
}
function run(step){
 return new Promise(resolve=>{
  console.log("== "+step.name+" (single attempt) ==");
  const started=Date.now();
  const capture=step.stdout?createWriteStream(step.stdout,{flags:"wx"}):null;
  let child;
  try{child=spawn(step.command,step.args,{cwd:step.cwd,stdio:["ignore",capture?"pipe":"inherit","inherit"],shell:false});}
  catch{capture?.end();resolve({name:step.name,exitCode:null,status:"FAILED_TO_START",elapsedMs:Date.now()-started});return;}
  let settled=false;
  const finish=(exitCode,status)=>{
   if(settled)return;settled=true;
   const report={name:step.name,exitCode,status,elapsedMs:Date.now()-started};
   if(capture)capture.end(()=>resolve(report));else resolve(report);
  };
  if(capture){
   capture.on("error",()=>{child.kill();finish(null,"OUTPUT_ERROR");});
   child.stdout.pipe(capture,{end:false});
  }
  child.once("error",()=>finish(null,"FAILED_TO_START"));
  child.once("close",code=>finish(code,code===0?"PASS":"FAILED"));
 });
}
async function main(){
 const [inputFile,outputDir,flag,...extra]=process.argv.slice(2);
 if(!inputFile||!outputDir||flag!=="--collect-evidence"||extra.length)throw Error("Usage: node scripts/run-release-acceptance.js RELEASE-INPUTS.json NEW_OUTPUT_DIR --collect-evidence");
 const folder=path.dirname(path.resolve(inputFile)),out=path.resolve(outputDir);
 const input=JSON.parse(await fs.readFile(inputFile,"utf8"));
 const plan=buildAcceptancePlan(input,folder,out);
 // Preflight every required file before any transfer, DB connection or benchmark.
 for(const key of needed.filter(k=>k!=="databaseTarget"&&k!=="rustRepo")){
  if(!(await fs.stat(path.resolve(folder,input[key]))).isFile())throw Error("Missing required input file.");
 }
 if(!(await fs.stat(path.join(path.resolve(folder,input.rustRepo),"Cargo.toml"))).isFile())throw Error("Invalid Rust repository.");
 await fs.mkdir(out,{recursive:false});
 const steps=[];
 for(const step of plan)steps.push(await run(step));
 const report={generatedAt:new Date().toISOString(),steps,allCommandsPassed:steps.every(s=>s.status==="PASS"),
  activationAuthorized:false,manualAcceptanceStillRequired:["Verify the existing development/test database migration and postflight; disposable CI fixture rehearsal is separate","Validate actual browser/device business flows and role gates","Review independent image and historical label provenance and operational policy records","Approve each permitted production path separately"]};
 await fs.writeFile(path.join(out,"summary.json"),JSON.stringify(report,null,2),{flag:"wx"});
 console.log(JSON.stringify(report,null,2));
 if(!report.allCommandsPassed)process.exitCode=1;
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url))main().catch(()=>{console.error("Acceptance collection could not start. Verify all required local inputs, explicit approvals, and a new output directory.");process.exitCode=1;});
