import { v9VisualFacts } from "./completion-visual-facts.js";
import { boundedMaintenanceProposal } from "./maintenance-decision-planning.js";
import { agentClient } from "../agent-client.js";
import { SIMPLE_ROUTINE_CONTROL } from "./automation-simple-control.js";
import { isDeepStrictEqual } from "node:util";
import { ApiError } from "../errors.js";
import { buildRoutingPlan,planningReason } from "./automation-routing-planning.js";
import {scopeApproved} from "./automation-reusable-scope.js";
import {DEEPAI_SCREENING_VERSION} from "./automation-image-authenticity.js";
import {hasReviewMarker} from "./image-quality.js";
import {isTestApproval,isTestReport,testReportIdentity,isTestAccount} from "./automation-test-scope.js";
import {config} from "../config.js";
import { evaluatePolicy,POLICY } from "./automation-policy.js";
import { activePolicy,retrieveCapability } from "./automation-policy-governance.js";
import { reviewReportInTransaction,completeWorkOrderInTransaction,reworkWorkOrderInTransaction } from "./maintenance-decisions.js";
import { createInternalWorkOrderInTransaction } from "./work-order-service.js";
import { createProcurementHandoffInTransaction } from "./procurement-service.js";
import { getSetting,settingBool } from "./settings.js";
const risks=["RiskImmediateDanger","RiskElectricalExposure","RiskFireOrSmokeIndicator","RiskStructuralInstabilityIndicator","RiskActiveFlooding","RiskBlockedAccessOrExit","RiskPublicAccessExposure"];
const lowRisk=r=>risks.every(k=>r[k]===false)&&r.AiNeedsReview===false&&["Low","Medium"].includes(r.AiRecommendedUrgency)&&r.AssessmentJson?.assessment?.field_safety_review_required===false;
const active=r=>r&&r.Status&&!["RESOLVED","CANCELLED","NO_ACTION","DUPLICATE"].includes(r.Status);
const review=reason=>({action:"HUMAN_REVIEW",reason,ruleIds:[],facts:{}});
const text=(v,max=500)=>typeof v==="string"&&v.trim()&&v.trim().length<=max?v.trim():null;
const bad=(message,code="VALIDATION_ERROR",status=400)=>{throw new ApiError(status,message,code);};
const uuid=v=>typeof v==="string"&&/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);
const validId=v=>typeof v==="string"&&/^[1-9][0-9]{0,18}$/.test(v)&&BigInt(v)<=9223372036854775807n;
function expiry(v){const d=new Date(v);if(typeof v!=="string"||!Number.isFinite(d.getTime())||d.getTime()<=Date.now()||d.getTime()>Date.now()+30*86400000)bad("Verification expiry must be within 30 days.");return d;}
async function supervisor(c,id){
 await c.query("SELECT pg_advisory_xact_lock(83731006)");
 const u=(await c.query('SELECT "Role","IsActive" FROM dbo."Users" WHERE "Id"=$1 FOR SHARE',[id])).rows[0];
 if(!u?.IsActive||!["ADMIN","MAINTENANCE_SUPERVISOR"].includes(u.Role))bad("Authorized supervisor required.","FORBIDDEN",403);
}
async function audit(c,actor,action,type,entity,data,system=false){
 await c.query(`INSERT INTO dbo."AuditLogs" ("ActorUserId","ActorType","Action","EntityType","EntityId","Metadata") VALUES ($1,$2,$3,$4,$5,$6::jsonb)`,[actor,system?"SYSTEM":"USER",action,type,entity,JSON.stringify(data)]);
}
async function bump(c){await c.query('UPDATE dbo."AutomationControl" SET "Revision"="Revision"+1,"UpdatedAt"=clock_timestamp() WHERE "Id"=1');}
export async function decisionSchemaReady(c){return (await c.query(`SELECT to_regprocedure('dbo."AutomationRoutingRevision"(uuid)') IS NOT NULL AS ready`)).rows[0]?.ready===true;}
async function reportSource(c,id,lock=false){
 return (await c.query(`SELECT r.*,dbo."AutomationRoutingRevision"(r."Id") AS "SourceRevision" FROM dbo."Reports" r WHERE r."Id"=$1 ${lock?"FOR UPDATE OF r":""}`,[id])).rows[0]??null;
}
async function orderSource(c,id,lock=false){
 return (await c.query(`SELECT w.*,dbo."AutomationCompletionRevision"(w."Id") AS "SourceRevision" FROM dbo."WorkOrders" w WHERE w."Id"=$1 ${lock?"FOR UPDATE OF w":""}`,[id])).rows[0]??null;
}
// The detector verdict is a risk screen, not proof of image authenticity. Legacy or mismatched
// records never satisfy the autonomous policy. Both before and after evidence are required.
async function evidenceCount(c,kind,id,version){
 if(typeof version!=="string"||!version.trim())return {total:0,passed:0};
 const report=kind==="report-image";
 const result=await c.query(`SELECT count(*)::int AS total,count(*) FILTER(WHERE EXISTS(
  SELECT 1 FROM dbo."ImageAuthenticityChecks" k WHERE k."EntityId"=$1 AND k."Purpose"=$2 AND k."AssetId"=i."CloudinaryAssetId"
   AND k."PublicId"=i."PublicId" AND k."AssetVersion"=i."Version" AND k."Status"='PASS' AND k."BoundAt" IS NOT NULL AND k."ProviderVersion"=$3
 ))::int AS passed FROM ${report?'dbo."ReportImages" i WHERE i."ReportId"=$1':'dbo."WorkOrderImages" i JOIN dbo."WorkOrders" w ON w."Id"=i."WorkOrderId" WHERE i."WorkOrderId"=$1 AND i."ImageType"=\'COMPLETION\' AND i."CreatedAt">=w."CompletionSubmittedAt"'}`,[id,kind,version]);
 return result.rows[0];
}
const allPassed=x=>x.total>0&&x.passed===x.total;
async function currentRoutingEvidence(c,r){
 return (await c.query(`SELECT e.* FROM dbo."RoutingEvidence" e JOIN dbo."Users" u ON u."Id"=e."VerifiedBy" AND u."IsActive" AND u."Role" IN ('ADMIN','MAINTENANCE_SUPERVISOR') WHERE e."ReportId"=$1 AND e."SourceRevision"=$2 AND e."ExpiresAt">clock_timestamp()`,[r.Id,r.SourceRevision])).rows[0]??null;
}
export async function recordRoutingEvidence(c,actor,id,b){
 await supervisor(c,actor);
 if(!uuid(id)||!["SCOPE_CONFIRMED","NO_ACTION_VERIFIED","DUPLICATE_VERIFIED"].includes(b.kind)||!text(b.evidenceReference))bad("Verification kind and evidence reference required.");
 const r=await reportSource(c,id,true);
 if(!r||r.Status!=="PENDING_REVIEW"||r.AgentStatus!=="COMPLETED"||r.SourceRevision!==b.expectedRevision)bad("Report assessment changed or is not ready.","AUTOMATION_STALE_REPORT",409);
 const target=b.kind==="DUPLICATE_VERIFIED"?b.duplicateTargetId:null;
 if(target&&(!uuid(target)||target===id))bad("Valid distinct duplicate target required.");
 if(b.kind==="DUPLICATE_VERIFIED"&&!target)bad("Duplicate target required.");
 if(b.confirmIndependentEvidence!==true)bad("Independent evidence confirmation required.");
 const row=(await c.query(`INSERT INTO dbo."RoutingEvidence" ("ReportId","SourceRevision","Kind","DuplicateTargetId","EvidenceReference","VerifiedBy","ExpiresAt")
 VALUES ($1,$2,$3,$4,$5,$6,$7) ON CONFLICT("ReportId") DO UPDATE SET "SourceRevision"=EXCLUDED."SourceRevision","Kind"=EXCLUDED."Kind","DuplicateTargetId"=EXCLUDED."DuplicateTargetId","EvidenceReference"=EXCLUDED."EvidenceReference","VerifiedBy"=EXCLUDED."VerifiedBy","VerifiedAt"=clock_timestamp(),"ExpiresAt"=EXCLUDED."ExpiresAt" RETURNING *`,[id,r.SourceRevision,b.kind,target,text(b.evidenceReference),actor,expiry(b.expiresAt)])).rows[0];
 await audit(c,actor,"AUTOMATION_ROUTING_EVIDENCE","REPORT",id,row);await bump(c);return row;
}
async function draftFor(c,id,lock=false){return (await c.query(`SELECT * FROM dbo."MaintenanceRequests" WHERE "ReportId"=$1 ${lock?"FOR UPDATE":""}`,[id])).rows[0]??null;}
async function knownDuplicate(c,r){
 const match=await c.query(`SELECT 1 FROM dbo."ReportDuplicateCandidates" d JOIN dbo."Reports" t ON t."Id"=d."CandidateReportId" WHERE d."SourceReportId"=$1 AND d."Status" IN ('PENDING','CONFIRMED') AND t."Status" NOT IN ('RESOLVED','CANCELLED','NO_ACTION','DUPLICATE')
 UNION ALL SELECT 1 FROM dbo."Reports" t WHERE t."Id"<>$1 AND t."LocationId"=$2 AND t."AiCategory"=$3 AND t."Status" NOT IN ('RESOLVED','CANCELLED','NO_ACTION','DUPLICATE') LIMIT 1`,[r.Id,r.LocationId,r.AiCategory]);
 return match.rowCount>0;
}
// Narrow, deterministic routine POC route. Category configuration is the
// local capability authority; an image model never authorizes hazardous work.
const routineCategories=new Set(["Building Fixtures and Equipment","Sanitation and Environmental"]);
const unsafeFinding=/\b(?:electri\w*|wiring|wire|socket|fire|smoke|gas|chemical|biohazard|sewage|mold|mould|asbestos|flood\w*|structur\w*|unstable|collapse|broken glass|sharp|ceiling|roof|ladder|height|heavy|powered|motor|machinery|exit|blocked|crack\w*|leak\w*)\b/i;
function routineFinding(a,category){
 const findings=a?.defect_findings;
 if(!Array.isArray(findings)||!findings.length||findings.length>4)return false;
 return findings.every(f=>{
  if(!text(f?.component)||!text(f?.condition)||!f.risk_flags||!["immediate_danger","electrical_exposure","fire_or_smoke_indicator","structural_instability_indicator","active_flooding","blocked_access_or_exit","public_access_exposure"].every(k=>f.risk_flags[k]===false))return false;
  const detail=f.component+" "+f.condition;
  if(f.category_hint!=null&&f.category_hint!==category)return false;
  if(unsafeFinding.test(detail)||/\b(?:unknown|uncertain|suspect\w*|contamin\w*|blood|wet|liquid|spill\w*|slip\w*|load-bearing|support|anchor|broken)\b/i.test(detail)||/\b(?:no visible|no dust|no dirt|not loose|not missing|without|appears to|possibly|may be)\b/i.test(f.condition))return false;
  return category==="Sanitation and Environmental"
    ? /\b(?:floor|desk|table|surface|bin|basket)\b/i.test(f.component)&&/\b(?:dust\w*|dirt\w*|litter|trash|rubbish|full|stain\w*)\b/i.test(f.condition)
    : /\b(?:desk|table|cabinet|drawer|cupboard)\b/i.test(f.component)&&/\b(?:handle|knob|screw|fastener)\b/i.test(detail)&&/\b(?:loose|missing)\b/i.test(f.condition);
 });
}
export async function routineRoutingDecision(c,r,m,{lock=false}={}){
 const facts={assessmentComplete:true,facilityIssue:r.ScopeDecision==="Facility Issue",requestReady:m?.Status==="DRAFT",safetyReviewRequired:true};
 const fallback=reason=>({...review(reason),sourceRevision:r.SourceRevision,facts,planning:{routeCandidate:null,nextAction:"HUMAN_REVIEW",blockingReasons:[reason],executionAuthorized:false}});
 if(!routineCategories.has(r.AiCategory)||!facts.facilityIssue||!facts.requestReady||!lowRisk(r)||r.AiAnalysisCertainty!=="High"||hasReviewMarker(r.Notes))return fallback("Only a high-certainty routine facility draft without safety or evidence review is eligible.");
 const a=r.AssessmentJson?.assessment,v=a?.risk_verification;
 const draftEvidence=m.AgentRecommendationJson;
 if(draftEvidence?.inspectionOnly===true||Array.isArray(draftEvidence?.unmappedCategories)&&draftEvidence.unmappedCategories.length)return fallback("Inspection-only scope or unmapped trade requires qualified review, not automatic repair.");
 if((typeof r.AiPromptVersion==="string"&&r.AiPromptVersion.startsWith("facility-inspection-v33"))||draftEvidence?.sourceAssessmentPromptVersion){
  if(draftEvidence?.sourceAssessmentPromptVersion!==r.AiPromptVersion||!isDeepStrictEqual(draftEvidence?.defectFindings,a?.defect_findings))return fallback("Maintenance request draft is not synchronized with the current assessment.");
 }
 if(v?.status!=="evidence_normalized"||v.partial_evidence!==false||v.scope_conflict_corrected!==false||v.category_conflict_corrected===true||v.finding_category_conflict===true||!Array.isArray(v.unsupported_claims)||v.unsupported_claims.length||!routineFinding(a,r.AiCategory))return fallback("Concrete supported routine finding required; unknown or hazardous work needs review.");
 const category=(await c.query(`SELECT * FROM dbo."DamageCategories" WHERE "Name"=$1 AND "IsActive" ${lock?"FOR SHARE":""}`,[r.AiCategory])).rows[0];
 if(!category||category.RequiresMaintenanceReview!==false||!text(category.DefaultRequiredService)||!text(category.DefaultRequiredCapability)||m.EffectiveCategory!==r.AiCategory||!["Low","Medium"].includes(m.EffectiveUrgency)||!text(m.ScopeOfWork,10000))return fallback("Active routine category configuration and matching low-risk draft required.");
 const location=(await c.query(`SELECT CASE WHEN $1::uuid IS NOT NULL THEN EXISTS(SELECT 1 FROM dbo."FacilityLocations" l JOIN dbo."Buildings" b ON b."Id"=l."BuildingId" AND b."IsActive" WHERE l."Id"=$1 AND l."IsActive") ELSE (SELECT count(*)=1 FROM dbo."Buildings" WHERE "Name"=$2 AND "IsActive") END AS known`,[r.LocationId??null,r.Building??null])).rows[0];
 if(location?.known!==true)return fallback("Registered active building or location required.");
 if(await knownDuplicate(c,r))return fallback("Possible active duplicate needs review.");
 if((await c.query(`SELECT 1 FROM dbo."RoutingEvidence" WHERE "ReportId"=$1 AND "Kind" IN ('DUPLICATE_VERIFIED','NO_ACTION_VERIFIED') AND "ExpiresAt">now() LIMIT 1`,[r.Id])).rowCount)return fallback("Independent incident disposition needs human review.");
 const images=(await c.query(`SELECT count(*)::int AS total,count(*) FILTER(WHERE EXISTS(SELECT 1 FROM dbo."ImageAuthenticityChecks" k WHERE k."EntityId"=$1 AND k."Purpose"='report-image' AND k."AssetId"=i."CloudinaryAssetId" AND k."PublicId"=i."PublicId" AND k."AssetVersion"=i."Version" AND k."Status" IN ('SUSPECTED_SYNTHETIC','INCONCLUSIVE')))::int AS suspicious FROM dbo."ReportImages" i WHERE i."ReportId"=$1`,[r.Id])).rows[0];
 if(!images?.total||images.suspicious>0)return fallback("Missing original image or suspicious/inconclusive screening requires review.");
 const requirements=(await c.query(`SELECT c."SkillId",c."IsLeadSkill",c."IsRequired",c."MinimumProficiencyLevel",s."IsActive" AS "SkillActive" FROM dbo."CategorySkillRequirements" c LEFT JOIN dbo."Skills" s ON s."Id"=c."SkillId" WHERE c."CategoryId"=$1 AND (c."IsRequired" OR c."IsLeadSkill")`,[category.Id])).rows;
 const skills=(await c.query(`SELECT "SkillId","IsLeadSkill","IsRequired","MinimumProficiencyLevel" FROM dbo."MaintenanceRequestSkills" WHERE "MaintenanceRequestId"=$1`,[m.Id])).rows;
 if(!requirements.some(s=>s.IsLeadSkill===true)||requirements.some(s=>s.SkillActive!==true||!Number.isInteger(Number(s.MinimumProficiencyLevel))||Number(s.MinimumProficiencyLevel)<1||Number(s.MinimumProficiencyLevel)>5||!skills.some(k=>k.SkillId===s.SkillId&&Number(k.MinimumProficiencyLevel)>=Number(s.MinimumProficiencyLevel)&&(!s.IsRequired||k.IsRequired===true)&&(!s.IsLeadSkill||k.IsLeadSkill===true))))return fallback("Current active category skill mappings must be present in the draft.");
 const hours=Number(m.EstimatedLaborHoursMax),crewMin=Number(m.EstimatedManpowerMin),crewMax=Number(m.EstimatedManpowerMax);
 if(crewMin!==1||crewMax!==1||!Number.isFinite(hours)||hours<=0||hours>24||(a.defect_findings.length>1&&hours<a.defect_findings.length))return fallback("Bounded routine work requires one qualified worker and a labor allowance covering each distinct finding.");
 const now=Date.now(),target=Date.parse(m.TargetStartAt),start=Number.isFinite(target)&&target>now+60000?target:now+300000;
 const deadline=Date.parse(m.DesiredCompletionAt);
 if(Number.isFinite(deadline)&&deadline<start+hours*3600000)return fallback("Draft deadline cannot accommodate the planned work.");
 // Bound the authorized action to the supported simple task, rather than
 // dispatching arbitrary model-generated instructions. Existing draft/history
 // is retained in the review revision; no independent field inspection claimed.
 const scope=r.AiCategory==="Sanitation and Environmental"?"Clean ordinary non-hazardous surface dirt or collect ordinary litter in the reported area. Stop and request review if any hazard, contaminated material or unexpected damage is present.":"Inspect the reported loose or missing non-load-bearing furniture handle/knob/fastener and adjust or replace only that small fitting if safe. Stop and request review for instability, structural damage or unexpected hazards.";
 Object.assign(facts,{safetyReviewRequired:false,knownLocation:true,categoryEligible:true,requestReady:true,authenticityAdvisory:true,internalCapabilityVerified:true});
 return {action:"INTERNAL",reason:"Configured routine category and supported bounded work.",ruleIds:["S06_ROUTINE_INTERNAL"],facts,sourceRevision:r.SourceRevision,simpleRoutine:true,body:{decision:"INTERNAL",decisionReason:"S06 routine category; bounded task and existing skill mapping.",scopeOfWork:scope,requiredService:category.DefaultRequiredService,requiredCapability:category.DefaultRequiredCapability,targetStartAt:new Date(start).toISOString(),notes:"Automatic routine maintenance; stop if site conditions differ."},planning:{routeCandidate:"INTERNAL",nextAction:"ASSESS_WORKER_ELIGIBILITY",blockingReasons:[],executionAuthorized:false}};
}
export async function routingDecision(c,id,{lock=false,detectorVersion=DEEPAI_SCREENING_VERSION,capabilityOnly=false}={}){
 const r=await reportSource(c,id,lock);
 if(!r||r.Status!=="PENDING_REVIEW"||r.AgentStatus!=="COMPLETED")return review("Report is no longer awaiting assessed routing.");
 if(hasReviewMarker(r.Notes))return {...review("Explicit unverified evidence request: independent human review only."),sourceRevision:r.SourceRevision};
 const m=await draftFor(c,id,lock);
 if(!capabilityOnly&&routineCategories.has(r.AiCategory))return routineRoutingDecision(c,r,m,{lock});
 // Legacy non-routine policy compatibility until S08; no new activation here.
 const e=await currentRoutingEvidence(c,r);
 const matrix=await activePolicy(c);
 if(isTestApproval(matrix?.ApprovalReference)&&(capabilityOnly||!isTestReport(await testReportIdentity(c,id))))return {...review("Regression-only matrix does not apply to ordinary reports."),sourceRevision:r.SourceRevision};
 const authentic=allPassed(await evidenceCount(c,"report-image",id,detectorVersion));
 const safe=lowRisk(r);
 const facts={assessmentComplete:true,safetyReviewRequired:!safe,authenticityPassed:authentic,facilityIssue:r.ScopeDecision==="Facility Issue",requestReady:m?.Status==="DRAFT"};
 // A route candidate is advisory even when safety/authenticity prevents execution.
 // Never infer institutional capability from free-text model output or a missing policy.
 const independentDisposition=["DUPLICATE_VERIFIED","NO_ACTION_VERIFIED"].includes(e?.Kind);
 const canPlan=!!matrix&&facts.facilityIssue&&facts.requestReady&&!!r.LocationId&&r.AiAnalysisCertainty==="High"&&!independentDisposition;
 const match=canPlan?await retrieveCapability(c,{category:r.AiCategory,requiredService:m.RequiredService,requiredCapability:m.RequiredCapability,scopeOfWork:m.ScopeOfWork}):null;
 const cap=match?.capability;
 const scopeVerified=!!cap&&m.EffectiveCategory===r.AiCategory&&!!text(m.ScopeOfWork,10000)&&(scopeApproved(cap,{requiredService:m.RequiredService,requiredCapability:m.RequiredCapability,scopeOfWork:m.ScopeOfWork})||e?.Kind==="SCOPE_CONFIRMED"&&cap.RequiredService===m.RequiredService&&cap.RequiredCapability===m.RequiredCapability);
 const potentialDuplicate=canPlan?await knownDuplicate(c,r):false;
 const planning=buildRoutingPlan({...facts,knownLocation:!!r.LocationId,certaintyHigh:r.AiAnalysisCertainty==="High",matrixActive:!!matrix,matchedRoute:cap?.Route,scopeVerified,independentDisposition,potentialDuplicate});
 const fallback=reason=>({...review(reason),sourceRevision:r.SourceRevision,facts,evidence:e,planning});
 if(!matrix)return fallback("No active institutional matrix.");
 if(!authentic)return fallback("Original report evidence has no complete current server screening.");
 // Do not treat an uncertain, dangerous or critical report as routine/no-action.
 if(!safe)return fallback("Safety or assessment uncertainty requires authorized human review.");
 if(capabilityOnly&&(m?.AgentRecommendationJson?.inspectionOnly===true||m?.AgentRecommendationJson?.unmappedCategories?.length))return fallback("Repair scope or skill mappings are not established.");
 let body={};
 if(e?.Kind==="DUPLICATE_VERIFIED"){
  const target=(await c.query(`SELECT * FROM dbo."Reports" WHERE "Id"=$1 ${lock?"FOR UPDATE":""}`,[e.DuplicateTargetId])).rows[0];
  if(!active(target)||target.Id===id||!r.LocationId||r.LocationId!==target.LocationId||!r.AiCategory||r.AiCategory!==target.AiCategory||target.ParentReportId||risks.some(k=>r[k]===true&&target[k]!==true))return fallback("Duplicate target is no longer a matching active root incident.");
  Object.assign(facts,{duplicateConfirmed:true,duplicateTargetActive:true,duplicateSameIncident:true});
  body={duplicateReportId:target.Id,decisionReason:"Independent same-incident verification: "+e.EvidenceReference};
 }else if(e?.Kind==="NO_ACTION_VERIFIED"){
  if(await knownDuplicate(c,r))return fallback("Potential duplicate remains; review incident before no-action disposition.");
  Object.assign(facts,{duplicateConfirmed:false,noActionVerified:true,hiddenHazardExcluded:true});
  body={decisionReason:"Independent no-action and hidden-hazard verification: "+e.EvidenceReference};
 }else{
  if(!facts.facilityIssue||!facts.requestReady||!r.LocationId||r.AiAnalysisCertainty!=="High")return fallback("High-certainty assessed facility issue, known location and prepared draft are required.");
  if(potentialDuplicate)return fallback("Possible active duplicate needs review.");
  if(!match)return fallback("No exact active capability policy for the prepared request.");
  if(!scopeVerified)return fallback("Approved exact scope or independent scope-condition verification required.");
  Object.assign(facts,{duplicateConfirmed:false,procurementRequired:cap.Route==="PROCUREMENT",internalCapabilityVerified:cap.Route==="INTERNAL"});
  body={decisionReason:"Approved capability "+cap.Id+": "+cap.ScopeReference,notes:"Automation scope: "+(e?.EvidenceReference??"exact approved scope")};
 }
 const decision=evaluatePolicy("ROUTING",facts);
 return {...decision,body:{...body,decision:decision.action},sourceRevision:r.SourceRevision,evidence:e,planning,capabilityId:cap?.Id??null,policyApprovalId:matrix.Id};
}
export async function createCompletionPolicy(c,actor,b){
 await supervisor(c,actor);
 const matrix=await activePolicy(c);
 if(!matrix||!validId(b.capabilityPolicyId)||!["VISUAL_ROUTINE","QUALIFIED_SIGNOFF"].includes(b.verificationMode)||!Number.isInteger(b.minimumImages)||b.minimumImages<1||b.minimumImages>5||typeof b.allowRoutineRework!=="boolean"||!text(b.evidenceReference))bad("Active matrix and explicit completion policy fields required.");
 const cap=(await c.query('SELECT "Id" FROM dbo."CapabilityPolicies" WHERE "Id"=$1 AND "PolicyApprovalId"=$2 AND "RevokedAt" IS NULL',[b.capabilityPolicyId,matrix.Id])).rows[0];
 if(!cap)bad("Active approved capability required.","AUTOMATION_POLICY_NOT_APPROVED",409);
 const row=(await c.query(`INSERT INTO dbo."CompletionPolicies" ("CapabilityPolicyId","VerificationMode","MinimumImages","AllowRoutineRework","EvidenceReference","ApprovedBy") VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT DO NOTHING RETURNING *`,[cap.Id,b.verificationMode,b.minimumImages,b.allowRoutineRework,text(b.evidenceReference),actor])).rows[0];
 if(!row)bad("Revoke existing completion policy before replacing.","AUTOMATION_POLICY_CONFLICT",409);
 await audit(c,actor,"AUTOMATION_COMPLETION_POLICY_APPROVED","AUTOMATION",null,row);await bump(c);return row;
}
export async function revokeCompletionPolicy(c,actor,id){
 await supervisor(c,actor);if(!validId(id))bad("Invalid policy ID.");
 const row=(await c.query('UPDATE dbo."CompletionPolicies" SET "RevokedAt"=clock_timestamp(),"RevokedBy"=$2 WHERE "Id"=$1 AND "RevokedAt" IS NULL RETURNING *',[id,actor])).rows[0];
 if(!row)bad("Completion policy missing or revoked.","AUTOMATION_POLICY_CONFLICT",409);
 await audit(c,actor,"AUTOMATION_COMPLETION_POLICY_REVOKED","AUTOMATION",null,row);await bump(c);return row;
}
async function completionPolicy(c,w){
 const matrix=await activePolicy(c);
 if(isTestApproval(matrix?.ApprovalReference)&&!isTestReport(await testReportIdentity(c,w.ReportId)))return null;
 const m=(await c.query('SELECT * FROM dbo."MaintenanceRequests" WHERE "Id"=$1',[w.MaintenanceRequestId])).rows[0];
 if(!m)return null;
 const cap=await retrieveCapability(c,{category:m.EffectiveCategory,requiredService:m.RequiredService,requiredCapability:m.RequiredCapability,scopeOfWork:m.ScopeOfWork});
 if(!cap||!scopeApproved(cap.capability,{requiredService:m.RequiredService,requiredCapability:m.RequiredCapability,scopeOfWork:m.ScopeOfWork}))return null;
 return (await c.query(`SELECT p.* FROM dbo."CompletionPolicies" p JOIN dbo."Users" u ON u."Id"=p."ApprovedBy" AND u."IsActive" AND u."Role" IN ('ADMIN','MAINTENANCE_SUPERVISOR') WHERE p."CapabilityPolicyId"=$1 AND p."RevokedAt" IS NULL`,[cap.capability.Id])).rows[0]??null;
}
async function qualifiedInspector(c,w,id){
 // Registered inspector, distinct from work lead and completion submitter, with current
 // independently verified qualifications for every required/lead skill.
 if(!id||id===w.ResponsibleLeadUserId||id===w.CompletionSubmittedBy)return false;
 const r=await c.query(`SELECT 1 FROM dbo."Users" u WHERE u."Id"=$1 AND u."IsActive" AND u."Role" IN ('WORKER','MAINTENANCE_STAFF','MAINTENANCE_SUPERVISOR')
 AND NOT EXISTS(SELECT 1 FROM dbo."WorkOrderPeople" p WHERE p."WorkOrderId"=$3 AND p."UserId"=u."Id")
 AND EXISTS(SELECT 1 FROM dbo."MaintenanceRequestSkills" s WHERE s."MaintenanceRequestId"=$2 AND s."IsLeadSkill")
 AND NOT EXISTS(SELECT 1 FROM dbo."MaintenanceRequestSkills" s WHERE s."MaintenanceRequestId"=$2 AND (s."IsRequired" OR s."IsLeadSkill") AND (s."SkillId" IS NULL OR s."MinimumProficiencyLevel" IS NULL OR NOT EXISTS(
 SELECT 1 FROM dbo."WorkerQualifications" q JOIN dbo."Users" v ON v."Id"=q."VerifiedBy" AND v."IsActive" AND v."Role" IN ('ADMIN','MAINTENANCE_SUPERVISOR') JOIN dbo."Skills" sk ON sk."Id"=q."SkillId" AND sk."IsActive" WHERE q."UserId"=u."Id" AND q."SkillId"=s."SkillId" AND q."Proficiency">=s."MinimumProficiencyLevel" AND q."RevokedAt" IS NULL AND q."ExpiresAt">clock_timestamp())))`,[id,w.MaintenanceRequestId,w.Id]);
 return r.rowCount===1;
}
export async function recordCompletionSignoff(c,actor,id,b){
 await supervisor(c,actor);
 if(!uuid(id)||!uuid(b.inspectorUserId)||!["ACCEPTABLE","DEFECT_REMAINS"].includes(b.outcome)||!text(b.evidenceReference)||b.confirmIndependentInspection!==true)bad("Qualified inspection evidence and outcome required.");
 const w=await orderSource(c,id,true);
 if(!w||w.Status!=="COMPLETION_SUBMITTED"||w.CompletionAgentStatus!=="COMPLETED"||w.SourceRevision!==b.expectedRevision)bad("Completion assessment changed or not ready.","AUTOMATION_STALE_COMPLETION",409);
 const p=await completionPolicy(c,w);
 if(!p||!await qualifiedInspector(c,w,b.inspectorUserId))bad("Current scoped completion policy and independently qualified inspector required.","AUTOMATION_SIGNOFF_REQUIRED",409);
 const row=(await c.query(`INSERT INTO dbo."CompletionSignoffs" ("WorkOrderId","SourceRevision","PolicyId","InspectorUserId","Outcome","EvidenceReference","VerifiedBy","ExpiresAt") VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
 ON CONFLICT("WorkOrderId") DO UPDATE SET "SourceRevision"=EXCLUDED."SourceRevision","PolicyId"=EXCLUDED."PolicyId","InspectorUserId"=EXCLUDED."InspectorUserId","Outcome"=EXCLUDED."Outcome","EvidenceReference"=EXCLUDED."EvidenceReference","VerifiedBy"=EXCLUDED."VerifiedBy","VerifiedAt"=clock_timestamp(),"ExpiresAt"=EXCLUDED."ExpiresAt" RETURNING *`,[id,w.SourceRevision,p.Id,b.inspectorUserId,b.outcome,text(b.evidenceReference),actor,expiry(b.expiresAt)])).rows[0];
 await audit(c,actor,"AUTOMATION_COMPLETION_SIGNOFF","WORK_ORDER",id,row);await bump(c);return row;
}
export function visualFacts(assessment,visualResult){
 if(assessment?.evidence_contract?.version==="maintenance-visual-evidence-3"||assessment?.prompt_version==="facility-completion-v9-observation-contract")return v9VisualFacts(assessment,visualResult);
 const m=assessment?.model_response;
 if(!m||typeof m!=="object"||["visible_issue_improved","visible_issue_still_present","insufficient_completion_image","additional_visible_concern"].some(k=>typeof m[k]!=="boolean"))return {visualResult:null,contradictions:true};
 const coverage=assessment?.evidence_contract;
 if(coverage?.original_defect_count!==undefined){
  const n=coverage.original_defect_count, comparisons=m.defect_comparisons;
  if(!Number.isInteger(n)||n<1||n>4||coverage.reused_before_image!==false||!Array.isArray(comparisons)||comparisons.length!==n||comparisons.some(x=>!Number.isInteger(x?.id)||x.id<1||x.id>n||!["not_visible","improved","remains"].includes(x.outcome))||new Set(comparisons.map(x=>x.id)).size!==n)return {visualResult:null,contradictions:true};
  if(m.visible_issue_no_longer_observed===true&&comparisons.some(x=>x.outcome!=="not_visible")||comparisons.some(x=>x.outcome==="remains")&&m.visible_issue_still_present!==true)return {visualResult:null,contradictions:true};
 }
 if(m.insufficient_completion_image||m.additional_visible_concern||m.visible_issue_no_longer_observed===true&&m.visible_issue_still_present)return {visualResult:null,contradictions:true};
 if(m.visible_issue_still_present&&visualResult==="ISSUE_STILL_VISIBLE")return {visualResult:"DEFECT_REMAINS",contradictions:false};
 if(m.visible_issue_improved&&!m.visible_issue_still_present&&m.visible_issue_no_longer_observed===true&&visualResult==="VISIBLE_IMPROVEMENT")return {visualResult:"RESOLVED",contradictions:false};
 return {visualResult:null,contradictions:true};
}
export async function completionDecision(c,id,{lock=false,detectorVersion=DEEPAI_SCREENING_VERSION}={}){
 const w=await orderSource(c,id,lock);
 if(!w||w.Status!=="COMPLETION_SUBMITTED"||w.CompletionAgentStatus!=="COMPLETED")return review("Work order completion is not assessed or no longer pending.");
 const r=(await c.query(`SELECT * FROM dbo."Reports" WHERE "Id"=$1 ${lock?"FOR SHARE":""}`,[w.ReportId])).rows[0];
 if(hasReviewMarker(w.RepairNotes)||hasReviewMarker(r?.Notes))return {...review("Explicit unverified evidence request: independent human completion review only."),sourceRevision:w.SourceRevision};
 const p=await completionPolicy(c,w);
 const before=await evidenceCount(c,"report-image",w.ReportId,detectorVersion),after=await evidenceCount(c,"completion-image",id,detectorVersion);
 const overlap=(await c.query(`SELECT 1 FROM dbo."ImageAuthenticityChecks" a JOIN dbo."ImageAuthenticityChecks" b ON a."Sha256"=b."Sha256" AND a."ProviderVersion"=b."ProviderVersion"
 JOIN dbo."WorkOrderImages" i ON i."WorkOrderId"=$2 AND i."PublicId"=b."PublicId" AND i."Version"=b."AssetVersion"
 JOIN dbo."WorkOrders" w ON w."Id"=i."WorkOrderId" AND i."CreatedAt">=w."CompletionSubmittedAt"
 WHERE a."EntityId"=$1 AND a."Purpose"='report-image' AND b."EntityId"=$2 AND b."Purpose"='completion-image' AND a."Status"='PASS' AND b."Status"='PASS' LIMIT 1`,[w.ReportId,id])).rowCount>0;
 const authentic=allPassed(before)&&allPassed(after)&&!overlap;
 const visual=visualFacts(w.CompletionAssessmentJson,w.CompletionVisualResult);
 const contract=w.CompletionAssessmentJson?.evidence_contract;
 const beforeCoverage=(contract?.version==="maintenance-visual-evidence-1"&&contract.before_count===1&&before.total===1)||(["maintenance-visual-evidence-2","maintenance-visual-evidence-3"].includes(contract?.version)&&before.total>=1&&before.total<=5&&contract.before_count===before.total&&contract.distinct_before_count===before.total);
 const consistentContract=beforeCoverage&&w.CompletionAssessmentJson?.work_order_id===id&&w.CompletionAssessmentJson?.visual_result===w.CompletionVisualResult&&after.total>=1&&after.total<=5&&contract.after_count===after.total&&contract.distinct_after_count===after.total&&Date.parse(contract.completion_submitted_at)===new Date(w.CompletionSubmittedAt).getTime()&&w.CompletionAgentCompletedAt&&new Date(w.CompletionAgentCompletedAt)>=new Date(w.CompletionSubmittedAt);
 if(!consistentContract){visual.visualResult=null;visual.contradictions=true;}
 const facts={completionSubmitted:true,assessmentComplete:true,authenticityPassed:authentic,evidenceComplete:!!p&&after.total>=p.MinimumImages&&before.total>0,policyEligible:!!p,technicalSignoffSatisfied:false,...visual};
 const fallback=reason=>({...review(reason),sourceRevision:w.SourceRevision,facts,policy:p});
 if(!p)return fallback("No active scoped completion policy.");
 if(!consistentContract)return fallback("Current-submission Automation visual evidence contract missing or mismatched; multi-before evidence requires review.");
 if(!authentic||!facts.evidenceComplete)return fallback("Current screened before/after evidence and minimum photo count required.");
 if(!r)return fallback("Original report missing.");
 const signoff=(await c.query(`SELECT s.* FROM dbo."CompletionSignoffs" s JOIN dbo."Users" u ON u."Id"=s."VerifiedBy" AND u."IsActive" AND u."Role" IN ('ADMIN','MAINTENANCE_SUPERVISOR') WHERE s."WorkOrderId"=$1 AND s."SourceRevision"=$2 AND s."PolicyId"=$3 AND s."ExpiresAt">clock_timestamp()`,[id,w.SourceRevision,p.Id])).rows[0]??null;
 const requiresSignoff=p.VerificationMode==="QUALIFIED_SIGNOFF"||!lowRisk(r);
 if(requiresSignoff){
  if(!signoff||!await qualifiedInspector(c,w,signoff.InspectorUserId))return fallback("Current independent qualified technical sign-off required.");
  if((signoff.Outcome==="ACCEPTABLE"&&visual.visualResult!=="RESOLVED")||(signoff.Outcome==="DEFECT_REMAINS"&&visual.visualResult!=="DEFECT_REMAINS"))return fallback("Visual evidence and independent sign-off disagree or are insufficient.");
 }
 facts.technicalSignoffSatisfied=!requiresSignoff||!!signoff;
 if(visual.visualResult==="DEFECT_REMAINS"&&!p.AllowRoutineRework)return fallback("Approved completion policy does not authorize automatic rework.");
 const decision=evaluatePolicy("COMPLETION",facts);
 return {...decision,sourceRevision:w.SourceRevision,policy:p,signoff};
}
// Reuse independently verified current incident evidence; no image-only auto closure.
async function verifiedDisposition(c,r,detectorVersion){
 const e=await currentRoutingEvidence(c,r);
 if(!e||!["DUPLICATE_VERIFIED","NO_ACTION_VERIFIED"].includes(e.Kind))return null;
 const failure=reason=>({...review(reason),sourceRevision:r.SourceRevision});
 if(!lowRisk(r)||hasReviewMarker(r.Notes)||!allPassed(await evidenceCount(c,"report-image",r.Id,detectorVersion)))return failure("Independent incident disposition lacks current safety or screened evidence.");
 let action,body;
 if(e.Kind==="DUPLICATE_VERIFIED"){
  const t=(await c.query('SELECT * FROM dbo."Reports" WHERE "Id"=$1 FOR SHARE',[e.DuplicateTargetId])).rows[0];
  if(!active(t)||t.Id===r.Id||!r.LocationId||r.LocationId!==t.LocationId||!r.AiCategory||r.AiCategory!==t.AiCategory||t.ParentReportId||risks.some(k=>r[k]===true&&t[k]!==true))return failure("Verified duplicate target is no longer a matching active root incident.");
  action="DUPLICATE";body={decision:action,duplicateReportId:t.Id,decisionReason:"Verified same incident: "+e.EvidenceReference};
 }else{
  if(await knownDuplicate(c,r))return failure("Potential same incident remains.");
  action="NO_ACTION";body={decision:action,decisionReason:"Verified no action and hidden hazards excluded: "+e.EvidenceReference};
 }
 return {action,body,reason:body.decisionReason,ruleIds:["VERIFIED_INCIDENT_DISPOSITION"],facts:{assessmentComplete:true,safetyReviewRequired:false,authenticityPassed:true,duplicateConfirmed:action==="DUPLICATE",noActionVerified:action==="NO_ACTION"},sourceRevision:r.SourceRevision,simpleDisposition:true};
}

// Administrative routing is not a site clearance, repair authorization, supplier
// award or permission to spend. Uncertain but actionable hazards may be sent
// to the internal procurement queue to establish a qualified service scope.
async function administrativeCoordination(c,r,m){
 const a=r.AssessmentJson?.assessment,d=m.AgentRecommendationJson;
 if(r.Status!=="PENDING_REVIEW"||r.AgentStatus!=="COMPLETED"||r.ScopeDecision!=="Facility Issue"||m.Status!=="DRAFT"||
 !a||!d||d.sourceAssessmentPromptVersion!==r.AiPromptVersion||!isDeepStrictEqual(d.defectFindings,a.defect_findings)||
 !Array.isArray(a.defect_findings)||!a.defect_findings.length||!text(r.AiCategory)||m.EffectiveCategory!==r.AiCategory||
 !["Low","Medium","High","Critical"].includes(r.AiRecommendedUrgency) )return null;
 if(!a.defect_findings.every(f=>text(f?.component,1500)&&text(f?.condition,2500)))return null;
 if(!(r.AiNeedsReview===true||a.field_safety_review_required===true||risks.some(k=>r[k]===true)))return null;
 const category=(await c.query('SELECT "Name","DefaultRequiredCapability" FROM dbo."DamageCategories" WHERE "Name"=$1 AND "IsActive"',[r.AiCategory])).rows[0];
 if(!category||!text(category.DefaultRequiredCapability))return null;
 const location=(await c.query(`SELECT CASE WHEN $1::uuid IS NOT NULL THEN EXISTS(SELECT 1 FROM dbo."FacilityLocations" l JOIN dbo."Buildings" b ON b."Id"=l."BuildingId" AND b."IsActive" WHERE l."Id"=$1 AND l."IsActive") ELSE (SELECT count(*)=1 FROM dbo."Buildings" WHERE "Name"=$2 AND "IsActive") END AS known`,[r.LocationId??null,r.Building??null])).rows[0]?.known;
 if(!location)return null;
 // A confirmed active duplicate must never create a second service request.
 const duplicate=(await c.query(`SELECT 1 FROM dbo."ReportDuplicateCandidates" d JOIN dbo."Reports" t ON t."Id"=d."CandidateReportId" WHERE d."SourceReportId"=$1 AND d."Status"='CONFIRMED' AND t."Status" NOT IN ('RESOLVED','CANCELLED','NO_ACTION','DUPLICATE') LIMIT 1`,[r.Id])).rowCount>0;
 if(duplicate)return null;
 const busy=(await c.query(`SELECT EXISTS(SELECT 1 FROM dbo."AssessmentRegenerationJobs" WHERE "ReportId"=$1 AND "Status" IN ('PENDING','PROCESSING')) OR EXISTS(SELECT 1 FROM dbo."MaintenanceRequestDraftJobs" WHERE "ReportId"=$1 AND "Status" IN ('PENDING','PROCESSING')) AS busy`,[r.Id])).rows[0]?.busy;
 if(busy)return null;
 const electrical=r.RiskElectricalExposure===true||r.RiskFireOrSmokeIndicator===true||r.AiCategory==="Electrical and Fire Safety";
 // Match every affected trade against current verified qualifications, independently
 // of urgency. Availability and workload are scheduling facts, not reasons to buy services.
 const categories=[...new Set([r.AiCategory,...a.defect_findings.map(f=>f.category_hint??r.AiCategory),...(electrical?["Electrical and Fire Safety"]:[])])];
 const requirements=(await c.query(`SELECT d."Name" AS category,k."SkillId",s."Name" AS "SkillName",s."IsActive" AS "SkillActive",k."MinimumProficiencyLevel",k."IsRequired",k."IsLeadSkill"
 FROM dbo."DamageCategories" d JOIN dbo."CategorySkillRequirements" k ON k."CategoryId"=d."Id"
 JOIN dbo."Skills" s ON s."Id"=k."SkillId" WHERE d."Name"=ANY($1::text[]) AND d."IsActive" AND (k."IsRequired" OR k."IsLeadSkill")`,[categories])).rows;
 const identity=await testReportIdentity(c,r.Id);
 const demo=isTestReport(identity);
 const quals=(await c.query(`SELECT q."UserId",q."SkillId",q."Proficiency",u."Email",q."EvidenceReference",
 EXISTS(SELECT 1 FROM dbo."WorkerAvailability" a JOIN dbo."Users" v ON v."Id"=a."RecordedBy" AND v."IsActive" AND v."Role" IN ('ADMIN','MAINTENANCE_SUPERVISOR') WHERE a."UserId"=u."Id" AND a."RevokedAt" IS NULL AND a."AvailableUntil">now()) AS "HasShift"
 FROM dbo."WorkerQualifications" q JOIN dbo."Users" u ON u."Id"=q."UserId" AND u."IsActive" AND u."Role" IN ('WORKER','MAINTENANCE_STAFF','MAINTENANCE_SUPERVISOR')
 JOIN dbo."Users" v ON v."Id"=q."VerifiedBy" AND v."IsActive" AND v."Role" IN ('ADMIN','MAINTENANCE_SUPERVISOR')
 WHERE q."RevokedAt" IS NULL AND q."ExpiresAt">now() AND q."SkillId"=ANY($1::uuid[])`,[requirements.map(k=>k.SkillId)])).rows.filter(q=>isTestAccount(q.Email)===demo&&(demo||!/(demo[\s_-]*only|regression[\s_-]*test|simulated[\s_-]*demo)/i.test(q.EvidenceReference??"")));
 const covers=(q,k)=>q.SkillId===k.SkillId&&Number(q.Proficiency)>=Number(k.MinimumProficiencyLevel);
 const mappingComplete=categories.every(cat=>requirements.some(k=>k.category===cat&&k.IsLeadSkill))&&requirements.every(k=>k.SkillActive&&Number(k.MinimumProficiencyLevel)>=1&&Number(k.MinimumProficiencyLevel)<=5);
 const missing=requirements.filter(k=>!quals.some(q=>covers(q,k)));
 const leadRequirements=requirements.filter(k=>k.IsLeadSkill);
 const leads=[...new Set(quals.map(q=>q.UserId))].filter(id=>leadRequirements.every(k=>quals.some(q=>q.UserId===id&&covers(q,k))));
 const internal=mappingComplete&&!missing.length&&leads.length>0&&!hasReviewMarker(r.Notes);
 const capabilityFacts={categories,skillMappingComplete:mappingComplete,requiredSkills:requirements.map(k=>({skillId:k.SkillId,name:k.SkillName,minimum:k.MinimumProficiencyLevel})),missingSkills:missing.map(k=>k.SkillName),qualifiedLeadCount:leads.length,qualifiedLeadsWithRecordedShift:leads.filter(id=>quals.some(q=>q.UserId===id&&q.HasShift)).length,internalCapabilityVerified:internal,resourceReadiness:"UNVERIFIED"};
 if(internal&&settingBool(await getSetting(c,"AutoCreateInternalWorkOrderAfterReview",true),true)){
  const reason="Verified internal qualifications cover the reported trades. Internal coordination selected; actual repair scope, schedule, resources and safety authorization must be established before dispatch.";
  return {action:"INTERNAL",reason,simpleAdministrative:true,ruleIds:["ADMINISTRATIVE_INTERNAL_V1"],sourceRevision:r.SourceRevision,requiredSkills:requirements,
   facts:{assessmentComplete:true,facilityIssue:true,requestReady:true,safetyReviewRequired:true,repairScopeSupported:false,administrativeOnly:true,...capabilityFacts},
   body:{decision:"INTERNAL",decisionReason:reason,requiredService:"Internal maintenance coordination — "+r.AiCategory,requiredCapability:categories.join("; "),scopeOfWork:"Coordinate qualified internal maintenance for the reported concern. Establish exact affected area, actual repair scope, duplicate status, required resources and site safety before work. No physical repair or site entry authorized by this preliminary work order.",safetyRequirements:"Retain all assessment safety alerts and follow site safety/emergency procedures. Qualified personnel must establish safe conditions and approved repair scope before dispatch.",preliminaryMaterialsNotes:"Materials, equipment and quantities not yet established.",estimatedLaborHoursMin:null,estimatedLaborHoursMax:null,estimatedManpowerMin:null,estimatedManpowerMax:null,estimatedDurationDaysMin:null,estimatedDurationDaysMax:null,targetStartAt:null,desiredCompletionAt:null},
   planning:{routeCandidate:"INTERNAL",nextAction:"WAIT_VERIFIED_DISPATCH_READINESS",blockingReasons:["Verified repair scope, schedule and safe-work readiness not established"],executionAuthorized:false}};
 }
 if(!settingBool(await getSetting(c,"AutoCreateProcurementHandoffAfterReview",true),true))return null;
 const reason="Actionable facility concern requires qualified service coordination; uncertain scope or safety prevents automatic repair authorization, not administrative routing.";
 const scope="Coordinate qualified technical services to establish and address the reported "+r.AiCategory+" concern"+(electrical?", including possible electrical/fire hazards":"")+". AI observations are preliminary, not confirmed engineering findings. Confirm exact location, affected trades, actual scope, safe access, materials and cost before approval. Check possible duplicate incidents before any commitment. No purchase, supplier award, site entry or physical repair is authorized by this request.";
 return {action:"PROCUREMENT",reason,simpleAdministrative:true,ruleIds:["ADMINISTRATIVE_PROCUREMENT_V1"],sourceRevision:r.SourceRevision,
 facts:{assessmentComplete:true,facilityIssue:true,requestReady:true,safetyReviewRequired:true,repairScopeSupported:false,procurementRequired:true,administrativeOnly:true,...capabilityFacts},
 body:{decision:"PROCUREMENT",decisionReason:reason,requiredService:"Qualified maintenance service coordination — "+r.AiCategory,requiredCapability:category.DefaultRequiredCapability+(electrical&&r.AiCategory!=="Electrical and Fire Safety"?"; qualified electrical/fire-system expertise also required":""),scopeOfWork:scope,safetyRequirements:"Retain all assessment safety alerts. Restrict access as appropriate and follow site emergency procedures. Qualified personnel must establish safe conditions and approved scope before any physical work.",preliminaryMaterialsNotes:"No materials or quantities authorized. Procurement to verify actual requirements before purchase.",estimatedLaborHoursMin:null,estimatedLaborHoursMax:null,estimatedManpowerMin:null,estimatedManpowerMax:null,estimatedDurationDaysMin:null,estimatedDurationDaysMax:null,targetStartAt:null,desiredCompletionAt:null},
 planning:{routeCandidate:"PROCUREMENT",nextAction:"PROCUREMENT_SERVICE_COORDINATION",blockingReasons:["Physical repair authorization not established"],executionAuthorized:false}};
}

export async function maintenanceDecision(c,r,m,{detectorVersion=DEEPAI_SCREENING_VERSION,lock=false}={}){
 const disposition=await verifiedDisposition(c,r,detectorVersion);
 if(disposition)return disposition;
 if(!m||m.Status!=="DRAFT")return {...review("Awaiting current maintenance request draft."),action:"WAIT_DEPENDENCY",sourceRevision:r.SourceRevision};
 let proposal=await routineRoutingDecision(c,r,m,{lock});
 if(proposal.action==="INTERNAL")return proposal;
 const bounded=await boundedMaintenanceProposal(c,r,m,{knownDuplicate});
 if(["INTERNAL","PROCUREMENT","WAIT_DEPENDENCY"].includes(bounded.action))return bounded;
 const approved=await routingDecision(c,r.Id,{lock,detectorVersion,capabilityOnly:true});
 if(["INTERNAL","PROCUREMENT"].includes(approved.action))return {...approved,simpleCapability:true};
 const coordination=await administrativeCoordination(c,r,m);
 if(coordination)return coordination;
 return bounded.reason==="Current supported repair draft and skill mapping are required."?proposal:bounded;
}

// The Rust agent is advisory over server-validated facts. If unavailable,
// retain the independently validated deterministic decision, and record its
// source truthfully rather than claiming the Rust model ran.
async function decisionRecommendation(c,proposal){
 if(proposal.simpleAdministrative)return {source:"SYSTEM_POLICY",recommendation:{action:proposal.action,reason:proposal.reason,version:proposal.action==="INTERNAL"?"administrative-internal-v1":"administrative-procurement-v1",execution_authorized:false},facts:proposal.facts};
 const facts={assessment_complete:true,safety_review_required:false,evidence_supported:true,
  verified_duplicate:proposal.action==="DUPLICATE",verified_no_action:proposal.action==="NO_ACTION",
  repair_scope_supported:["INTERNAL","PROCUREMENT"].includes(proposal.action),
  request_ready:["INTERNAL","PROCUREMENT"].includes(proposal.action),
  internal_capability_available:proposal.action==="INTERNAL",procurement_permitted:proposal.action==="PROCUREMENT",
  procurement_required:proposal.action==="PROCUREMENT"};
 let recommendation=null;
 try{recommendation=await agentClient.recommendMaintenanceDecision(facts);}catch{}
 if(recommendation?.action!==proposal.action||recommendation?.execution_authorized!==false||recommendation?.version!=="maintenance-decision-v1")recommendation=null;
 return {source:recommendation?"AI_AUTOMATIC":"SYSTEM_POLICY",recommendation:recommendation??{action:proposal.action,reason:proposal.reason,version:"api-validated-policy-v1",execution_authorized:false},facts};
}
export async function executeDecision(c,{job,actorId,control,detectorVersion=DEEPAI_SCREENING_VERSION}){
 const routing=job.TaskType==="ROUTING";
 const simple=control.ApprovalReference===SIMPLE_ROUTINE_CONTROL;
 let proposal;
 if(simple){
  if(!routing)return {status:"HUMAN_REVIEW_REQUIRED",reason:"Routine automatic completion is not enabled."};
  const r=await reportSource(c,job.EntityId,true);
  if(!r||r.Status!=="PENDING_REVIEW"||r.AgentStatus!=="COMPLETED")return {status:"SUPERSEDED",reason:"Report no longer awaiting assessed routing."};
  const m=await draftFor(c,job.EntityId,true);
  proposal=await maintenanceDecision(c,r,m,{detectorVersion,lock:true});
  if(proposal.action==="WAIT_DEPENDENCY")return {status:"WAITING_DEPENDENCY",reason:proposal.reason};
 }else proposal=routing?await routingDecision(c,job.EntityId,{lock:true,detectorVersion}):await completionDecision(c,job.EntityId,{lock:true,detectorVersion});
 const allowed=routing?["INTERNAL","PROCUREMENT","NO_ACTION","DUPLICATE"]:["COMPLETE","REWORK"];
 const candidate=(await c.query('SELECT 1 FROM dbo."AutomationWorkflowCandidates" WHERE task=$1 AND entity=$2 AND revision=$3',[job.TaskType,job.EntityId,job.RevisionKey])).rows[0];
 if(!candidate)return {status:"SUPERSEDED",reason:"Source revision changed; no action taken."};
 if(simple){
  if(!proposal.simpleRoutine&&!proposal.simpleCapability&&!proposal.simpleBounded&&!proposal.simpleDisposition&&!proposal.simpleAdministrative){
   return {status:"HUMAN_REVIEW_REQUIRED",reason:planningReason(proposal).slice(0,1000)};
  }
 }
 if(!allowed.includes(proposal.action))return {status:"HUMAN_REVIEW_REQUIRED",reason:planningReason(proposal).slice(0,1000)};
 if(simple&&proposal.simpleCapability&&proposal.action==="INTERNAL"){
  const m=await draftFor(c,job.EntityId,true);
  const hours=Number(m?.EstimatedLaborHoursMax),crew=Number(m?.EstimatedManpowerMax);
  if(!Number.isFinite(hours)||hours<=0||hours>24||!Number.isInteger(crew)||crew<1||crew>8)return {status:"HUMAN_REVIEW_REQUIRED",reason:"Approved repair scope needs an explicit labor and crew estimate."};
  proposal.crewSize=crew;
  const target=Date.parse(m.TargetStartAt);
  proposal.body={...proposal.body,targetStartAt:new Date(Math.max(Date.now()+300000,Number.isFinite(target)?target:0)).toISOString()};
 }
 // A supported scope without verified internal repair skills can be sent to Procurement.
 if(simple&&proposal.simpleRoutine&&proposal.action==="INTERNAL"){
  const identity=await testReportIdentity(c,job.EntityId);
  const demo=!identity||isTestReport(identity)||/@seefix[.]local$/i.test(identity.email??"");
  if(!demo){
   const m=await draftFor(c,job.EntityId,true);
   const missing=(await c.query(`SELECT EXISTS(
    SELECT 1 FROM dbo."MaintenanceRequestSkills" k WHERE k."MaintenanceRequestId"=$1 AND (k."IsRequired" OR k."IsLeadSkill") AND NOT EXISTS(
      SELECT 1 FROM dbo."WorkerQualifications" q JOIN dbo."Users" u ON u."Id"=q."UserId" AND u."IsActive" AND u."Role" IN ('WORKER','MAINTENANCE_STAFF','MAINTENANCE_SUPERVISOR')
      JOIN dbo."Users" v ON v."Id"=q."VerifiedBy" AND v."IsActive" AND v."Role" IN ('ADMIN','MAINTENANCE_SUPERVISOR')
      JOIN dbo."Skills" s ON s."Id"=q."SkillId" AND s."IsActive"
      WHERE q."SkillId"=k."SkillId" AND q."Proficiency">=k."MinimumProficiencyLevel" AND q."RevokedAt" IS NULL AND q."ExpiresAt">now()
      AND u."Email" !~* '^regression-.*@seefix[.]local$' AND COALESCE(q."EvidenceReference",'') !~* '(demo[[:space:]_-]*only|regression[[:space:]_-]*test|simulated[[:space:]_-]*demo)'
    )) AS missing`,[m.Id])).rows[0]?.missing===true;
   if(missing&&settingBool(await getSetting(c,"AutoCreateProcurementHandoffAfterReview",true),true)){
    proposal={...proposal,action:"PROCUREMENT",body:{...proposal.body,decision:"PROCUREMENT",decisionReason:"Supported routine maintenance requires resourcing: no verified internal repair qualification covers one or more required skills.",notes:"Automatic procurement request for resource evaluation only. Existing procurement approvals and site safety rules remain mandatory."},facts:{...proposal.facts,internalCapabilityVerified:false,procurementRequired:true},planning:{routeCandidate:"PROCUREMENT",nextAction:"PROCUREMENT_PROCESSING",blockingReasons:[],executionAuthorized:false}};
   }
  }
 }
 if(control.TestOnly&&routing&&(!["INTERNAL","PROCUREMENT"].includes(proposal.action)||proposal.action==="PROCUREMENT"&&(config.procurementToEmails.length||config.procurementCcEmails.length)))return {status:"HUMAN_REVIEW_REQUIRED",reason:"Regression-only routing forbids incident dispositions and external email recipients."};
 if(routing&&["INTERNAL","PROCUREMENT"].includes(proposal.action)){
  const setting=proposal.action==="INTERNAL"?"AutoCreateInternalWorkOrderAfterReview":"AutoCreateProcurementHandoffAfterReview";
  if(!settingBool(await getSetting(c,setting,true),true))return {status:"HUMAN_REVIEW_REQUIRED",reason:"Existing downstream creation setting is disabled."};
 }
 await c.query("SELECT set_config('app.user_id',$1,true)",[actorId]);
 let result;
 if(routing){
  if(proposal.simpleAdministrative&&proposal.action==="INTERNAL"){
   const m=await draftFor(c,job.EntityId,true);
   for(const k of proposal.requiredSkills){
    await c.query(`INSERT INTO dbo."MaintenanceRequestSkills" ("MaintenanceRequestId","SkillId","SkillName","MinimumProficiencyLevel","IsRequired","IsLeadSkill","Source","Notes") VALUES ($1,$2,$3,$4,$5,$6,'CATEGORY_REFERENCE','Required trade from current category mapping')
     ON CONFLICT ("MaintenanceRequestId","SkillName") DO UPDATE SET "SkillId"=EXCLUDED."SkillId","MinimumProficiencyLevel"=GREATEST(dbo."MaintenanceRequestSkills"."MinimumProficiencyLevel",EXCLUDED."MinimumProficiencyLevel"),"IsRequired"=dbo."MaintenanceRequestSkills"."IsRequired" OR EXCLUDED."IsRequired","IsLeadSkill"=dbo."MaintenanceRequestSkills"."IsLeadSkill" OR EXCLUDED."IsLeadSkill"`,[m.Id,k.SkillId,k.SkillName,k.MinimumProficiencyLevel,k.IsRequired,k.IsLeadSkill]);
   }
  }
  const reviewed=await reviewReportInTransaction(c,{id:job.EntityId,actorId,body:proposal.body});
  if(reviewed.replay)throw new ApiError(409,"Report already reviewed.","AUTOMATION_STALE_REPORT");
  // Older database fixtures and deployments remain compatible.
  const metadataReady=(await c.query("SELECT EXISTS(SELECT 1 FROM information_schema.columns WHERE table_schema='dbo' AND table_name='MaintenanceReviews' AND column_name='DecisionSource') AS ready")).rows[0]?.ready===true;
  if(metadataReady){
   const decision=await decisionRecommendation(c,proposal);
   await c.query('UPDATE dbo."MaintenanceReviews" SET "DecisionSource"=$2,"AgentRecommendationJson"=$3::jsonb,"SourceRevision"=$4,"AgentPromptVersion"=$5 WHERE "Id"=$1',[reviewed.maintenanceReview.Id,decision.source,JSON.stringify({recommendation:decision.recommendation,facts:decision.facts,validatedReason:proposal.reason}),proposal.sourceRevision??null,decision.recommendation.version]);
  }
  if(proposal.action==="INTERNAL"){
   result=await createInternalWorkOrderInTransaction(c,reviewed.maintenanceReview.Id,actorId);
   if((proposal.simpleRoutine||proposal.simpleCapability||proposal.simpleBounded)&&result.created){
    result.workOrder=(await c.query('UPDATE dbo."WorkOrders" SET "PlannedCrewSize"=$2,"UpdatedAt"=clock_timestamp() WHERE "Id"=$1 AND "Status"=\'PENDING_ASSIGNMENT\' RETURNING *',[result.workOrder.Id,proposal.crewSize??1])).rows[0];
   }
  }
  else if(proposal.action==="PROCUREMENT")result=await createProcurementHandoffInTransaction(c,reviewed.maintenanceRequestId,actorId,{internalCoordinationOnly:proposal.simpleAdministrative===true});
  else result={review:reviewed.maintenanceReview};
 }else if(proposal.action==="COMPLETE")result=await completeWorkOrderInTransaction(c,{id:job.EntityId,actorId,automated:true});
 else result=await reworkWorkOrderInTransaction(c,{id:job.EntityId,actorId,reason:"Approved completion policy: submitted evidence shows defect remains.",automated:true});
 await audit(c,actorId,"AUTOMATION_"+job.TaskType+"_"+proposal.action,routing?"REPORT":"WORK_ORDER",job.EntityId,{jobId:String(job.Id),revision:job.RevisionKey,sourceRevision:proposal.sourceRevision,policyVersion:proposal.simpleRoutine?"S06_ROUTINE_POC":proposal.simpleCapability?"CAPABILITY_APPROVED_V1":proposal.simpleBounded?"BOUNDED_REPAIR_V1":proposal.simpleDisposition?"VERIFIED_INCIDENT_DISPOSITION":proposal.simpleAdministrative?(proposal.action==="INTERNAL"?"ADMINISTRATIVE_INTERNAL_V1":"ADMINISTRATIVE_PROCUREMENT_V1"):POLICY.version,ruleIds:proposal.ruleIds,approvalReference:control.ApprovalReference,capabilityId:proposal.capabilityId??null,policyApprovalId:proposal.policyApprovalId??null,facts:proposal.facts,signoffId:proposal.signoff?.InspectorUserId??null},true);
 return {status:"COMPLETED",reason:proposal.simpleAdministrative?(proposal.action==="INTERNAL"?"Internal coordination work order created; awaiting verified dispatch readiness.":"Procurement coordination queued; physical repair and spending remain unauthorized."):(proposal.simpleRoutine?"Routine category executed ":"Approved policy executed ")+proposal.action+".",executed:true,action:proposal.action,result};
}
