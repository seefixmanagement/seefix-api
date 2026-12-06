import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import {buildAcceptancePlan} from "../scripts/run-release-acceptance.js";
const input={apiEnv:"local.env",databaseTarget:"db.example.invalid/seefix",providerEnv:"detector.env",detectorManifest:"detector.json",historicalManifest:"history.json",assessmentManifest:"images.json",rustRepo:"rust",repeats:3,approvedImageTransfer:true,controlledBenchmarkSession:true};
test("one-pass plan collects evidence and never invokes deployment, mutation or activation",()=>{
 const folder=path.resolve("fixture"),out=path.join(folder,"out"),steps=buildAcceptancePlan(input,folder,out,folder);
 assert.deepEqual(steps.map(s=>s.name),["readiness","detector","historical","ollama"]);
 assert.equal(steps[0].args[0],"scripts/verify-release-readiness.js");
 assert.equal(steps[1].args.at(-1),"--approved-image-transfer");
 assert.equal(steps[2].stdout,path.join(out,"historical.json"));
 assert.equal(steps[3].cwd,path.join(folder,"rust"));
 assert.equal(steps[3].args.at(-1),"3");
});
test("collection refuses implicit transfer approval or uncontrolled benchmark",()=>{
 assert.throws(()=>buildAcceptancePlan({...input,approvedImageTransfer:false},".","out"));
 assert.throws(()=>buildAcceptancePlan({...input,controlledBenchmarkSession:false},".","out"));
 assert.throws(()=>buildAcceptancePlan({...input,repeats:0},".","out"));
});
