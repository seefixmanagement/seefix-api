import test from "node:test";
import assert from "node:assert/strict";
import {validateVariants,scopeApproved,selectCapability} from "../src/services/automation-reusable-scope.js";
const v={"requiredService":"Inspect hinge","requiredCapability":"Carpentry","scopeOfWork":"Replace approved hinge"},p={"RequiredService":"Hinge repair","RequiredCapability":"Carpentry","ExactScopeOfWork":"Repair approved hinge","ScopeVariants":[{"requiredService":"Inspect hinge","requiredCapability":"Carpentry","scopeOfWork":"Replace approved hinge"}]};
test("reviewed exact variants are reusable, ambiguous matches and scope changes fail closed",()=>{
 assert.equal(scopeApproved(p,v),true);
 assert.equal(scopeApproved(p,{...v,scopeOfWork:"replace all doors"}),false);
 assert.equal(selectCapability([p,{...p}],v),null);
 assert.equal(selectCapability([p],v),p);
 assert.throws(()=>validateVariants([v,v]));
 assert.throws(()=>validateVariants([{...v,scopeOfWork:" "}]));
});
