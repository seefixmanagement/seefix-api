// V9 classifications are observations, not authorization. Incomplete/partial
// coverage and new/uncertain concerns must never drive automatic acceptance or rework.
export function v9VisualFacts(assessment,visualResult){
 const review={visualResult:null,contradictions:true};
 const m=assessment?.model_response,c=assessment?.evidence_contract,n=c?.original_defect_count;
 if(assessment?.prompt_version!=="facility-completion-v9-observation-contract"||c?.version!=="maintenance-visual-evidence-3"||
 !m||!Number.isInteger(n)||n<1||n>4||c.reused_before_image!==false||
 m.location_match!=="matched"||m.image_usability!=="adequate"||m.comparison_coverage!=="full"||
 m.additional_concern!=="none"||m.additional_visible_concern!==false||m.insufficient_completion_image!==false||
 m.needs_maintenance_supervisor_review!==true||assessment.visual_result!==visualResult)return review;
 const ds=m.defect_comparisons;
 if(!Array.isArray(ds)||ds.length!==n||new Set(ds.map(x=>x?.id)).size!==n||
 ds.some(x=>!Number.isInteger(x?.id)||x.id<1||x.id>n))return review;
 if(ds.every(x=>x.outcome==="not_visible")&&m.repair_progress==="resolved"&&m.visible_issue_improved===true&&
 m.visible_issue_no_longer_observed===true&&m.visible_issue_still_present===false&&visualResult==="VISIBLE_IMPROVEMENT")
 return {visualResult:"RESOLVED",contradictions:false};
 if(ds.every(x=>x.outcome==="remains")&&m.repair_progress==="unchanged"&&m.visible_issue_improved===false&&
 m.visible_issue_no_longer_observed===false&&m.visible_issue_still_present===true&&visualResult==="ISSUE_STILL_VISIBLE")
 return {visualResult:"DEFECT_REMAINS",contradictions:false};
 return review;
}
