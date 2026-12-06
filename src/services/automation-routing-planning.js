// Advisory planning only. Never use routeCandidate to authorize a business mutation.
export function buildRoutingPlan({facilityIssue,requestReady,knownLocation,certaintyHigh,safetyReviewRequired,authenticityPassed,matrixActive,matchedRoute,scopeVerified,independentDisposition,potentialDuplicate}){
 const blockers=[];
 if(!facilityIssue)blockers.push("FACILITY_SCOPE_UNCONFIRMED");
 if(!requestReady)blockers.push("DRAFT_PENDING");
 if(!knownLocation)blockers.push("LOCATION_UNKNOWN");
 if(!certaintyHigh)blockers.push("ASSESSMENT_UNCERTAIN");
 if(safetyReviewRequired)blockers.push("SAFETY_REVIEW_REQUIRED");
 if(!authenticityPassed)blockers.push("SERVER_SCREENING_INCOMPLETE");
 if(!matrixActive)blockers.push("POLICY_APPROVAL_MISSING");
 else if(!matchedRoute)blockers.push("CAPABILITY_POLICY_UNMATCHED");
 else if(!scopeVerified)blockers.push("SCOPE_UNVERIFIED");
 if(independentDisposition||potentialDuplicate)blockers.push("INCIDENT_DISPOSITION_REVIEW");
 const routeCandidate=facilityIssue&&requestReady&&knownLocation&&certaintyHigh&&matrixActive&&scopeVerified&&!independentDisposition&&!potentialDuplicate&&["INTERNAL","PROCUREMENT"].includes(matchedRoute)?matchedRoute:null;
 const nextAction=safetyReviewRequired?"PROMPT_QUALIFIED_SAFETY_REVIEW":!facilityIssue?"REVIEW_FACILITY_SCOPE":!authenticityPassed?"VERIFY_IMAGE_EVIDENCE":!requestReady?"WAIT_MAINTENANCE_DRAFT":independentDisposition||potentialDuplicate?"REVIEW_INCIDENT_DISPOSITION":!routeCandidate?"VERIFY_CAPABILITY_AND_SCOPE":"ASSESS_POLICY_EXECUTION_ELIGIBILITY";
 return {routeCandidate,nextAction,blockingReasons:blockers,executionAuthorized:false};
}

export function planningReason(proposal){
 const p=proposal.planning;
 return p?proposal.reason+" | Advisory route: "+(p.routeCandidate??"UNDETERMINED")+"; next: "+p.nextAction+"; gates: "+(p.blockingReasons.join(", ")||"none at planning stage"):proposal.reason;
}
