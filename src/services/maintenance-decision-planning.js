// Server-owned, read-only evidence and capability checks for the maintenance
// decision agent. Never use reporter/model text as authorization.
import {isDeepStrictEqual} from "node:util";
import {hasReviewMarker} from "./image-quality.js";
import {isTestReport,testReportIdentity,isTestAccount} from "./automation-test-scope.js";
import {getSetting,settingBool} from "./settings.js";

const flags=["immediate_danger","electrical_exposure","fire_or_smoke_indicator","structural_instability_indicator","active_flooding","blocked_access_or_exit","public_access_exposure"];
const reportFlags=["RiskImmediateDanger","RiskElectricalExposure","RiskFireOrSmokeIndicator","RiskStructuralInstabilityIndicator","RiskActiveFlooding","RiskBlockedAccessOrExit","RiskPublicAccessExposure"];
const unsafe=/\b(?:electri\w*|wire|wiring|fire|smoke|gas|chemical|sewage|biohazard|mou?ld|asbestos|flood\w*|structur\w*|unstable|collapse|support|beam|column|railing|anchor|displac\w*|failed|failure|load-bearing|ceiling|roof|ladder|height|glass|sharp|machinery|powered|exit|blocked|leak\w*|crack\w*|uncertain|suspect\w*|possible|possibly|maybe|unknown|contamin\w*|no visible|not damaged|intact)\b/i;
const cleanComponent=/\b(?:floor|desk|table|surface|bin|basket)\b/i;
const cleanCondition=/\b(?:dust\w*|dirt\w*|litter|trash|rubbish|full|stain\w*)\b/i;
const fixtureComponent=/\b(?:desk|table|cabinet|drawer|cupboard)\b/i;
const fixturePart=/\b(?:handle|knob|screw|fastener)\b/i;
const finish=/\b(?:paint|plaster|surface finish|wall finish|coating)\b/i;
const plumbingPart=/\b(?:toilet|urinal|cistern|flush)\b.*\b(?:cover|lid|handle)\b|\b(?:cover|lid|handle)\b.*\b(?:toilet|urinal|cistern|flush)\b/i;
const nonblank=v=>typeof v==="string"&&v.trim().length>0;
const verifiedFlags=f=>flags.every(k=>f?.[k]===false);
const tasks={
 "Plumbing and Water Damage":"Replace or secure only the identified non-hazardous missing or damaged cover, lid or handle; confirm compatible parts and safe isolation before work.",
 "Structural and Surface Damage":"Repair only the identified localized paint, coating or non-load-bearing surface finish; stop for cracks, instability, concealed damage or uncertain substrate.",
 "Building Fixtures and Equipment":"Secure or replace only the identified loose or missing small non-load-bearing furniture fitting.",
 "Sanitation and Environmental":"Remove ordinary non-hazardous dirt or litter from the identified surface.",
 "Roads, Walkways and Grounds":"Remove ordinary non-hazardous dirt or litter from the identified ground surface."
};
export function boundedFinding(f,primary){
 if(!nonblank(f?.component)||!nonblank(f?.condition)||!verifiedFlags(f.risk_flags))return false;
 const d=f.condition,p=f.component,t=p+" "+d;
 if(unsafe.test(t)||/\b(?:not|no|without|appears|seems|may be)\b/i.test(d))return false;
 switch(f.category_hint??primary){
 case "Plumbing and Water Damage":return plumbingPart.test(t)&&/\b(?:missing|broken|damaged|loose|absent)\b/i.test(d);
 case "Structural and Surface Damage":return finish.test(t)&&/\b(?:peeling|flaking|chipped|discolored|discoloured)\b/i.test(d);
 case "Building Fixtures and Equipment":return fixtureComponent.test(p)&&fixturePart.test(t)&&/\b(?:loose|missing)\b/i.test(d);
 case "Sanitation and Environmental":case "Roads, Walkways and Grounds":return cleanComponent.test(p)&&cleanCondition.test(d)&&!/\b(?:wet|liquid|spill|slip|broken)\b/i.test(t);
 default:return false;
 }
}
export async function boundedMaintenanceProposal(c,r,m,{knownDuplicate}){
 const fallback=reason=>({action:"HUMAN_REVIEW",reason,ruleIds:[],facts:{},sourceRevision:r?.SourceRevision,planning:{routeCandidate:null,nextAction:"HUMAN_REVIEW",blockingReasons:[reason],executionAuthorized:false}});
 const a=r?.AssessmentJson?.assessment,v=a?.risk_verification,d=m?.AgentRecommendationJson;
 if(r?.Status!=="PENDING_REVIEW"||r.AgentStatus!=="COMPLETED"||r.ScopeDecision!=="Facility Issue"||m?.Status!=="DRAFT")return fallback("Awaiting assessed maintenance draft.");
 if(hasReviewMarker(r.Notes)||r.AiNeedsReview!==false||r.AiAnalysisCertainty!=="High"||!["Low","Medium"].includes(r.AiRecommendedUrgency)||!reportFlags.every(k=>r[k]===false)||a?.field_safety_review_required!==false)return fallback("Unresolved safety or assessment evidence.");
 if(a.repair_candidate!==true||d?.repairCandidate!==true||d.inspectionOnly!==false||d.sourceAssessmentPromptVersion!==r.AiPromptVersion||!isDeepStrictEqual(d.defectFindings,a.defect_findings)||m.EffectiveCategory!==r.AiCategory||!["Low","Medium"].includes(m.EffectiveUrgency)||!nonblank(m.ScopeOfWork)||!Array.isArray(d.unmappedCategories)||d.unmappedCategories.length)return fallback("Current supported repair draft and skill mapping are required.");
 const findings=a.defect_findings;
 if(v?.status!=="evidence_normalized"||v.partial_evidence!==false||v.scope_conflict_corrected!==false||v.category_conflict_corrected===true||!Array.isArray(v.unsupported_claims)||v.unsupported_claims.length||!Array.isArray(findings)||findings.length<1||findings.length>4||!findings.every(f=>boundedFinding(f,r.AiCategory)))return fallback("Concrete bounded visible repair evidence is required.");
 const categories=[...new Set([r.AiCategory,...findings.map(f=>f.category_hint??r.AiCategory)])];
 if(categories.some(cat=>!Object.hasOwn(tasks,cat)))return fallback("A required trade is outside supported bounded repair scopes.");
 const refs=(await c.query('SELECT * FROM dbo."DamageCategories" WHERE "Name"=ANY($1::text[]) AND "IsActive"',[categories])).rows;
 if(refs.length!==categories.length||refs.some(x=>!nonblank(x.DefaultRequiredService)||!nonblank(x.DefaultRequiredCapability)))return fallback("Active category capability definitions are required.");
 const loc=(await c.query(`SELECT CASE WHEN $1::uuid IS NOT NULL THEN EXISTS(SELECT 1 FROM dbo."FacilityLocations" l JOIN dbo."Buildings" b ON b."Id"=l."BuildingId" AND b."IsActive" WHERE l."Id"=$1 AND l."IsActive") ELSE (SELECT count(*)=1 FROM dbo."Buildings" WHERE "Name"=$2 AND "IsActive") END AS known`,[r.LocationId??null,r.Building??null])).rows[0];
 if(loc?.known!==true)return fallback("Registered active building or location required.");
 if(await knownDuplicate(c,r))return fallback("Possible same incident requires duplicate resolution.");
 const pending=(await c.query(`SELECT EXISTS(SELECT 1 FROM dbo."AssessmentRegenerationJobs" WHERE "ReportId"=$1 AND "Status" IN ('PENDING','PROCESSING')) OR EXISTS(SELECT 1 FROM dbo."MaintenanceRequestDraftJobs" WHERE "ReportId"=$1 AND "Status" IN ('PENDING','PROCESSING')) AS busy`,[r.Id])).rows[0];
 if(pending?.busy)return fallback("Awaiting current assessment or maintenance draft regeneration.");
 const images=(await c.query(`SELECT count(*)::int AS total,count(*) FILTER(WHERE EXISTS(SELECT 1 FROM dbo."ImageAuthenticityChecks" k WHERE k."EntityId"=$1 AND k."Purpose"='report-image' AND k."AssetId"=i."CloudinaryAssetId" AND k."PublicId"=i."PublicId" AND k."AssetVersion"=i."Version" AND k."Status" IN ('SUSPECTED_SYNTHETIC','INCONCLUSIVE')))::int AS suspicious FROM dbo."ReportImages" i WHERE i."ReportId"=$1`,[r.Id])).rows[0];
 if(!images?.total||images.suspicious>0)return fallback("Missing or suspicious original image evidence.");
 const requirements=(await c.query(`SELECT c."CategoryId",c."SkillId",c."IsLeadSkill",c."IsRequired",c."MinimumProficiencyLevel",s."IsActive" AS "SkillActive" FROM dbo."CategorySkillRequirements" c LEFT JOIN dbo."Skills" s ON s."Id"=c."SkillId" WHERE c."CategoryId"=ANY($1::uuid[]) AND (c."IsRequired" OR c."IsLeadSkill")`,[refs.map(x=>x.Id)])).rows;
 const skills=(await c.query('SELECT * FROM dbo."MaintenanceRequestSkills" WHERE "MaintenanceRequestId"=$1',[m.Id])).rows;
 if(refs.some(x=>!requirements.some(k=>k.CategoryId===x.Id&&k.IsLeadSkill===true))||requirements.some(k=>k.SkillActive!==true||!skills.some(s=>s.SkillId===k.SkillId&&Number(s.MinimumProficiencyLevel)>=Number(k.MinimumProficiencyLevel)&&(!k.IsRequired||s.IsRequired===true)&&(!k.IsLeadSkill||s.IsLeadSkill===true))))return fallback("Draft must cover current required repair skills for every affected trade.");
 const hours=Number(m.EstimatedLaborHoursMax),crew=Number(m.EstimatedManpowerMax);
 if(!Number.isFinite(hours)||hours<=0||hours>24||!Number.isInteger(crew)||crew<1||crew>8)return fallback("Bounded labor and crew estimate required.");
 const identity=await testReportIdentity(c,r.Id),demo=isTestReport(identity);
 const quals=(await c.query(`SELECT q."SkillId",q."Proficiency",q."UserId",u."Email",q."EvidenceReference" FROM dbo."WorkerQualifications" q JOIN dbo."Users" u ON u."Id"=q."UserId" AND u."IsActive" AND u."Role" IN ('WORKER','MAINTENANCE_STAFF','MAINTENANCE_SUPERVISOR') JOIN dbo."Users" v ON v."Id"=q."VerifiedBy" AND v."IsActive" AND v."Role" IN ('ADMIN','MAINTENANCE_SUPERVISOR') WHERE q."RevokedAt" IS NULL AND q."ExpiresAt">now() AND q."SkillId"=ANY($1::uuid[])`,[[...new Set(requirements.map(x=>x.SkillId))]])).rows.filter(q=>isTestAccount(q.Email)===demo&&(demo||!/(demo[\s_-]*only|regression[\s_-]*test|simulated[\s_-]*demo)/i.test(q.EvidenceReference??"")));
 const covers=(q,k)=>q.SkillId===k.SkillId&&Number(q.Proficiency)>=Number(k.MinimumProficiencyLevel);
 const leadRequirements=requirements.filter(k=>k.IsLeadSkill);
 const internal=requirements.every(k=>quals.some(q=>covers(q,k)))&&[...new Set(quals.map(q=>q.UserId))].some(id=>leadRequirements.every(k=>quals.some(q=>q.UserId===id&&covers(q,k))));
 // A local demo identity must not trigger live procurement email.
 const procurement=!demo&&!!identity&&!/@seefix[.]local$/i.test(identity.email??"")&&settingBool(await getSetting(c,"AutoCreateProcurementHandoffAfterReview",true),true);
 if(!internal&&!procurement)return {...fallback("No verified repair qualification or permitted procurement path."),action:"WAIT_DEPENDENCY"};
 const primary=refs.find(x=>x.Name===r.AiCategory);
 const action=internal?"INTERNAL":"PROCUREMENT";
 const start=Math.max(Date.now()+300000,Date.parse(m.TargetStartAt)||0),deadline=Date.parse(m.DesiredCompletionAt);
 if(internal&&Number.isFinite(deadline)&&deadline<start+hours*3600000)return {...fallback("No schedule fits the current work deadline."),action:"WAIT_DEPENDENCY"};
 const reason=internal?"Supported visible repair scope and current required qualifications.":"Supported visible repair scope requires procurement of missing internal capability.";
 const scope=categories.map(cat=>tasks[cat]).join(" ")+" Visible findings: "+findings.map(f=>f.component+": "+f.condition).join("; ")+". Verify resources and site conditions before work; stop and escalate unexpected hazards.";
 return {action,reason,ruleIds:["BOUNDED_REPAIR_V1"],facts:{assessmentComplete:true,safetyReviewRequired:false,facilityIssue:true,requestReady:true,internalCapabilityVerified:internal,procurementRequired:!internal},sourceRevision:r.SourceRevision,simpleBounded:true,crewSize:crew,body:{decision:action,decisionReason:reason,scopeOfWork:scope,requiredService:primary.DefaultRequiredService,requiredCapability:primary.DefaultRequiredCapability,targetStartAt:new Date(start).toISOString(),notes:"Validated AI assessment; procurement approval and verified dispatch readiness remain mandatory."},planning:{routeCandidate:action,nextAction:internal?"ASSESS_WORKER_ELIGIBILITY":"PROCUREMENT_PROCESSING",blockingReasons:[],executionAuthorized:false}};
}
