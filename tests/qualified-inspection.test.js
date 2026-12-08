import test from "node:test";
import assert from "node:assert/strict";
import { inspectionEvidence } from "../src/services/qualified-inspection.js";
const riskKeys=["RiskImmediateDanger","RiskElectricalExposure","RiskFireOrSmokeIndicator","RiskStructuralInstabilityIndicator","RiskActiveFlooding","RiskBlockedAccessOrExit","RiskPublicAccessExposure"];
const findingKeys=["immediate_danger","electrical_exposure","fire_or_smoke_indicator","structural_instability_indicator","active_flooding","blocked_access_or_exit","public_access_exposure"];
function fixture(){
 const findings=[{component:"cistern",condition:"missing cover",category_hint:"Plumbing and Water Damage",risk_flags:Object.fromEntries(findingKeys.map(k=>[k,false]))},{component:"wall",condition:"surface damage",category_hint:"Structural and Surface Damage",risk_flags:Object.fromEntries(findingKeys.map(k=>[k,false]))}];
 const r={Status:"PENDING_REVIEW",AgentStatus:"COMPLETED",ScopeDecision:"Facility Issue",AiAnalysisCertainty:"Medium",AiRecommendedUrgency:"Medium",AiCategory:"Plumbing and Water Damage",AiPromptVersion:"facility-inspection-v33-multi-defect-evidence",...Object.fromEntries(riskKeys.map(k=>[k,false])),AssessmentJson:{assessment:{field_safety_review_required:false,risk_verification:{status:"evidence_normalized",partial_evidence:false,scope_conflict_corrected:false,unsupported_claims:[]},defect_findings:findings}}};
 const m={Status:"DRAFT",EffectiveCategory:r.AiCategory,AgentRecommendationJson:{sourceAssessmentPromptVersion:r.AiPromptVersion,defectFindings:structuredClone(findings)}};
 return {r,m};
}
test("medium certainty, mixed trades produce inspection requirements, not repair authorization",()=>{const {r,m}=fixture();assert.deepEqual(inspectionEvidence(r,m),["Plumbing and Water Damage","Structural and Surface Damage"]);});
for(const [name,mutate] of [
 ["risk flag",({r})=>r.RiskImmediateDanger=true],
 ["critical",({r})=>r.AiRecommendedUrgency="Critical"],
 ["missing risk flag",({r})=>delete r.RiskActiveFlooding],
 ["field safety review",({r})=>r.AssessmentJson.assessment.field_safety_review_required=true],
 ["partial evidence",({r})=>r.AssessmentJson.assessment.risk_verification.partial_evidence=true],
 ["unsupported claim",({r})=>r.AssessmentJson.assessment.risk_verification.unsupported_claims=["unverified claim"]],
 ["low certainty",({r})=>r.AiAnalysisCertainty="Low"],
 ["stale draft",({m})=>m.AgentRecommendationJson.defectFindings.pop()],
 ["cancelled report",({r})=>r.Status="CANCELLED"],
 ["electrical safety trade",({r,m})=>{r.AiCategory="Electrical and Fire Safety";m.EffectiveCategory=r.AiCategory;}],
 ["not a draft",({m})=>m.Status="AUTHORIZED"]
])test("inspection rejects "+name,()=>{const f=fixture();mutate(f);assert.equal(inspectionEvidence(f.r,f.m),null);});
