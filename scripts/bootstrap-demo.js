// Test-only operational setup. No image verdict, repair evidence or actual institutional approval is fabricated.
import {readFile,writeFile} from "node:fs/promises";
import {parseArgs} from "node:util";
import {randomUUID} from "node:crypto";
import {fileURLToPath} from "node:url";
import path from "node:path";
import dotenv from "dotenv";
import pg from "pg";
import bcrypt from "bcrypt";
import {POLICY} from "../src/services/automation-policy.js";
import {createPolicyApproval,activatePolicyApproval,createCapability} from "../src/services/automation-policy-governance.js";
import {createCompletionPolicy} from "../src/services/automation-decisions.js";
export function validateDemo(input){
 if(!input||input.confirmDemoOnly!==true||input.confirmReviewedScopes!==true||typeof input.runId!=="string"||!/^[a-z0-9-]{8,32}$/.test(input.runId))throw Error("Explicit demo-only reviewed scope confirmation and safe run ID required.");
 if(!Array.isArray(input.capabilities)||input.capabilities.length<1||input.capabilities.length>8)throw Error("One to eight reviewed capability definitions required.");
 const seen=new Set();
 for(const c of input.capabilities){
  if(!c||!["INTERNAL","PROCUREMENT"].includes(c.route))throw Error("Invalid demo route.");
  for(const [k,max] of [["category",180],["defectCode",100],["requiredService",1000],["requiredCapability",1000],["exactScopeOfWork",10000],["scopeConditions",2000]]){
   if(typeof c[k]!=="string"||!c[k].trim()||c[k]!==c[k].trim()||c[k].length>max)throw Error("Invalid reviewed demo scope field: "+k);
  }
  const key=JSON.stringify([c.category,c.requiredService,c.requiredCapability]);if(seen.has(key))throw Error("Ambiguous demo capabilities.");seen.add(key);
  if(!["VISUAL_ROUTINE","QUALIFIED_SIGNOFF"].includes(c.verificationMode)||!Number.isInteger(c.minimumImages)||c.minimumImages<1||c.minimumImages>5||typeof c.allowRoutineRework!=="boolean")throw Error("Explicit completion constraints required.");
 }
 return input;
}
export function validateTarget(raw,confirmed){
 const url=new URL(raw);
 if(!["postgres:","postgresql:"].includes(url.protocol)||url.hostname!=="ep-dry-mud-bd6ff816-pooler.c-8.us-east-2.aws.neon.tech"||url.port&&url.port!=="5432"||url.pathname!=="/seefixdb"||confirmed!==url.hostname+"/seefixdb")throw Error("Exact existing SEEFIX test database confirmation required.");
 for(const k of ["sslmode","ssl","sslcert","sslkey","sslrootcert"])url.searchParams.delete(k);
 return url.toString();
}
export async function prepareDemo(c,input,passwordHash,{now=Date.now()}={}){
 validateDemo(input);
 if(typeof passwordHash!=="string"||!passwordHash.startsWith("$2"))throw Error("Password hash required.");
 // Caller owns a single transaction. Common mutation lock fences against policy execution.
 await c.query("SELECT pg_advisory_xact_lock(83731006)");
 const actor=(await c.query(`SELECT "Id" FROM dbo."Users" WHERE lower("Email")='admin.test@seefix.local' AND "Role"='ADMIN' AND "IsActive" FOR SHARE`)).rows[0]?.Id;
 if(!actor)throw Error("Dedicated active test Admin required.");
 const control=(await c.query('SELECT * FROM dbo."AutomationControl" WHERE "Id"=1 FOR UPDATE')).rows[0];
 if(control?.Mode!=="SHADOW"||control.TestExecution!==null||["RoutingEnabled","InternalDispatchEnabled","ExternalDispatchEnabled","HybridDispatchEnabled","CompletionEnabled"].some(k=>control[k]!==false))throw Error("Clean SHADOW state required.");
 if((await c.query('SELECT 1 FROM dbo."PolicyApprovals" WHERE "Active" LIMIT 1')).rowCount)throw Error("Existing active policy must not be replaced.");
 const reference="REGRESSION TEST: "+input.runId,expiresAt=new Date(now+3600000).toISOString();
 if((await c.query('SELECT 1 FROM dbo."PolicyApprovals" WHERE "ApprovalReference"=$1',[reference])).rowCount)throw Error("Run ID already used; inspect existing records.");
 const definitions=[];
 for(const cap of input.capabilities){
  const cat=(await c.query('SELECT "Id" FROM dbo."DamageCategories" WHERE "Name"=$1 AND "IsActive" FOR SHARE',[cap.category])).rows;
  if(cat.length!==1)throw Error("Exactly one active category required: "+cap.category);
  const skills=(await c.query(`SELECT s."Id",r."MinimumProficiencyLevel",r."IsLeadSkill" FROM dbo."CategorySkillRequirements" r JOIN dbo."Skills" s ON s."Id"=r."SkillId" AND s."IsActive" WHERE r."CategoryId"=$1 AND (r."IsRequired" OR r."IsLeadSkill")`,[cat[0].Id])).rows;
  if(cap.route==="INTERNAL"&&(!skills.some(s=>s.IsLeadSkill===true)||skills.some(s=>!Number.isInteger(Number(s.MinimumProficiencyLevel))||Number(s.MinimumProficiencyLevel)<1||Number(s.MinimumProficiencyLevel)>5)))throw Error("Reviewed category skill mapping missing: "+cap.category);
  definitions.push({cap,categoryId:cat[0].Id,skills});
 }
 const accounts=[];
 // New, unique, explicitly marked accounts only; never overwrite existing users.
 for(const role of ["REPORTER","WORKER"]){
  const email="regression-"+input.runId+"-"+role.toLowerCase()+"@seefix.local",id=randomUUID();
  if((await c.query('SELECT 1 FROM dbo."Users" WHERE lower("Email")=$1',[email])).rowCount)throw Error("Demo account already exists.");
  await c.query(`INSERT INTO dbo."Users" ("Id","InstitutionalId","FullName","Email","PasswordHash","Role","DepartmentOrTrade","IsActive","EmailVerificationRequired","EmailVerifiedAt") VALUES ($1,$2,$3,$4,$5,$6,$7,true,false,now())`,[id,"REGRESSION-"+input.runId+"-"+role,"REGRESSION TEST "+input.runId+" "+role,email,passwordHash,role,role==="WORKER"?"REGRESSION TEST "+input.runId:null]);
  await c.query(`INSERT INTO dbo."AuditLogs" ("ActorUserId","ActorType","Action","EntityType","EntityId","Metadata") VALUES ($1,'USER','REGRESSION_DEMO_ACCOUNT_CREATED','USER',$2,$3::jsonb)`,[actor,id,JSON.stringify({reference,role,demoOnly:true})]);
  accounts.push({id,email,role});
 }
 const matrix=await createPolicyApproval(c,actor,{version:POLICY.version,approvalReference:reference,expiresAt,confirmReviewed:true});
 await activatePolicyApproval(c,actor,String(matrix.Id));
 const capabilities=[],worker=accounts.find(x=>x.role==="WORKER"),skills=new Map();
 for(const {cap,categoryId,skills:requirements} of definitions){
  const saved=await createCapability(c,actor,{...cap,categoryId,scopeReference:reference+" (demonstration, not institutional SOP)"});
  const completion=await createCompletionPolicy(c,actor,{capabilityPolicyId:String(saved.Id),verificationMode:cap.verificationMode,minimumImages:cap.minimumImages,allowRoutineRework:cap.allowRoutineRework,evidenceReference:reference+" (demonstration only)"});
  capabilities.push({id:String(saved.Id),completionPolicyId:String(completion.Id),category:cap.category,route:cap.route});
  if(cap.route==="INTERNAL")for(const s of requirements)skills.set(s.Id,Math.max(skills.get(s.Id)||0,Number(s.MinimumProficiencyLevel)));
 }
 for(const [skill,proficiency] of skills){
  await c.query(`INSERT INTO dbo."WorkerQualifications" ("UserId","SkillId","Proficiency","EvidenceReference","VerifiedBy","ExpiresAt") VALUES ($1,$2,$3,$4,$5,$6)`,[worker.id,skill,proficiency,reference+" simulated qualification; not real certification",actor,expiresAt]);
 }
 if(skills.size)await c.query(`INSERT INTO dbo."WorkerAvailability" ("UserId","AvailableFrom","AvailableUntil","RecordedBy") VALUES ($1,clock_timestamp(),$2,$3)`,[worker.id,expiresAt,actor]);
 await c.query(`INSERT INTO dbo."AuditLogs" ("ActorUserId","ActorType","Action","EntityType","Metadata") VALUES ($1,'USER','REGRESSION_DEMO_BOOTSTRAP','AUTOMATION',$2::jsonb)`,[actor,JSON.stringify({reference,accounts:accounts.map(a=>a.id),simulatedSkills:skills.size,expiresAt})]);
 return {reference,expiresAt,accounts,capabilities,simulatedQualifications:skills.size,globalMode:"SHADOW",grantInstalled:false,readinessCreated:false,detectorVerdictsCreated:false};
}
async function main(){
 const {values}=parseArgs({options:{"case-file":{type:"string"},"env-file":{type:"string",default:".env"},"confirm-target":{type:"string"},"apply-demo":{type:"boolean"},output:{type:"string"}}});
 if(!values["case-file"]||!values.output)throw Error("Case file and new output required.");
 const input=validateDemo(JSON.parse(await readFile(values["case-file"],"utf8")));
 const output=values.output;await writeFile(output,"",{flag:"wx",mode:0o600});
 if(!values["apply-demo"]){const result={scope:"DEMO_PLAN_ONLY",runId:input.runId,capabilities:input.capabilities.length,applied:false};await writeFile(output,JSON.stringify(result,null,2));console.log(JSON.stringify(result));return;}
 const env=dotenv.parse(await readFile(values["env-file"])),connectionString=validateTarget(env.DATABASE_URL,values["confirm-target"]);
 const password=process.env.SEEFIX_DEMO_PASSWORD;
 if(typeof password!=="string"||password.length<16||password.length>72)throw Error("Set a private 16–72 character dedicated demo password.");
 const hash=await bcrypt.hash(password,12),c=new pg.Client({connectionString,ssl:{rejectUnauthorized:true},connectionTimeoutMillis:10000,application_name:"seefix-demo-bootstrap"});
 try{
  await c.connect();await c.query("BEGIN");await c.query("SET LOCAL lock_timeout='5s'");await c.query("SET LOCAL statement_timeout='30s'");
  const actual=(await c.query("SELECT current_database() AS db")).rows[0];if(actual.db!=="seefixdb")throw Error("Wrong database.");
  const result=await prepareDemo(c,input,hash);
  // Journal planned identifiers before commit so a lost commit response is inspectable.
  await writeFile(output,JSON.stringify({...result,applied:"COMMIT_PENDING"},null,2));
  await c.query("COMMIT");await writeFile(output,JSON.stringify({...result,applied:true},null,2));console.log(JSON.stringify({...result,applied:true},null,2));
 }catch(e){await c.query("ROLLBACK").catch(()=>{});throw e;}finally{await c.end().catch(()=>{});}
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url))main().catch(()=>{console.error("Demo bootstrap stopped; inspect the journal before retrying. No global activation or evidence override.");process.exitCode=1;});
