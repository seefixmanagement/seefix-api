import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { evaluatePolicy, POLICY } from '../src/services/automation-policy.js';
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

test('database seed is identical to versioned policy', () => {
  const sql = readFileSync(new URL('../db/migrations/2026-12-06-automation-shadow-policy.sql', import.meta.url), 'utf8');
  const match = sql.match(/\$rules\$([\s\S]*?)\$rules\$/);
  assert.ok(match);
  assert.deepEqual(JSON.parse(match[1]), POLICY.rules);
  assert.ok(sql.includes(POLICY.version));
});
const additional = [
 ['confirmed duplicate','ROUTING',{assessmentComplete:true,safetyReviewRequired:false,authenticityPassed:true,duplicateConfirmed:true,duplicateTargetActive:true,duplicateSameIncident:true},'DUPLICATE'],
 ['verified no action','ROUTING',{assessmentComplete:true,safetyReviewRequired:false,authenticityPassed:true,duplicateConfirmed:false,noActionVerified:true,hiddenHazardExcluded:true},'NO_ACTION'],
 ['internal eligible crew','DISPATCH',{workOrderPending:true,executionKind:'INTERNAL',routeAuthorized:true,workReady:true,qualificationVerified:true,availabilityVerified:true,capacityReserved:true,leadVerified:true},'DISPATCH_INTERNAL'],
 ['routine rework','COMPLETION',{completionSubmitted:true,assessmentComplete:true,authenticityPassed:true,evidenceComplete:true,policyEligible:true,technicalSignoffSatisfied:true,visualResult:'DEFECT_REMAINS',contradictions:false},'REWORK'],
 ['authenticity failure','COMPLETION',{completionSubmitted:true,authenticityPassed:false},'REVIEW_EVIDENCE'],
 ['ready workflow','WORKFLOW',{dependencyPending:false,transientFailure:false,jobReady:true},'CLAIM_ELIGIBLE'],
 ['strings cannot impersonate booleans','ROUTING',{assessmentComplete:'false'},'HUMAN_REVIEW'],
 ['null does not satisfy a false predicate','DISPATCH',{workOrderPending:true,routeAuthorized:true,workReady:null},'HUMAN_REVIEW']
];
for (const [name,phase,facts,expected] of additional) test(name,()=> {
  const v = evaluatePolicy(phase,facts);
  assert.equal(v.action,expected);
  assert.equal(v.executionAllowed,false);
});
test('unknown phase and non-object facts rejected', () => {
  assert.throws(()=>evaluatePolicy('INVALID',{}),TypeError);
  assert.throws(()=>evaluatePolicy('ROUTING',null),TypeError);
});
