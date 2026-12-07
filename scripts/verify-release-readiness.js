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
 const testGrantActive=control.TestExecution!=null;
 return {mode:control.Mode,enabledPaths,autonomousOff:control.Mode!=="AUTONOMOUS"&&enabledPaths.length===0&&!testGrantActive,...(testGrantActive?{testGrantActive:true}:{})};
}
// Called inside the read-only inventory transaction. Aggregates only; no images,
 // identities, free-text descriptions, approval or independently validated labels.
export async function collectObservedEvidence(c){
 const rows=async(sql)=> (await c.query(sql)).rows;
 const setup=(await rows(`SELECT
  (SELECT count(*)::int FROM dbo."Buildings" WHERE "IsActive") AS "activeBuildings",
  (SELECT count(*)::int FROM dbo."FacilityLocations" WHERE "IsActive") AS "activeLocations",
  (SELECT count(*)::int FROM dbo."Skills" WHERE "IsActive") AS "activeSkills",
  (SELECT count(*)::int FROM dbo."DamageCategories" c WHERE c."IsActive" AND NOT EXISTS(
    SELECT 1 FROM dbo."CategorySkillRequirements" r JOIN dbo."Skills" s ON s."Id"=r."SkillId" AND s."IsActive" WHERE r."CategoryId"=c."Id" AND r."IsLeadSkill")) AS "categoriesMissingActiveLeadSkill",
  (SELECT count(*)::int FROM dbo."ImageAuthenticityChecks") AS "storedImageChecks",
  (SELECT count(*)::int FROM dbo."AutomationHistoricalKnowledge" WHERE "RevokedAt" IS NULL) AS "unrevokedHistoricalReferences"`))[0];
 const reportLatency=await rows(`WITH sample AS (
 SELECT r."AiProcessingTimeMs" AS ms,r."AiPromptVersion" AS revision,
 (SELECT count(*) FROM dbo."ReportImages" i WHERE i."ReportId"=r."Id") AS images
 FROM dbo."Reports" r WHERE r."AgentStatus"='COMPLETED' AND r."AiProcessingTimeMs">0)
 SELECT revision,CASE WHEN images=1 THEN 'single' WHEN images>1 THEN 'multi' ELSE 'none' END AS "imageGroup",
 count(*)::int AS n,round(percentile_cont(.5) WITHIN GROUP(ORDER BY ms)::numeric)::bigint AS "p50Ms",
 round(percentile_cont(.95) WITHIN GROUP(ORDER BY ms)::numeric)::bigint AS "p95Ms",max(ms) AS "maxMs"
 FROM sample GROUP BY 1,2 ORDER BY 1,2`);
 const reviewerAgreement=(await rows(`SELECT count(*)::int AS reviewed,
 count(*) FILTER(WHERE "FinalCategory" IS NOT NULL AND "AiCategory" IS NOT NULL)::int AS "categoryComparable",
 count(*) FILTER(WHERE "FinalCategory"="AiCategory")::int AS "categoryMatched",
 count(*) FILTER(WHERE "FinalUrgency" IS NOT NULL AND "AiRecommendedUrgency" IS NOT NULL)::int AS "urgencyComparable",
 count(*) FILTER(WHERE "FinalUrgency"="AiRecommendedUrgency")::int AS "urgencyMatched"
 FROM dbo."Reports" WHERE "AgentStatus"='COMPLETED' AND "ReviewedAt" IS NOT NULL AND "ReviewedBy" IS NOT NULL`))[0];
 const completedOrders=await rows(`SELECT "RouteType" AS route,"CompletionAgentStatus" AS "agentStatus",count(*)::int AS n,
 count("CompletionAiProcessingTimeMs")::int AS "timedCount",
 round(percentile_cont(.5) WITHIN GROUP(ORDER BY "CompletionAiProcessingTimeMs")::numeric)::bigint AS "p50Ms",
 round(percentile_cont(.95) WITHIN GROUP(ORDER BY "CompletionAiProcessingTimeMs")::numeric)::bigint AS "p95Ms"
 FROM dbo."WorkOrders" WHERE "Status"='COMPLETED' GROUP BY 1,2 ORDER BY 1,2`);
 return {setup,reportLatency,reviewerAgreement,completedOrders,independentAccuracyVerified:false,controlledPerformanceVerified:false,autonomousLifecycleVerified:false};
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
  const observedEvidence=await collectObservedEvidence(c);
  await c.query("ROLLBACK");
  return {schema,inventoryAvailable:true,observedEvidence,control,exactCurrentPolicyApproved:!!policy,capabilities,completionPolicies,qualifiedUsers,availableUsers,revisionBoundReadyOrders,lanes,safetyLast7Days:safety,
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
