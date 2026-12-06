import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {validateCatalog,assessOffline,buildPlan} from "../scripts/run-full-regression.js";
const root=process.cwd(),catalog=JSON.parse(fs.readFileSync(path.join(root,"docs/automation-defect-catalog-draft-v2.json"))),demo=JSON.parse(fs.readFileSync(path.join(root,"docs/automation-demo-replay-cases.json")));
test("catalog structure and synthetic scenario replay",()=>{const r=assessOffline(catalog,demo);assert.equal(r.catalog.count,204);assert.equal(r.catalog.approved,0);assert.equal(r.demoReplay.agreementRate,1);assert.equal(r.demoReplay.independentHistoricalValidation,false);assert.throws(()=>validateCatalog({...catalog,items:[{...catalog.items[0],approved:true}]}));});
test("all live steps off by default; mutations require explicit flags and readiness",()=>{assert.ok(buildPlan({},root,root,root).every(s=>!s.enabled));assert.throws(()=>buildPlan({bootstrapManifest:"demo.json",approveDemoBootstrap:true,scopedManifest:"scoped.json",approveScopedExecution:true},root,root,root));const p=buildPlan({apiEnv:".env",bootstrapManifest:"demo.json",approveDemoBootstrap:true},root,root,root);assert.equal(p.find(s=>s.name==="bootstrap").enabled,true);assert.equal(p.find(s=>s.name==="scoped-autonomous").enabled,false);});
