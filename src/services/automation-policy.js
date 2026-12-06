// Automation draft policy evaluator. No business mutations; facts must come from trusted adapters.
export const POLICY = {
  "version": "uclm-maintenance-draft-1",
  "status": "DRAFT_UNVALIDATED",
  "rules": [
    {
      "id": "RT-000",
      "phase": "ROUTING",
      "when": {
        "assessmentComplete": false
      },
      "action": "WAIT_ASSESSMENT",
      "reason": "Assessment is incomplete."
    },
    {
      "id": "RT-001",
      "phase": "ROUTING",
      "when": {
        "assessmentComplete": true,
        "safetyReviewRequired": false,
        "authenticityPassed": true,
        "duplicateConfirmed": true,
        "duplicateTargetActive": true,
        "duplicateSameIncident": true
      },
      "action": "DUPLICATE",
      "reason": "Independently confirmed active incident; do not discard new risk evidence."
    },
    {
      "id": "RT-002",
      "phase": "ROUTING",
      "when": {
        "assessmentComplete": true,
        "safetyReviewRequired": false,
        "authenticityPassed": true,
        "duplicateConfirmed": false,
        "noActionVerified": true,
        "hiddenHazardExcluded": true
      },
      "action": "NO_ACTION",
      "reason": "Independent evidence supports no intervention."
    },
    {
      "id": "RT-003",
      "phase": "ROUTING",
      "when": {
        "assessmentComplete": true,
        "safetyReviewRequired": false,
        "authenticityPassed": true,
        "duplicateConfirmed": false,
        "facilityIssue": true,
        "requestReady": true,
        "procurementRequired": true
      },
      "action": "PROCUREMENT",
      "reason": "Approved policy requires procurement of materials or services."
    },
    {
      "id": "RT-004",
      "phase": "ROUTING",
      "when": {
        "assessmentComplete": true,
        "safetyReviewRequired": false,
        "authenticityPassed": true,
        "duplicateConfirmed": false,
        "facilityIssue": true,
        "requestReady": true,
        "procurementRequired": false,
        "internalCapabilityVerified": true
      },
      "action": "INTERNAL",
      "reason": "Approved internal scope and capability; worker availability is a separate dispatch gate."
    },
    {
      "id": "DP-001",
      "phase": "DISPATCH",
      "when": {
        "workOrderPending": true,
        "executionKind": "INTERNAL",
        "routeAuthorized": true,
        "workReady": true,
        "qualificationVerified": true,
        "availabilityVerified": true,
        "capacityReserved": true,
        "leadVerified": true
      },
      "action": "DISPATCH_INTERNAL",
      "reason": "Internal individual or crew has verified readiness and reserved capacity."
    },
    {
      "id": "DP-002",
      "phase": "DISPATCH",
      "when": {
        "workOrderPending": true,
        "executionKind": "INTERNAL",
        "routeAuthorized": true,
        "availabilityVerified": false
      },
      "action": "WAIT_WORKER",
      "reason": "No eligible available worker; remain queued."
    },
    {
      "id": "DP-003",
      "phase": "DISPATCH",
      "when": {
        "workOrderPending": true,
        "executionKind": "EXTERNAL",
        "routeAuthorized": true,
        "outcomeApproved": true,
        "workReady": true,
        "externalPartyVerified": true,
        "leadVerified": true,
        "systemOperatorVerified": true,
        "deliveryChannelVerified": true
      },
      "action": "DISPATCH_EXTERNAL",
      "reason": "Use the approved Procurement outcome, not an AI-selected provider."
    },
    {
      "id": "DP-004",
      "phase": "DISPATCH",
      "when": {
        "workOrderPending": true,
        "executionKind": "HYBRID",
        "routeAuthorized": true,
        "outcomeApproved": true,
        "workReady": true,
        "externalPartyVerified": true,
        "qualificationVerified": true,
        "availabilityVerified": true,
        "capacityReserved": true,
        "leadVerified": true,
        "systemOperatorVerified": true,
        "deliveryChannelVerified": true
      },
      "action": "DISPATCH_HYBRID",
      "reason": "Approved external party and reserved qualified internal crew."
    },
    {
      "id": "DP-005",
      "phase": "DISPATCH",
      "when": {
        "workOrderPending": true,
        "routeAuthorized": true,
        "workReady": false
      },
      "action": "WAIT_READINESS",
      "reason": "Material, access or authorization dependency remains."
    },
    {
      "id": "CP-001",
      "phase": "COMPLETION",
      "when": {
        "completionSubmitted": true,
        "assessmentComplete": true,
        "authenticityPassed": true,
        "evidenceComplete": true,
        "policyEligible": true,
        "technicalSignoffSatisfied": true,
        "visualResult": "RESOLVED",
        "contradictions": false
      },
      "action": "COMPLETE",
      "reason": "All completion policy gates and required verification are satisfied."
    },
    {
      "id": "CP-002",
      "phase": "COMPLETION",
      "when": {
        "completionSubmitted": true,
        "assessmentComplete": true,
        "authenticityPassed": true,
        "evidenceComplete": true,
        "policyEligible": true,
        "technicalSignoffSatisfied": true,
        "visualResult": "DEFECT_REMAINS",
        "contradictions": false
      },
      "action": "REWORK",
      "reason": "Verified routine evidence supports rework."
    },
    {
      "id": "CP-003",
      "phase": "COMPLETION",
      "when": {
        "completionSubmitted": true,
        "authenticityPassed": false
      },
      "action": "REVIEW_EVIDENCE",
      "reason": "Evidence screening has not passed."
    },
    {
      "id": "WF-001",
      "phase": "WORKFLOW",
      "when": {
        "dependencyPending": true
      },
      "action": "WAIT_DEPENDENCY",
      "reason": "Do not block or repeatedly claim this item."
    },
    {
      "id": "WF-002",
      "phase": "WORKFLOW",
      "when": {
        "dependencyPending": false,
        "transientFailure": true,
        "retryBudgetAvailable": true
      },
      "action": "RETRY_BACKOFF",
      "reason": "Retry a transient failure after bounded backoff."
    },
    {
      "id": "WF-003",
      "phase": "WORKFLOW",
      "when": {
        "dependencyPending": false,
        "transientFailure": false,
        "jobReady": true
      },
      "action": "CLAIM_ELIGIBLE",
      "reason": "Claim the highest priority eligible task; execute with a fenced transaction."
    }
  ]
};
export function evaluatePolicy(phase, facts, policy = POLICY) {
  const allowed = ["ROUTING","DISPATCH","COMPLETION","WORKFLOW"];
  if (!allowed.includes(phase)) throw new TypeError("Unknown policy phase");
  if (!facts || typeof facts !== "object" || Array.isArray(facts)) throw new TypeError("Facts must be an object");
  const candidates = policy.rules.filter(r => r.phase === phase && Object.entries(r.when).every(([key,value]) => Object.hasOwn(facts,key) && facts[key] === value));
  const actions = [...new Set(candidates.map(r => r.action))];
  const rule = actions.length === 1 ? candidates[0] : null;
  return {phase, policyVersion:policy.version, policyStatus:policy.status, mode:"SHADOW", action:rule?.action ?? "HUMAN_REVIEW", ruleIds:candidates.map(r=>r.id), reason:rule?.reason ?? (actions.length>1?"Conflicting policy matches.":"No complete policy match; missing or uncertain facts require review."), executionAllowed:false};
}
