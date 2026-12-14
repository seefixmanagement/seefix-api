// Deterministic recommendation only. No work-order mutation or reservation.
const roles = new Set(["WORKER","MAINTENANCE_STAFF","MAINTENANCE_SUPERVISOR"]);
const time = v => v == null ? NaN : new Date(v).getTime();
const nonblank = v => typeof v === "string" && v.trim().length > 0;
const level = v => v != null && v !== "" && Number.isInteger(Number(v)) && Number(v) >= 1 && Number(v) <= 5;
const review = reason => ({action:"HUMAN_REVIEW",reason,executionAllowed:false});
const wait = reason => ({action:"WAIT_DEPENDENCY",reason,executionAllowed:false});
export function recommendDispatch({order,requirements=[],workers=[],readiness,external,hybrid=null,now=new Date()}) {
  const at=time(now);
  if (!Number.isFinite(at) || !order || order.Status!=="PENDING_ASSIGNMENT") return review("Work order not pending assignment.");
  if (order.ReviewStatus!=="COMPLETED" || !["INTERNAL","PROCUREMENT"].includes(order.ReviewDecision) || order.ReviewDecision!==order.RouteType) return review("Maintenance routing not authorized.");
  if (order.SafetyReviewRequired!==false) return review("Safety review is required or not established.");
  const start=time(order.PlannedStartAt), hours=Number(order.PlannedLaborHours);
  if (!Number.isFinite(start)||start<at||!Number.isFinite(hours)||hours<=0||hours>24) return review("A future start and bounded labor estimate are required.");
  const crew=Number(order.PlannedCrewSize);
  if (!Number.isInteger(crew)||crew<1||crew>8) return review("Explicit crew size (1–8) required.");
  // Conservative full labor estimate per person; no assumed division of work.
  const end=start+hours*3600000;
  if (!readiness || !Number.isFinite(time(order.UpdatedAt)) || time(readiness.WorkOrderUpdatedAt)!==time(order.UpdatedAt) || !(time(readiness.ExpiresAt)>=end) ||
    !nonblank(readiness.EvidenceReference) || !["MaterialsReady","EquipmentReady","AccessReady","AuthorizationReady"].every(k=>readiness[k]===true)) return wait("Verified work readiness is missing, stale or expires before scheduled work.");
  if (order.ExecutionType!=="INTERNAL") {
    if (!["AGENCY","CONTRACTOR","INDIVIDUAL","GROUP"].includes(order.ExecutionType)||order.RouteType!=="PROCUREMENT"||
      !order.ProcurementOutcomeId||order.OutcomeHandoffStatus!=="COMPLETED"||order.OutcomeExecutionType!==order.ExecutionType||
      !nonblank(order.OutcomeParty)||!nonblank(order.OutcomeLeadName)&&!order.OutcomeLeadUserId) return review("External execution lacks a complete authorized procurement outcome.");
    if (!external || external.ProcurementOutcomeId!==order.ProcurementOutcomeId || time(external.WorkOrderUpdatedAt)!==time(order.UpdatedAt)||
      !(time(external.ExpiresAt)>=end) || external.CoordinatorActive!==true || !roles.has(external.CoordinatorRole) ||
      !["EMAIL","DOCUMENT","DIRECT_COORDINATION"].includes(external.DeliveryChannel)||!nonblank(external.EvidenceReference)) return wait("Verified external coordinator or delivery channel is missing.");
    if (order.OutcomeLeadUserId && (order.OutcomeLeadActive!==true || !roles.has(order.OutcomeLeadRole))) return review("Procurement named a registered lead whose access is not verified.");
    if (external.DeliveryChannel==="EMAIL" && !nonblank(order.OutcomeLeadEmail)) return wait("Verified email delivery requires an outcome email address.");
    const result={action:"RECOMMEND_EXTERNAL",party:order.OutcomeParty,leadUserId:order.OutcomeLeadUserId||null,leadName:order.OutcomeLeadName||null,coordinatorUserId:external.CoordinatorUserId,deliveryChannel:external.DeliveryChannel,reason:"Approved outcome and current readiness/coordination records match; delivery has not occurred.",executionAllowed:false};
    if(!hybrid)return result;
    if(hybrid.CurrentRevision!==true||hybrid.VerifierActive!==true||hybrid.ProcurementOutcomeId!==order.ProcurementOutcomeId||time(hybrid.ExpiresAt)<end||!nonblank(hybrid.EvidenceReference))return wait("Verified hybrid internal support plan is stale or incomplete.");
    const internal=recommendDispatch({order:{...order,ExecutionType:"INTERNAL",RouteType:"INTERNAL",ReviewDecision:"INTERNAL",PlannedCrewSize:hybrid.InternalCrewSize},requirements,workers:workers.filter(w=>w.Id!==order.OutcomeLeadUserId),readiness:{...readiness,RequiredDepartment:hybrid.RequiredDepartment},now});
    if(internal.action!=="RECOMMEND_INTERNAL")return internal;
    return {...result,action:"RECOMMEND_HYBRID",internalLeadUserId:internal.leadUserId,crewUserIds:internal.crewUserIds,department:internal.department,reason:"Approved external outcome and verified internal support crew; delivery remains pending."};
  }
  if (order.RouteType==="PROCUREMENT" && (order.OutcomeHandoffStatus!=="COMPLETED" || order.OutcomeExecutionType!=="INTERNAL")) return review("Internal procurement outcome not verified.");
  const required=requirements.filter(r=>r.IsRequired===true||r.IsLeadSkill===true);
  if (!required.length||required.some(r=>!r.SkillId||r.SkillActive!==true||!level(r.MinimumProficiencyLevel))) return review("Required skill IDs and verified minimum proficiency levels are missing.");
  const covers=(w,r)=>w.skills?.some(s=>s.SkillId===r.SkillId && level(s.Proficiency)&&Number(s.Proficiency)>=Number(r.MinimumProficiencyLevel)&&time(s.ExpiresAt)>=end&&s.RevokedAt==null);
  const eligible=workers.filter(w=>w.IsActive===true&&roles.has(w.Role)&&w.Busy===false&&(!nonblank(readiness.RequiredDepartment)||w.DepartmentOrTrade===readiness.RequiredDepartment)&&!(w.leave??[]).some(l=>l.RevokedAt==null&&time(l.LeaveFrom)<end&&time(l.LeaveUntil)>start)&&w.availability?.some(a=>a.RevokedAt==null&&time(a.AvailableFrom)<=start&&time(a.AvailableUntil)>=end)&&required.some(r=>covers(w,r))).sort((a,b)=>Number(a.ActiveCount)-Number(b.ActiveCount)||String(a.Id).localeCompare(String(b.Id)));
  if (eligible.length<crew) return wait("Not enough qualified, available and unassigned workers.");
  // Bounded search; no unbounded combinatorial optimization. Return review if search budget exhausted.
  let attempts=0, exhausted=false;
  const leadRequirements=required.filter(r=>r.IsLeadSkill===true);
  if (!leadRequirements.length) return review("No explicit lead skill requirement.");
  if(crew===1){
    const lead=eligible.find(w=>(order.RouteType!=="PROCUREMENT"||!order.ResponsibleLeadUserId||w.Id===order.ResponsibleLeadUserId)&&required.every(r=>covers(w,r)));
    return lead?{action:"RECOMMEND_INTERNAL",leadUserId:lead.Id,crewUserIds:[lead.Id],department:readiness.RequiredDepartment||null,plannedStartAt:new Date(start).toISOString(),plannedEndAt:new Date(end).toISOString(),reason:"Least-loaded eligible single worker covers all required skills; capacity is not reserved.",executionAllowed:false}:wait("No available worker covers all required skills.");
  }
  for (const lead of eligible.filter(w=>(order.RouteType!=="PROCUREMENT"||!order.ResponsibleLeadUserId||w.Id===order.ResponsibleLeadUserId)&&leadRequirements.every(r=>covers(w,r)))) {
    const rest=eligible.filter(w=>w.Id!==lead.Id);
    function search(selected,index) {
      if (++attempts>10000) {exhausted=true;return null;}
      if (selected.length===crew) return required.every(r=>selected.some(w=>covers(w,r)))?selected:null;
      for(let i=index;i<=rest.length-(crew-selected.length);i++){const result=search([...selected,rest[i]],i+1);if(result||exhausted)return result;}
      return null;
    }
    const selected=search([lead],0);
    if (selected) return {action:"RECOMMEND_INTERNAL",leadUserId:lead.Id,crewUserIds:selected.map(w=>w.Id),department:readiness.RequiredDepartment||null,plannedStartAt:new Date(start).toISOString(),plannedEndAt:new Date(end).toISOString(),reason:"Verified skills and availability cover the proposed crew; capacity is not reserved.",executionAllowed:false};
    if(exhausted)return review("Crew matching search budget exceeded.");
  }
  return wait("No eligible crew covers all required and lead skills.");
}


// Choose the earliest real common availability window, without inventing a
// readiness record or splitting labor between unverified crew members.
// Keep the existing fixed-schedule matcher for manual and external pathways.
export function recommendEarliestInternalDispatch(input) {
  const {order,workers=[],readiness,now=new Date()}=input;
  if(order?.ExecutionType!=="INTERNAL"||!["INTERNAL","PROCUREMENT"].includes(order?.RouteType))return recommendDispatch(input);
  const at=time(now), planned=time(order.PlannedStartAt);
  const hours=Number(order.PlannedLaborHours);
  if(!Number.isFinite(at)||!Number.isFinite(hours)||hours<=0||hours>24)return recommendDispatch(input);
  // Stable minute boundary avoids a different proposed schedule on transactional recheck.
  const earliest=Math.max(Math.ceil(at/60000)*60000+5*60000,Number.isFinite(planned)?planned:0);
  const deadline=time(order.Deadline), expires=time(readiness?.ExpiresAt);
  const latest=Math.min(earliest+30*86400000,Number.isFinite(deadline)?deadline-hours*3600000:Infinity,Number.isFinite(expires)?expires-hours*3600000:Infinity);
  if(latest<earliest)return wait("No schedule fits the verified readiness window and work deadline.");
  const candidates=new Set([earliest]);
  for(const w of workers){
    if(w.Busy!==false)continue;
    for(const a of w.availability??[]){if(a.RevokedAt==null){const t=time(a.AvailableFrom);if(t>=earliest&&t<=latest)candidates.add(t);}}
    for(const l of w.leave??[]){if(l.RevokedAt==null){const t=time(l.LeaveUntil);if(t>=earliest&&t<=latest)candidates.add(t);}}
  }
  const slots=[...candidates].sort((a,b)=>a-b);
  if(slots.length>1000)return review("Availability search exceeds bounded scheduling capacity.");
  let last;
  for(const start of slots){
    const result=recommendDispatch({...input,order:{...order,PlannedStartAt:new Date(start).toISOString()},now});
    if(result.action==="RECOMMEND_INTERNAL"||result.action==="HUMAN_REVIEW")return result;
    last=result;
    if(result.reason.includes("readiness is missing"))return result;
  }
  return last??wait("No qualified available crew fits a permitted schedule.");
}

// Assignment is coordination, not a scheduled repair or safety clearance.
export function recommendInternalLead({order,requirements=[],workers=[],now=new Date()}) {
 const at=time(now);
 if(!Number.isFinite(at)||order?.Status!=="PENDING_ASSIGNMENT"||order.RouteType!=="INTERNAL"||order.ExecutionType!=="INTERNAL"||order.ReviewStatus!=="COMPLETED"||order.ReviewDecision!=="INTERNAL")return review("Authorized pending internal order required.");
 const required=requirements.filter(r=>r.IsRequired===true||r.IsLeadSkill===true);
 if(!required.length||required.some(r=>!r.SkillId||r.SkillActive!==true||!level(r.MinimumProficiencyLevel)))return review("Required skill mapping is incomplete.");
 const eligible=workers.filter(w=>w.IsActive===true&&roles.has(w.Role)&&w.Busy===false&&required.every(r=>w.skills?.some(s=>s.SkillId===r.SkillId&&level(s.Proficiency)&&Number(s.Proficiency)>=Number(r.MinimumProficiencyLevel)&&time(s.ExpiresAt)>at&&s.RevokedAt==null))&&w.availability?.some(a=>{
  const start=Math.max(at,time(a.AvailableFrom)),end=time(a.AvailableUntil);
  return a.RevokedAt==null&&start<end&&!(w.leave??[]).some(l=>l.RevokedAt==null&&time(l.LeaveFrom)<end&&time(l.LeaveUntil)>start);
 })).sort((a,b)=>Number(a.ActiveCount)-Number(b.ActiveCount)||String(a.Id).localeCompare(String(b.Id)));
 const lead=eligible[0];
 return lead?{action:"RECOMMEND_INTERNAL",leadUserId:lead.Id,crewUserIds:[lead.Id],assignmentOnly:true,reason:"Qualified available responsible lead for coordination; physical work is not authorized.",executionAllowed:false}:wait("No qualified available responsible lead.");
}
