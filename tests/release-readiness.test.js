import test from "node:test";
import assert from "node:assert/strict";
import {legacyAutomationObjects} from "../scripts/rename-automation-schema.js";
import {collectObservedEvidence,summarizeControl} from "../scripts/verify-release-readiness.js";
const off={Mode:"SHADOW",InternalDispatchEnabled:false,ExternalDispatchEnabled:false,HybridDispatchEnabled:false,RoutingEnabled:false,CompletionEnabled:false};
test("release inventory never describes a missing flag or autonomous mode as off",()=>{
 assert.deepEqual(summarizeControl(off),{mode:"SHADOW",enabledPaths:[],autonomousOff:true});
 assert.equal(summarizeControl({...off,Mode:"AUTONOMOUS"}).autonomousOff,false);
 assert.deepEqual(summarizeControl({...off,RoutingEnabled:true}).enabledPaths,["RoutingEnabled"]);
 assert.throws(()=>summarizeControl({Mode:"SHADOW"}));
});


test("legacy schema inventory serializes queries on the same client",async()=>{
 let active=false,calls=0;
 const c={async query(){
  assert.equal(active,false,"overlapping pg.Client queries");
  active=true;calls++;
  await new Promise(resolve=>setImmediate(resolve));
  active=false;
  return {rows:[]};
 }};
 assert.deepEqual(await legacyAutomationObjects(c),[]);
 assert.equal(calls,4);
});

test("historical evidence is read-only, aggregate, and not release certification",async()=>{
 const calls=[];const c={async query(sql){calls.push(sql);return {rows:[{}]};}};
 const v=await collectObservedEvidence(c);
 assert.equal(calls.length,4);assert.ok(calls.every(sql=>/^(SELECT|WITH)\b/.test(sql.trim())));
 assert.equal(v.independentAccuracyVerified,false);assert.equal(v.controlledPerformanceVerified,false);assert.equal(v.autonomousLifecycleVerified,false);
 assert.ok(calls.some(sql=>sql.includes('"ReviewedBy" IS NOT NULL')));
 assert.ok(calls.some(sql=>sql.includes('"AiPromptVersion"')));
});
