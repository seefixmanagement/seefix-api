import test from "node:test";
import assert from "node:assert/strict";
import {v9VisualFacts} from "../src/services/completion-visual-facts.js";
const fixture=()=>({prompt_version:"facility-completion-v9-observation-contract",visual_result:"VISIBLE_IMPROVEMENT",
 evidence_contract:{version:"maintenance-visual-evidence-3",original_defect_count:3,reused_before_image:false},
 model_response:{location_match:"matched",image_usability:"adequate",comparison_coverage:"full",additional_concern:"none",
 repair_progress:"resolved",visible_issue_improved:true,visible_issue_still_present:false,visible_issue_no_longer_observed:true,
 insufficient_completion_image:false,additional_visible_concern:false,needs_maintenance_supervisor_review:true,
 defect_comparisons:[1,2,3].map(id=>({id,outcome:"not_visible"}))}});
test("V9 full coherent comparison supplies visual facts only",()=>assert.deepEqual(v9VisualFacts(fixture(),"VISIBLE_IMPROVEMENT"),{visualResult:"RESOLVED",contradictions:false}));
test("WO-2026-000012 limited view remains advisory despite positive comparisons",()=>{
 const a=fixture();Object.assign(a.model_response,{image_usability:"limited",comparison_coverage:"partial",repair_progress:"improved",visible_issue_no_longer_observed:false});
 assert.equal(v9VisualFacts(a,a.visual_result).visualResult,null);
});
test("contradictory, mixed, reused, different location and uncertain V9 outputs cannot drive automation",()=>{
 for(const patch of [{visible_issue_still_present:true},{location_match:"different"},{additional_concern:"uncertain"},{comparison_coverage:"partial"},{defect_comparisons:[{id:1,outcome:"not_visible"},{id:2,outcome:"improved"},{id:3,outcome:"remains"}]},{defect_comparisons:[{id:1,outcome:"not_visible"},{id:1,outcome:"not_visible"},{id:3,outcome:"not_visible"}]}]){
 const a=fixture();Object.assign(a.model_response,patch);assert.equal(v9VisualFacts(a,a.visual_result).visualResult,null);}
 const a=fixture();a.evidence_contract.reused_before_image=true;assert.equal(v9VisualFacts(a,a.visual_result).visualResult,null);
});
test("unrepaired comparable findings support defect remains without claiming acceptance",()=>{
 const a=fixture();a.visual_result="ISSUE_STILL_VISIBLE";
 Object.assign(a.model_response,{repair_progress:"unchanged",visible_issue_improved:false,visible_issue_no_longer_observed:false,visible_issue_still_present:true,defect_comparisons:[1,2,3].map(id=>({id,outcome:"remains"}))});
 assert.deepEqual(v9VisualFacts(a,a.visual_result),{visualResult:"DEFECT_REMAINS",contradictions:false});
});
