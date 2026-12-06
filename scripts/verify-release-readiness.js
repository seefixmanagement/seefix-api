// Read-only operational inventory. Never activates execution or changes policy/data.
import fs from "node:fs/promises";
import path from "node:path";
import {fileURLToPath} from "node:url";
import pg from "pg";
import dotenv from "dotenv";
import {inspectAutomation} from "./update-database.js";
import {activePolicy} from "../src/services/automation-policy-governance.js";
import {detectorSettings} from "../src/services/automation-image-authenticity.js";

const flags=["InternalDispatchEnabled","ExternalDispatchEnabled","HybridDispatchEnabled","RoutingEnabled","CompletionEnabled"];
export function summarizeControl(control){
 if(!control||!["MANUAL","SHADOW","ASSISTED","AUTONOMOUS"].includes(control.Mode)||flags.some(f=>typeof control[f]!=="boolean"))throw Error("Automation control is missing or incompatible.");
 const enabledPaths=flags.filter(f=>control[f]);
 const testGrantActive=!!control.TestExecution&&Date.parse(control.TestExecution.expiresAt)>Date.now();
 return {mode:control.Mode,enabledPaths,autonomousOff:control.Mode!=="AUTONOMOUS"&&enabledPaths.length===0&&!testGrantActive,...(testGrantActive?{testGrantActive:true}:{})};
}
export async function collectReadiness(c){
 const schema=await inspectAutomation(c);
 if(!schema.baseCompatible||schema.missingAutomation.length||schema.missingFunctions.length||schema.legacyObjects.length)return {schema,inventoryAvailable:false};
 await c.query("BEGIN READ ONLY");
 try{
  await c.query("SET LOCAL statement_timeout='15s'");
  const control=summarizeControl((await c.query('SELECT * FROM dbo."AutomationControl" WHERE "Id"=1')).rows[0]);
  const policy=await activePolicy(c);
  const count=async(sql,params=[])=>Number((await c.query(sql,params)).rows[0].n);
  const capabilities=policy?await count('SELECT count(*) AS n FROM dbo."CapabilityPolicies" WHERE "PolicyApprovalId"=$1 AND "RevokedAt" IS NULL',[policy.Id]):0;
  const completionPolicies=policy?await count('SELECT count(*) AS n FROM dbo."CompletionPolicies" cp JOIN dbo."CapabilityPolicies" c ON c."Id"=cp."CapabilityPolicyId" WHERE c."PolicyApprovalId"=$1 AND c."RevokedAt" IS NULL AND cp."RevokedAt" IS NULL',[policy.Id]):0;
  const qualifiedUsers=await count('SELECT count(DISTINCT q."UserId") AS n FROM dbo."WorkerQualifications" q JOIN dbo."Users" u ON u."Id"=q."UserId" AND u."IsActive" WHERE q."RevokedAt" IS NULL AND q."ExpiresAt">now()');
  const availableUsers=await count('SELECT count(DISTINCT a."UserId") AS n FROM dbo."WorkerAvailability" a JOIN dbo."Users" u ON u."Id"=a."UserId" AND u."IsActive" WHERE a."RevokedAt" IS NULL AND a."AvailableFrom"<=now() AND a."AvailableUntil">now()');
  const revisionBoundReadyOrders=await count('SELECT count(*) AS n FROM dbo."DispatchReadiness" d JOIN dbo."WorkOrders" w ON w."Id"=d."WorkOrderId" AND w."UpdatedAt"=d."WorkOrderUpdatedAt" WHERE d."ExpiresAt">now() AND d."MaterialsReady" AND d."EquipmentReady" AND d."AccessReady" AND d."AuthorizationReady"');
  const lanes=(await c.query(`SELECT "Lane",count(*) FILTER(WHERE "LastSeenAt">now()-interval '2 minutes')::int AS recent,
   max("LastSeenAt") AS "lastSeenAt",count(*) FILTER(WHERE "LastSeenAt">now()-interval '2 minutes' AND "Status"='ERROR')::int AS errors
   FROM dbo."AutomationWorkerHeartbeats" GROUP BY "Lane" ORDER BY "Lane"`)).rows;
  // Creation-to-escalation age is not network delivery latency or model runtime.
  const safety=(await c.query(`SELECT s."Signal",count(*)::int AS count,
   round(percentile_cont(0.5) WITHIN GROUP(ORDER BY EXTRACT(EPOCH FROM(s."CreatedAt"-r."CreatedAt"))*1000)::numeric,0)::bigint AS "p50ReportAgeMs",
   round(percentile_cont(0.95) WITHIN GROUP(ORDER BY EXTRACT(EPOCH FROM(s."CreatedAt"-r."CreatedAt"))*1000)::numeric,0)::bigint AS "p95ReportAgeMs"
   FROM dbo."SafetyEscalations" s JOIN dbo."Reports" r ON r."Id"=s."ReportId"
   WHERE s."CreatedAt">now()-interval '7 days' AND s."CreatedAt">=r."CreatedAt" GROUP BY s."Signal" ORDER BY s."Signal"`)).rows;
  await c.query("ROLLBACK");
  return {schema,inventoryAvailable:true,control,exactCurrentPolicyApproved:!!policy,capabilities,completionPolicies,qualifiedUsers,availableUsers,revisionBoundReadyOrders,lanes,safetyLast7Days:safety,
   limitations:"Aggregate inventory only; counts do not establish matching worker capacity, real institutional accuracy, delivery, model speed, or release approval."};
 }catch(e){await c.query("ROLLBACK").catch(()=>{});throw e;}
}
async function main(){
 const [envFile,expected,output,...extra]=process.argv.slice(2);
 if(!envFile||!expected||!output||extra.length)throw Error("Usage: node scripts/verify-release-readiness.js ENV_FILE HOST/DATABASE OUTPUT.json");
 const env=dotenv.parse(await fs.readFile(envFile));
 const url=new URL(env.DATABASE_URL);
 if(!["postgres:","postgresql:"].includes(url.protocol)||!url.hostname||url.pathname.length<2)throw Error("Invalid database URL.");
 const database=decodeURIComponent(url.pathname.slice(1));
 const target=url.hostname+(url.port?":"+url.port:"")+"/"+database;
 if(target!==expected)throw Error("Selected target does not match confirmation.");
 const local=["localhost","127.0.0.1","[::1]"].includes(url.hostname);
 for(const key of ["sslmode","ssl","sslcert","sslkey","sslrootcert"])url.searchParams.delete(key);
 const c=new pg.Client({connectionString:url.toString(),ssl:local?false:{rejectUnauthorized:true},connectionTimeoutMillis:10000,application_name:"seefix-release-readonly"});
 try{
  await c.connect();
  if((await c.query("SELECT current_database() AS db")).rows[0].db!==database)throw Error("Database identity mismatch.");
  const report=await collectReadiness(c);
  let localDetectorConfig="off";
  try{if(detectorSettings(env))localDetectorConfig="configured_not_tested";}catch{localDetectorConfig="invalid";}
  const result={generatedAt:new Date().toISOString(),target,localDetectorConfig,...report,activationAuthorized:false};
  await fs.writeFile(output,JSON.stringify(result,null,2),{flag:"wx"});
  console.log(JSON.stringify(result,null,2));
  if(!report.inventoryAvailable||!report.control?.autonomousOff)process.exitCode=1;
 }finally{await c.end().catch(()=>{});}
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url))main().catch(e=>{console.error("Read-only release inventory failed"+(e.code?" ("+e.code+")":"")+". Verify target, schema and local output path. No credentials printed.");process.exitCode=1;});
