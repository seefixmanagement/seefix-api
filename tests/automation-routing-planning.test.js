import test from "node:test";
import assert from "node:assert/strict";
import {buildRoutingPlan,planningReason} from "../src/services/automation-routing-planning.js";
const base={facilityIssue:true,requestReady:true,knownLocation:true,certaintyHigh:true,safetyReviewRequired:false,authenticityPassed:true,matrixActive:true,matchedRoute:"INTERNAL",scopeVerified:true};
test("routing advice is independent from authority and works for hazardous reports",()=>{
 const p=buildRoutingPlan({...base,matchedRoute:"PROCUREMENT",safetyReviewRequired:true});
 assert.equal(p.routeCandidate,"PROCUREMENT");assert.equal(p.nextAction,"PROMPT_QUALIFIED_SAFETY_REVIEW");
 assert.equal(p.executionAuthorized,false);assert.ok(p.blockingReasons.includes("SAFETY_REVIEW_REQUIRED"));
 assert.match(planningReason({reason:"Review",planning:p}),/Advisory route: PROCUREMENT/);
});
test("missing matrix, scope or possible duplicate never invents an institutional route",()=>{
 for(const patch of [{matrixActive:false},{scopeVerified:false},{potentialDuplicate:true},{independentDisposition:true},{requestReady:false},{knownLocation:false},{certaintyHigh:false},{facilityIssue:false},{matchedRoute:"EXTERNAL"}]){
  const p=buildRoutingPlan({...base,...patch});assert.equal(p.routeCandidate,null);assert.equal(p.executionAuthorized,false);
 }
});
test("missing screening never implies execution permission",()=>{
 const p=buildRoutingPlan({...base,authenticityPassed:false});
 assert.equal(p.routeCandidate,"INTERNAL");assert.equal(p.nextAction,"VERIFY_IMAGE_EVIDENCE");assert.equal(p.executionAuthorized,false);
});
