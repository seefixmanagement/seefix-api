import test from "node:test";
import assert from "node:assert/strict";
import {recommendInternalLead} from "../src/services/automation-dispatch-matcher.js";
const now=new Date("2026-12-15T00:00:00Z"), order={Status:"PENDING_ASSIGNMENT",RouteType:"INTERNAL",ExecutionType:"INTERNAL",ReviewStatus:"COMPLETED",ReviewDecision:"INTERNAL",SafetyReviewRequired:true};
const requirements=[{SkillId:"s",IsRequired:true,SkillActive:true,MinimumProficiencyLevel:2}];
const worker={Id:"u",Role:"WORKER",IsActive:true,Busy:false,ActiveCount:0,skills:[{SkillId:"s",Proficiency:2,ExpiresAt:"2027-01-01"}],availability:[{AvailableFrom:"2026-12-15T01:00:00Z",AvailableUntil:"2026-12-15T09:00:00Z"}]};
test("assign lead without readiness or repair plan",()=>{const r=recommendInternalLead({order,requirements,workers:[worker],now});assert.equal(r.leadUserId,"u");assert.equal(r.assignmentOnly,true);assert.equal(r.executionAllowed,false);assert.equal(r.plannedStartAt,undefined);});
test("reject busy, unqualified or unauthorized assignment",()=>{for(const w of [{...worker,Busy:true},{...worker,skills:[]}])assert.equal(recommendInternalLead({order,requirements,workers:[w],now}).action,"WAIT_DEPENDENCY");assert.equal(recommendInternalLead({order:{...order,ReviewStatus:"PENDING"},requirements,workers:[worker],now}).action,"HUMAN_REVIEW");});

import {assertAdministrativeStartClearance} from "../src/services/administrative-internal-readiness.js";
test("direct internal start never requires a readiness lookup",async()=>{
 const db={query:async()=>{throw Error("Unexpected readiness lookup");}};
 await assertAdministrativeStartClearance(db,"wo",{order:{Id:"wo",RouteType:"INTERNAL",ExecutionType:"INTERNAL",Status:"ASSIGNED",PlannedStartAt:null,PlannedLaborHours:null,PlannedCrewSize:null}});
});
