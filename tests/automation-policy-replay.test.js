import test from "node:test";
import assert from "node:assert/strict";
import {replayCases} from "../scripts/automation-policy-replay.js";
test("agreement separates labeled, unlabeled and mismatched decisions",()=>{
 const r=replayCases([
  {name:"pending",phase:"ROUTING",facts:{assessmentComplete:false},expectedAction:"WAIT_ASSESSMENT"},
  {name:"unsafe",phase:"ROUTING",facts:{assessmentComplete:true},expectedAction:"INTERNAL"},
  {name:"unknown",phase:"COMPLETION",facts:{}}
 ]);
 assert.equal(r.count,3);assert.equal(r.labeled,2);assert.equal(r.agreements,1);assert.equal(r.disagreements,1);
 assert.equal(r.agreementRate,0.5);assert.equal(r.unlabeled,1);
 assert.deepEqual(r.byPhase.ROUTING,{labeled:2,agreed:1});
 assert.equal(r.results[1].action,"HUMAN_REVIEW");
 assert.ok(r.results.every(x=>x.executionAllowed===false));
});
test("unlabeled data never claims agreement; duplicate names rejected",()=>{
 assert.equal(replayCases([{name:"x",phase:"WORKFLOW",facts:{}}]).agreementRate,null);
 assert.throws(()=>replayCases([{name:"x",phase:"WORKFLOW",facts:{}},{name:"x",phase:"WORKFLOW",facts:{}}]),/Unique/);
 assert.throws(()=>replayCases([{name:"x",phase:"WORKFLOW",facts:{},expectedAction:42}]),/expectedAction/);
});
