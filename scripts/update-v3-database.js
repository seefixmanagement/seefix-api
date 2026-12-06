// Apply only the currently released V3 database migrations, together in one transaction.
// No backup, no reset, no production data seeding, no autonomous execution activation.
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createInterface } from "node:readline/promises";
import dotenv from "dotenv";
import pg from "pg";
import { POLICY } from "../src/services/v3-policy.js";

const root = fileURLToPath(new URL("../", import.meta.url));
const migrations = [
  "2026-12-06-v3-shadow-policy.sql",
  "2026-12-06-v3-operational-facts.sql",
  "2026-12-06-v3-workflow-queue.sql",
  "2026-12-06-v3-workflow-discovery.sql",
  "2026-12-06-v3-internal-dispatch.sql",
  "2026-12-06-v3-external-dispatch.sql",
  "2026-12-06-v3-image-authenticity.sql",
  "2026-12-06-v3-policy-governance.sql",
  "2026-12-06-v3-decisions.sql",
  "2026-12-06-v3-hybrid-dispatch.sql",
  "2026-12-06-v3-observability.sql",
  "2026-12-06-v3-knowledge.sql",
];
const base = {
  ReportImages:"Id ReportId CloudinaryAssetId PublicId Version CreatedAt",
  WorkOrderImages:"Id WorkOrderId ImageType CloudinaryAssetId PublicId Version CreatedAt",
  ReportDuplicateCandidates:"Id SourceReportId CandidateReportId Status",
  DamageCategories:"Id Name IsActive DefaultRequiredService DefaultRequiredCapability",
  CategorySkillRequirements:"CategoryId SkillId MinimumProficiencyLevel IsRequired IsLeadSkill",
  Reports: "Description UpdatedAt AssessmentJson LocationId AiAnalysisCertainty Id ReportNo Status AgentStatus ScopeDecision CreatedAt AiNeedsReview AiRecommendedUrgency AiCategory AgentAttemptCount RiskImmediateDanger RiskElectricalExposure RiskFireOrSmokeIndicator RiskStructuralInstabilityIndicator RiskActiveFlooding RiskBlockedAccessOrExit RiskPublicAccessExposure",
  MaintenanceRequests: "Id ReportId Status EffectiveCategory RequiredService RequiredCapability ScopeOfWork",
  WorkOrders: "CompletionSubmittedAt CompletionSubmittedBy CompletionAgentCompletedAt CompletionAssessmentJson Id WorkOrderNo ReportId CreatedAt Status ExecutionType RouteType ProcurementOutcomeId ResponsibleLeadUserId ResponsibleLeadName CompletionAgentStatus CompletionVisualResult CompletionAgentAttemptCount MaintenanceReviewId MaintenanceRequestId UpdatedAt PlannedStartAt PlannedLaborHours PlannedCrewSize",
  Users: "Id Role IsActive FullName Email PasswordHash EmailVerificationRequired DepartmentOrTrade",
  Skills: "Id IsActive",
  MaintenanceReviews: "Id Status Decision FinalUrgency",
  MaintenanceRequestSkills: "MaintenanceRequestId SkillId MinimumProficiencyLevel IsRequired IsLeadSkill",
  ProcurementHandoffs: "Id MaintenanceReviewId Status",
  ProcurementOutcomes: "Id MaintenanceRequestId ProcurementHandoffId ExecutionType AssignedPartyName ResponsibleLeadUserId ResponsibleLeadName ResponsibleLeadEmail",
  WorkOrderPeople: "WorkOrderId UserId",
  v_ReportPriorityLive: "Id LivePriorityScore",
};
const added = {
  V3KnowledgeDocuments:"Id SourceKey Version Title Publisher SourceUrl RightsReference ContentKind ContentHash RecordedBy RecordedAt RevokedAt",
  V3KnowledgeChunks:"DocumentId Ordinal Body SearchVector",
  V3HistoricalKnowledge:"Id WorkOrderId SourceRevision Category Route Summary EvidenceReference VerifiedBy VerifiedAt RevokedAt SearchVector",
  V3JobAdvice:"JobId Mode Action Reason PolicyVersion RuleIds CreatedAt",
  V3WorkerHeartbeats:"WorkerId Lane LastSeenAt Status LastJobId DurationMs Passes Processed",
  V3SafetyEscalations:"Id ReportId Signal Fingerprint CreatedAt",
  V3EvidenceReviews:"Id ImageCheckId Disposition EvidenceReference ReviewedBy ReviewedAt",
  V3HybridPlans:"WorkOrderId ProcurementOutcomeId WorkOrderUpdatedAt InternalCrewSize RequiredDepartment EvidenceReference VerifiedBy VerifiedAt ExpiresAt",
  V3RoutingEvidence:"ReportId SourceRevision Kind DuplicateTargetId EvidenceReference VerifiedBy VerifiedAt ExpiresAt",
  V3CompletionPolicies:"Id CapabilityPolicyId VerificationMode MinimumImages AllowRoutineRework EvidenceReference ApprovedBy ApprovedAt RevokedAt RevokedBy",
  V3CompletionSignoffs:"WorkOrderId SourceRevision PolicyId InspectorUserId Outcome EvidenceReference VerifiedBy VerifiedAt ExpiresAt",
  V3PolicyApprovals: "Id Version RulesSnapshot ApprovalReference ApprovedBy ApprovedAt ExpiresAt Active ActivatedAt RevokedAt RevokedBy",
  V3CapabilityPolicies: "ExactScopeOfWork Id PolicyApprovalId CategoryId DefectCode RequiredService RequiredCapability Route ScopeReference ScopeConditions SkillsSnapshot ApprovedBy ApprovedAt RevokedAt RevokedBy",
  V3ImageChecks: "Id UserId Purpose AssetId PublicId AssetVersion Sha256 ProviderVersion Status Score EntityId CheckedAt BoundAt",
  V3ExternalDispatches: "InternalLeadUserId ResetAt ResetBy ResetReason Id WorkOrderId ProcurementOutcomeId JobId CoordinatorUserId AssignedAt DeliveryChannel Status DeliveryReference DeliveredBy DeliveredAt AcknowledgmentReference AcknowledgedBy AcknowledgedAt",
  V3AutomationControl: "HybridDispatchEnabled RoutingEnabled CompletionEnabled ExternalDispatchEnabled Id Mode InternalDispatchEnabled ApprovalReference ApprovedBy ExpiresAt Revision UpdatedAt",
  V3DispatchReservations: "Id WorkOrderId UserId JobId ReservedAt ReleasedAt",
  V3WorkflowJobs: "Facts Id TaskType EntityId RevisionKey Priority Status AvailableAt Attempts MaxAttempts LeaseOwner LeaseUntil LastReason CreatedAt UpdatedAt",
  V3PolicyVersions: "Version Status Rules CreatedAt",
  V3ShadowDecisions: "Id EntityId ReferenceNo Phase PolicyVersion Facts FactHash Action RuleIds Reason Priority CreatedAt",
  V3WorkerQualifications: "UserId SkillId Proficiency EvidenceReference VerifiedBy VerifiedAt ExpiresAt RevokedAt",
  V3WorkerLeave: "Id UserId LeaveFrom LeaveUntil EvidenceReference RecordedBy RecordedAt RevokedAt",
  V3WorkerAvailability: "Id UserId AvailableFrom AvailableUntil RecordedBy RecordedAt RevokedAt",
  V3DispatchReadiness: "RequiredDepartment WorkOrderId WorkOrderUpdatedAt MaterialsReady EquipmentReady AccessReady AuthorizationReady EvidenceReference VerifiedBy VerifiedAt ExpiresAt",
  V3ExternalCoordination: "WorkOrderId ProcurementOutcomeId WorkOrderUpdatedAt CoordinatorUserId DeliveryChannel EvidenceReference VerifiedBy VerifiedAt ExpiresAt",
};

async function missingColumns(c, expected) {
  const r=await c.query("SELECT table_name,column_name FROM information_schema.columns WHERE table_schema='dbo'");
  const columns=new Set(r.rows.map(x=>x.table_name+"."+x.column_name));
  const missing=Object.entries(expected).flatMap(([t,cs])=>cs.split(" ").filter(k=>!columns.has(t+"."+k)).map(k=>t+"."+k));
  return missing;
}
async function requireColumns(c,expected){
  const missing=await missingColumns(c,expected);
  if(missing.length) throw Error("Schema check failed; missing: "+missing.join(", "));
}
export async function inspectV3(c){
  await c.query("BEGIN READ ONLY");
  try{
    await c.query("SET LOCAL statement_timeout='15s'");
    const missingBase=await missingColumns(c,base);
    const missingV3=await missingColumns(c,added);
    const requiredFunctions=[`dbo."V3RunShadowOnce"()`,`dbo."V3ClaimWorkflowJob"(text,integer)`,`dbo."V3FinishWorkflowJob"(bigint,text,integer,text,text)`,`dbo."V3DiscoverWorkflowJobs"()`,`dbo."V3EvaluateWorkflowJob"(bigint,text,integer)`,`dbo."V3CompletionRevision"(uuid)`,`dbo."V3PublicKnowledgeReferences"(text)`,`dbo."V3VerifiedHistoricalReferenceCount"(text)`];
    const f=await c.query("SELECT name FROM unnest($1::text[]) AS n(name) WHERE to_regprocedure(name) IS NULL",[requiredFunctions]);
    const result={baseCompatible:missingBase.length===0,missingBase,missingV3,missingFunctions:f.rows.map(x=>x.name),manifestMigrations:migrations.length};
    await c.query("ROLLBACK");return result;
  }catch(e){await c.query("ROLLBACK").catch(()=>{});throw e;}
}
export function migrationBody(sql) {
  if(!/^(?:\s*--[^\n]*\n)*\s*BEGIN\s*;/i.test(sql)||!/\bCOMMIT\s*;\s*$/i.test(sql)) throw Error("Migration must have an explicit BEGIN/COMMIT wrapper.");
  const body=sql.replace(/^((?:\s*--[^\n]*\n)*\s*)BEGIN\s*;/i,"$1").replace(/\bCOMMIT\s*;\s*$/i,"");
  if(body===sql || /^(?:\s*--[^\n]*\n)*\s*BEGIN\s*;/i.test(body) || /\bCOMMIT\s*;\s*$/i.test(body)) throw Error("Unexpected migration transaction wrapper.");
  return body;
}
export async function applyV3(c) {
  const folder=path.join(root,"db","migrations");
  const unrecognized=(await fs.readdir(folder)).filter(n=>/v3.*\.sql$/i.test(n)&&!migrations.includes(n));
  if(unrecognized.length) throw Error("New V3 migration(s) not in this release manifest: "+unrecognized.join(", "));
  const bodies=await Promise.all(migrations.map(async n=>migrationBody(await fs.readFile(path.join(folder,n),"utf8"))));
  await c.query("BEGIN");
  try {
    await c.query("SET LOCAL lock_timeout = '5s'");
    await c.query("SET LOCAL statement_timeout = '120s'");
    const lock=await c.query("SELECT pg_try_advisory_xact_lock(83731004) AS acquired");
    if(!lock.rows[0].acquired) throw Error("Another V3 updater is running.");
    await requireColumns(c,base);
    for(let i=0;i<migrations.length;i++){
      console.log("Applying "+migrations[i]);
      await c.query(bodies[i]);
    }
    await requireColumns(c,added);
    const policy=await c.query(`SELECT "Status"='DRAFT_UNVALIDATED' AND "Rules"=$2::jsonb AS valid,
      jsonb_array_length("Rules") AS count FROM dbo."V3PolicyVersions" WHERE "Version"=$1`,[POLICY.version,JSON.stringify(POLICY.rules)]);
    if(policy.rows[0]?.valid!==true) throw Error("Seeded policy does not match the released draft.");
    const fn=await c.query(`SELECT to_regprocedure('dbo."V3RunShadowOnce"()') IS NOT NULL AS ready`);
    if(!fn.rows[0].ready) throw Error("Shadow function not installed.");
    const queue=await c.query(`SELECT to_regprocedure('dbo."V3ClaimWorkflowJob"(text,integer)') IS NOT NULL
       AND to_regprocedure('dbo."V3FinishWorkflowJob"(bigint,text,integer,text,text)') IS NOT NULL AS ready`);
    if(!queue.rows[0].ready) throw Error("Workflow queue functions not installed.");
    const discovery=await c.query(`SELECT to_regclass('dbo."V3WorkflowCandidates"') IS NOT NULL
       AND to_regprocedure('dbo."V3DiscoverWorkflowJobs"()') IS NOT NULL
       AND to_regprocedure('dbo."V3EvaluateWorkflowJob"(bigint,text,integer)') IS NOT NULL AS ready`);
    if(!discovery.rows[0].ready) throw Error("Workflow discovery functions not installed.");
    await c.query("COMMIT");
    return {tables:Object.keys(added).length,rules:policy.rows[0].count,migrations:migrations.length};
  } catch(e) { await c.query("ROLLBACK").catch(()=>{}); throw e; }
}
async function main(){
  const args=process.argv.slice(2);
  let envPath=path.join(root,".env"), expected=null, checkOnly=false;
  for(let i=0;i<args.length;i++){
    if(args[i]==="--env-file" && args[i+1]) envPath=path.resolve(args[++i]);
    else if(args[i]==="--confirm-target" && args[i+1]) expected=args[++i];
    else if(args[i]==="--check-only") checkOnly=true;
    else throw Error("Usage: node scripts/update-v3-database.js [--env-file PATH] [--confirm-target HOST/DATABASE] [--check-only]");
  }
  const env=dotenv.parse(await fs.readFile(envPath));
  if(!env.DATABASE_URL) throw Error("DATABASE_URL is missing from the selected .env file.");
  const url=new URL(env.DATABASE_URL);
  if(!["postgres:","postgresql:"].includes(url.protocol)||!url.hostname||url.pathname.length<2) throw Error("Invalid PostgreSQL connection URL.");
  const db=decodeURIComponent(url.pathname.slice(1));
  const target=url.hostname+(url.port?":"+url.port:"")+"/"+db;
  const local=["localhost","127.0.0.1","[::1]"].includes(url.hostname);
  // Do not let URL sslmode override explicit remote certificate verification.
  for(const key of ["sslmode","ssl","sslcert","sslkey","sslrootcert"])url.searchParams.delete(key);
  const c=new pg.Client({connectionString:url.toString(),ssl:local?false:{rejectUnauthorized:true},connectionTimeoutMillis:10000,application_name:"seefix-v3-db-update"});
  try{
    await c.connect();
    const actual=await c.query("SELECT current_database() AS db, current_setting('transaction_read_only') AS read_only");
    if(actual.rows[0].db!==db || (!checkOnly&&actual.rows[0].read_only!=="off")) throw Error("Database identity or writeability check failed.");
    console.log("Target: "+target);
    if(checkOnly){
      if(expected!==null&&expected!==target)throw Error("Target confirmation did not match.");
      const result=await inspectV3(c);
      console.log("V3 READ-ONLY PREFLIGHT: "+JSON.stringify(result));
      if(!result.baseCompatible)process.exitCode=1;
      return;
    }
    console.log("This applies all released V3 migrations, without backup. Existing business workflow stays unchanged.");
    if(expected===null){
      const rl=createInterface({input:process.stdin,output:process.stdout});
      try{expected=(await rl.question("Type the exact target shown above to apply: ")).trim();}finally{rl.close();}
    }
    if(expected!==target) throw Error("Target confirmation did not match; nothing applied.");
    const result=await applyV3(c);
    console.log("V3 DATABASE UPDATE SUCCESS: "+JSON.stringify(result));
    console.log("Autonomous execution not enabled. Future migrations are not included.");
  }finally{await c.end().catch(()=>{});}
}
if(process.argv[1] && path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  main().catch(e=>{console.error("V3 DATABASE UPDATE FAILED: "+(e.code?"["+e.code+"] ":"")+(e.message||"Unknown error"));process.exitCode=1;});
}
