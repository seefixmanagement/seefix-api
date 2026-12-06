import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluatePolicy } from '../src/services/v3-policy.js';
const cases = [
  [
    "unknown facts",
    "ROUTING",
    {},
    "HUMAN_REVIEW"
  ],
  [
    "pending",
    "ROUTING",
    {
      "assessmentComplete": false
    },
    "WAIT_ASSESSMENT"
  ],
  [
    "no image evidence is not no action",
    "ROUTING",
    {
      "assessmentComplete": true,
      "authenticityPassed": true,
      "safetyReviewRequired": false,
      "duplicateConfirmed": false,
      "noActionVerified": true
    },
    "HUMAN_REVIEW"
  ],
  [
    "internal",
    "ROUTING",
    {
      "assessmentComplete": true,
      "safetyReviewRequired": false,
      "authenticityPassed": true,
      "duplicateConfirmed": false,
      "facilityIssue": true,
      "requestReady": true,
      "procurementRequired": false,
      "internalCapabilityVerified": true
    },
    "INTERNAL"
  ],
  [
    "procurement",
    "ROUTING",
    {
      "assessmentComplete": true,
      "safetyReviewRequired": false,
      "authenticityPassed": true,
      "duplicateConfirmed": false,
      "facilityIssue": true,
      "requestReady": true,
      "procurementRequired": true
    },
    "PROCUREMENT"
  ],
  [
    "critical fallback",
    "ROUTING",
    {
      "assessmentComplete": true,
      "safetyReviewRequired": true,
      "authenticityPassed": true,
      "duplicateConfirmed": false,
      "facilityIssue": true,
      "requestReady": true,
      "procurementRequired": true
    },
    "HUMAN_REVIEW"
  ],
  [
    "duplicate candidate insufficient",
    "ROUTING",
    {
      "assessmentComplete": true,
      "safetyReviewRequired": false,
      "authenticityPassed": true,
      "duplicateConfirmed": true,
      "duplicateTargetActive": true
    },
    "HUMAN_REVIEW"
  ],
  [
    "no worker",
    "DISPATCH",
    {
      "workOrderPending": true,
      "executionKind": "INTERNAL",
      "routeAuthorized": true,
      "availabilityVerified": false
    },
    "WAIT_WORKER"
  ],
  [
    "external unverified coordinator",
    "DISPATCH",
    {
      "workOrderPending": true,
      "executionKind": "EXTERNAL",
      "routeAuthorized": true,
      "outcomeApproved": true,
      "workReady": true,
      "externalPartyVerified": true,
      "leadVerified": true,
      "deliveryChannelVerified": true
    },
    "HUMAN_REVIEW"
  ],
  [
    "external",
    "DISPATCH",
    {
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
    "DISPATCH_EXTERNAL"
  ],
  [
    "hybrid",
    "DISPATCH",
    {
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
    "DISPATCH_HYBRID"
  ],
  [
    "completion missing signoff",
    "COMPLETION",
    {
      "completionSubmitted": true,
      "assessmentComplete": true,
      "authenticityPassed": true,
      "evidenceComplete": true,
      "policyEligible": true,
      "visualResult": "RESOLVED",
      "contradictions": false
    },
    "HUMAN_REVIEW"
  ],
  [
    "completion valid",
    "COMPLETION",
    {
      "completionSubmitted": true,
      "assessmentComplete": true,
      "authenticityPassed": true,
      "evidenceComplete": true,
      "policyEligible": true,
      "technicalSignoffSatisfied": true,
      "visualResult": "RESOLVED",
      "contradictions": false
    },
    "COMPLETE"
  ],
  [
    "workflow wait",
    "WORKFLOW",
    {
      "dependencyPending": true
    },
    "WAIT_DEPENDENCY"
  ],
  [
    "workflow retry",
    "WORKFLOW",
    {
      "dependencyPending": false,
      "transientFailure": true,
      "retryBudgetAvailable": true
    },
    "RETRY_BACKOFF"
  ],
  [
    "conflicting match",
    "DISPATCH",
    {
      "workOrderPending": true,
      "executionKind": "INTERNAL",
      "routeAuthorized": true,
      "availabilityVerified": false,
      "workReady": false
    },
    "HUMAN_REVIEW"
  ]
];
for(const [name,phase,facts,expected] of cases) test(name,()=>{const v=evaluatePolicy(phase,facts);assert.equal(v.action,expected);assert.equal(v.executionAllowed,false);assert.equal(v.mode,'SHADOW');});
