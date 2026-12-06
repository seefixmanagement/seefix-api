import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {validateDetectorManifest,summarizeDetector,benchmarkDetector} from "../scripts/detector-acceptance.js";
const fixture={id:"reviewed-fixture",image:"photo.jpg",expectedStatus:"PASS",approvedForTransfer:true};
test("detector benchmark distinguishes false passes, denied genuine and outage",()=>{
 const r=summarizeDetector([{expectedStatus:"PASS",status:"UNAVAILABLE",latencyMs:20},{expectedStatus:"SUSPECTED_SYNTHETIC",status:"PASS",latencyMs:50},{expectedStatus:"PASS",status:"PASS",latencyMs:10}]);
 assert.equal(r.correct,1);assert.equal(r.falsePass,1);assert.equal(r.deniedGenuine,1);assert.equal(r.unavailable,1);assert.equal(r.p95Ms,50);
});
test("manifest refuses unapproved or duplicate cases",()=>{
 assert.throws(()=>validateDetectorManifest([{...fixture,approvedForTransfer:false}]));
 assert.throws(()=>validateDetectorManifest([fixture,fixture]));
 assert.throws(()=>validateDetectorManifest([{...fixture,expectedStatus:"UNAVAILABLE"}]));
});
test("all local files are checked before external transfer",async()=>{
 const root=await fs.mkdtemp(path.join(os.tmpdir(),"seefix-detector-"));
 try{
  await fs.writeFile(path.join(root,"photo.jpg"),Buffer.from([255,216,255,217]));
  let called=0;
  const detect=async()=>{called++;return {status:"PASS",score:.1,version:"fixture"};};
  await assert.rejects(benchmarkDetector({cases:[fixture,{...fixture,id:"bad",image:"missing.jpg"}],folder:root,settings:{version:"fixture"},detect}));
  assert.equal(called,0);
  const r=await benchmarkDetector({cases:[fixture],folder:root,settings:{version:"fixture"},detect});
  assert.equal(r.correct,1);assert.equal(called,1);assert.equal(r.providerVersion,"fixture");
 }finally{await fs.rm(root,{recursive:true,force:true});}
});
