// Apply only the currently released Automation database migrations, together in one transaction.
// No backup, no reset, no production data seeding, no autonomous execution activation.
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createInterface } from "node:readline/promises";
import dotenv from "dotenv";
import pg from "pg";
import { POLICY } from "../src/services/automation-policy.js";
import { legacyAutomationObjects, renameLegacyAutomation } from "./rename-automation-schema.js";

const root = fileURLToPath(new URL("../", import.meta.url));
const migrations = [
  "2026-12-06-automation-shadow-policy.sql",
  "2026-12-06-automation-operational-facts.sql",
  "2026-12-06-automation-workflow-queue.sql",
  "2026-12-06-automation-workflow-discovery.sql",
  "2026-12-06-automation-internal-dispatch.sql",
  "2026-12-06-automation-external-dispatch.sql",
  "2026-12-06-automation-image-authenticity.sql",
  "2026-12-06-automation-policy-governance.sql",
  "2026-12-06-automation-decisions.sql",
  "2026-12-06-automation-hybrid-dispatch.sql",
  "2026-12-06-automation-observability.sql",
  "2026-12-06-automation-knowledge.sql",
  "2026-12-07-automation-workflow-aging.sql",
  "2026-12-07-automation-reusable-scope.sql",
  "2026-12-07-automation-regression-scope.sql",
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
  AutomationKnowledgeDocuments:"Id SourceKey Version Title Publisher SourceUrl RightsReference ContentKind ContentHash RecordedBy RecordedAt RevokedAt",
  AutomationKnowledgeChunks:"DocumentId Ordinal Body SearchVector",
  AutomationHistoricalKnowledge:"Id WorkOrderId SourceRevision Category Route Summary EvidenceReference VerifiedBy VerifiedAt RevokedAt SearchVector",
  AutomationJobAdvice:"JobId Mode Action Reason PolicyVersion RuleIds CreatedAt",
  AutomationWorkerHeartbeats:"WorkerId Lane LastSeenAt Status LastJobId DurationMs Passes Processed",
  SafetyEscalations:"Id ReportId Signal Fingerprint CreatedAt",
  ImageEvidenceReviews:"Id ImageCheckId Disposition EvidenceReference ReviewedBy ReviewedAt",
  HybridDispatchPlans:"WorkOrderId ProcurementOutcomeId WorkOrderUpdatedAt InternalCrewSize RequiredDepartment EvidenceReference VerifiedBy VerifiedAt ExpiresAt",
  RoutingEvidence:"ReportId SourceRevision Kind DuplicateTargetId EvidenceReference VerifiedBy VerifiedAt ExpiresAt",
  CompletionPolicies:"Id CapabilityPolicyId VerificationMode MinimumImages AllowRoutineRework EvidenceReference ApprovedBy ApprovedAt RevokedAt RevokedBy",
  CompletionSignoffs:"WorkOrderId SourceRevision PolicyId InspectorUserId Outcome EvidenceReference VerifiedBy VerifiedAt ExpiresAt",
  PolicyApprovals: "Id Version RulesSnapshot ApprovalReference ApprovedBy ApprovedAt ExpiresAt Active ActivatedAt RevokedAt RevokedBy",
  CapabilityPolicies: "ScopeVariants ExactScopeOfWork Id PolicyApprovalId CategoryId DefectCode RequiredService RequiredCapability Route ScopeReference ScopeConditions SkillsSnapshot ApprovedBy ApprovedAt RevokedAt RevokedBy",
  ImageAuthenticityChecks: "Id UserId Purpose AssetId PublicId AssetVersion Sha256 ProviderVersion Status Score EntityId CheckedAt BoundAt",
  ExternalDispatches: "InternalLeadUserId ResetAt ResetBy ResetReason Id WorkOrderId ProcurementOutcomeId JobId CoordinatorUserId AssignedAt DeliveryChannel Status DeliveryReference DeliveredBy DeliveredAt AcknowledgmentReference AcknowledgedBy AcknowledgedAt",
  AutomationControl: "TestExecution HybridDispatchEnabled RoutingEnabled CompletionEnabled ExternalDispatchEnabled Id Mode InternalDispatchEnabled ApprovalReference ApprovedBy ExpiresAt Revision UpdatedAt",
  DispatchReservations: "Id WorkOrderId UserId JobId ReservedAt ReleasedAt",
  AutomationWorkflowJobs: "Facts Id TaskType EntityId RevisionKey Priority Status AvailableAt Attempts MaxAttempts LeaseOwner LeaseUntil LastReason CreatedAt UpdatedAt",
  MaintenancePolicyVersions: "Version Status Rules CreatedAt",
  AutomationShadowDecisions: "Id EntityId ReferenceNo Phase PolicyVersion Facts FactHash Action RuleIds Reason Priority CreatedAt",
  WorkerQualifications: "UserId SkillId Proficiency EvidenceReference VerifiedBy VerifiedAt ExpiresAt RevokedAt",
  WorkerLeave: "Id UserId LeaveFrom LeaveUntil EvidenceReference RecordedBy RecordedAt RevokedAt",
  WorkerAvailability: "Id UserId AvailableFrom AvailableUntil RecordedBy RecordedAt RevokedAt",
  DispatchReadiness: "RequiredDepartment WorkOrderId WorkOrderUpdatedAt MaterialsReady EquipmentReady AccessReady AuthorizationReady EvidenceReference VerifiedBy VerifiedAt ExpiresAt",
  ExternalCoordination: "WorkOrderId ProcurementOutcomeId WorkOrderUpdatedAt CoordinatorUserId DeliveryChannel EvidenceReference VerifiedBy VerifiedAt ExpiresAt",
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
export async function inspectAutomation(c){
  await c.query("BEGIN READ ONLY");
  try{
    await c.query("SET LOCAL statement_timeout='15s'");
    const missingBase=await missingColumns(c,base);
    const missingAutomation=await missingColumns(c,added);
    const requiredFunctions=[`dbo."AutomationRunShadowOnce"()`,`dbo."AutomationClaimWorkflowJob"(text,integer)`,`dbo."AutomationWorkflowAgeRank"(timestamp with time zone,timestamp with time zone)`,`dbo."AutomationFinishWorkflowJob"(bigint,text,integer,text,text)`,`dbo."AutomationDiscoverWorkflowJobs"()`,`dbo."AutomationEvaluateWorkflowJob"(bigint,text,integer)`,`dbo."AutomationCompletionRevision"(uuid)`,`dbo."AutomationPublicKnowledgeReferences"(text)`,`dbo."AutomationVerifiedHistoricalReferenceCount"(text)`];
    const f=await c.query("SELECT name FROM unnest($1::text[]) AS n(name) WHERE to_regprocedure(name) IS NULL",[requiredFunctions]);
    const result={baseCompatible:missingBase.length===0,missingBase,missingAutomation,missingFunctions:f.rows.map(x=>x.name),legacyObjects:await legacyAutomationObjects(c),manifestMigrations:migrations.length};
    await c.query("ROLLBACK");return result;
  }catch(e){await c.query("ROLLBACK").catch(()=>{});throw e;}
}
export function migrationBody(sql) {
  if(!/^(?:\s*--[^\n]*\n)*\s*BEGIN\s*;/i.test(sql)||!/\bCOMMIT\s*;\s*$/i.test(sql)) throw Error("Migration must have an explicit BEGIN/COMMIT wrapper.");
  const body=sql.replace(/^((?:\s*--[^\n]*\n)*\s*)BEGIN\s*;/i,"$1").replace(/\bCOMMIT\s*;\s*$/i,"");
  if(body===sql || /^(?:\s*--[^\n]*\n)*\s*BEGIN\s*;/i.test(body) || /\bCOMMIT\s*;\s*$/i.test(body)) throw Error("Unexpected migration transaction wrapper.");
  return body;
}
export async function applyAutomation(c) {
  const folder=path.join(root,"db","migrations");
  const unrecognized=(await fs.readdir(folder)).filter(n=>/automation.*\.sql$/i.test(n)&&!migrations.includes(n));
  if(unrecognized.length) throw Error("New Automation migration(s) not in this release manifest: "+unrecognized.join(", "));
  const bodies=await Promise.all(migrations.map(async n=>migrationBody(await fs.readFile(path.join(folder,n),"utf8"))));
  await c.query("BEGIN");
  try {
    await c.query("SET LOCAL lock_timeout = '5s'");
    await c.query("SET LOCAL statement_timeout = '120s'");
    const lock=await c.query("SELECT pg_try_advisory_xact_lock(83731004) AS acquired");
    if(!lock.rows[0].acquired) throw Error("Another Automation updater is running.");
    await requireColumns(c,base);
    const renamed=await renameLegacyAutomation(c);
    if(renamed.renamed)console.log("Renamed legacy automation schema objects: "+renamed.renamed);
    for(let i=0;i<migrations.length;i++){
      console.log("Applying "+migrations[i]);
      await c.query(bodies[i]);
    }
    await requireColumns(c,added);
    const policy=await c.query(`SELECT "Status"='DRAFT_UNVALIDATED' AND "Rules"=$2::jsonb AS valid,
      jsonb_array_length("Rules") AS count FROM dbo."MaintenancePolicyVersions" WHERE "Version"=$1`,[POLICY.version,JSON.stringify(POLICY.rules)]);
    if(policy.rows[0]?.valid!==true) throw Error("Seeded policy does not match the released draft.");
    const fn=await c.query(`SELECT to_regprocedure('dbo."AutomationRunShadowOnce"()') IS NOT NULL AS ready`);
    if(!fn.rows[0].ready) throw Error("Shadow function not installed.");
    const queue=await c.query(`SELECT to_regprocedure('dbo."AutomationClaimWorkflowJob"(text,integer)') IS NOT NULL
       AND to_regprocedure('dbo."AutomationFinishWorkflowJob"(bigint,text,integer,text,text)') IS NOT NULL
       AND to_regprocedure('dbo."AutomationWorkflowAgeRank"(timestamp with time zone,timestamp with time zone)') IS NOT NULL AS ready`);
    if(!queue.rows[0].ready) throw Error("Workflow queue functions not installed.");
    const discovery=await c.query(`SELECT to_regclass('dbo."AutomationWorkflowCandidates"') IS NOT NULL
       AND to_regprocedure('dbo."AutomationDiscoverWorkflowJobs"()') IS NOT NULL
       AND to_regprocedure('dbo."AutomationEvaluateWorkflowJob"(bigint,text,integer)') IS NOT NULL AS ready`);
    if(!discovery.rows[0].ready) throw Error("Workflow discovery functions not installed.");
    const legacy=await legacyAutomationObjects(c);
    if(legacy.length)throw Error("Legacy schema names remain: "+legacy.join(", "));
    await c.query("COMMIT");
    return {tables:Object.keys(added).length,rules:policy.rows[0].count,migrations:migrations.length,renamedObjects:renamed.renamed};
  } catch(e) { await c.query("ROLLBACK").catch(()=>{}); throw e; }
}
async function main(){
  const args=process.argv.slice(2);
  let envPath=path.join(root,".env"), expected=null, checkOnly=false;
  for(let i=0;i<args.length;i++){
    if(args[i]==="--env-file" && args[i+1]) envPath=path.resolve(args[++i]);
    else if(args[i]==="--confirm-target" && args[i+1]) expected=args[++i];
    else if(args[i]==="--check-only") checkOnly=true;
    else throw Error("Usage: node scripts/update-database.js [--env-file PATH] [--confirm-target HOST/DATABASE] [--check-only]");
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
  const c=new pg.Client({connectionString:url.toString(),ssl:local?false:{rejectUnauthorized:true},connectionTimeoutMillis:10000,application_name:"seefix-automation-db-update"});
  try{
    await c.connect();
    const actual=await c.query("SELECT current_database() AS db, current_setting('transaction_read_only') AS read_only");
    if(actual.rows[0].db!==db || (!checkOnly&&actual.rows[0].read_only!=="off")) throw Error("Database identity or writeability check failed.");
    console.log("Target: "+target);
    if(checkOnly){
      if(expected!==null&&expected!==target)throw Error("Target confirmation did not match.");
      const result=await inspectAutomation(c);
      console.log("Automation READ-ONLY PREFLIGHT: "+JSON.stringify(result));
      if(!result.baseCompatible)process.exitCode=1;
      return;
    }
    console.log("This applies all released Automation migrations, without backup. Existing business workflow stays unchanged.");
    if(expected===null){
      const rl=createInterface({input:process.stdin,output:process.stdout});
      try{expected=(await rl.question("Type the exact target shown above to apply: ")).trim();}finally{rl.close();}
    }
    if(expected!==target) throw Error("Target confirmation did not match; nothing applied.");
    const result=await applyAutomation(c);
    console.log("Automation DATABASE UPDATE SUCCESS: "+JSON.stringify(result));
    console.log("Autonomous execution not enabled. Future migrations are not included.");
  }finally{await c.end().catch(()=>{});}
}
if(process.argv[1] && path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  main().catch(e=>{console.error("Automation DATABASE UPDATE FAILED: "+(e.code?"["+e.code+"] ":"")+(e.message||"Unknown error"));process.exitCode=1;});
}
