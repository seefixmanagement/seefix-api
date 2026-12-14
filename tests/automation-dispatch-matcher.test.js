import test from "node:test";
import assert from "node:assert/strict";
import { validAdministrativeClearance } from "../src/services/administrative-internal-readiness.js";
import { recommendDispatch } from "../src/services/automation-dispatch-matcher.js";

const now="2027-01-01T00:00:00Z", start="2027-01-01T01:00:00Z", end="2027-01-01T05:00:00Z";
const order={Status:"PENDING_ASSIGNMENT",ReviewStatus:"COMPLETED",ReviewDecision:"INTERNAL",RouteType:"INTERNAL",ExecutionType:"INTERNAL",SafetyReviewRequired:false,PlannedStartAt:start,PlannedLaborHours:2,PlannedCrewSize:1,UpdatedAt:now};
const readiness={WorkOrderUpdatedAt:now,MaterialsReady:true,EquipmentReady:true,AccessReady:true,AuthorizationReady:true,ExpiresAt:end,EvidenceReference:"fixture"};
const req=(id,lead=false)=>({SkillId:id,SkillActive:true,MinimumProficiencyLevel:3,IsRequired:true,IsLeadSkill:lead});
const worker=(Id,ids,overrides={})=>({Id,Role:"WORKER",IsActive:true,Busy:false,ActiveCount:0,skills:ids.map(SkillId=>({SkillId,Proficiency:3,ExpiresAt:end,RevokedAt:null})),availability:[{AvailableFrom:now,AvailableUntil:end,RevokedAt:null}],...overrides});
const base={order,readiness,now,requirements:[req("electrical",true)],workers:[worker("b",["electrical"]),worker("a",["electrical"])]};
const check=(input,action)=>{const v=recommendDispatch({...base,...input});assert.equal(v.action,action,v.reason);assert.equal(v.executionAllowed,false);return v;};
test("deterministic qualified lead",()=>assert.equal(check({},"RECOMMEND_INTERNAL").leadUserId,"a"));
test("availability alone is insufficient",()=>check({workers:[worker("a",["plumbing"])]},"WAIT_DEPENDENCY"));
test("busy workers cannot be recommended",()=>check({workers:[worker("a",["electrical"],{Busy:true})]},"WAIT_DEPENDENCY"));
test("crew must cover all skills, including lead requirements",()=>assert.deepEqual(check({order:{...order,PlannedCrewSize:2},requirements:[req("electrical",true),req("plumbing")],workers:[worker("a",["electrical"]),worker("b",["plumbing"])]},"RECOMMEND_INTERNAL").crewUserIds,["a","b"]));
test("crew size is explicit",()=>check({order:{...order,PlannedCrewSize:null}},"HUMAN_REVIEW"));
test("missing lead skill fails closed",()=>check({requirements:[req("electrical")]},"HUMAN_REVIEW"));
test("missing skill ID fails closed",()=>check({requirements:[req(null,true)]},"HUMAN_REVIEW"));
test("expired qualifications excluded",()=>check({workers:[worker("a",["electrical"],{skills:[{SkillId:"electrical",Proficiency:3,ExpiresAt:start}]})]},"WAIT_DEPENDENCY"));
test("readiness bound to order revision",()=>check({readiness:{...readiness,WorkOrderUpdatedAt:start}},"WAIT_DEPENDENCY"));
test("invalid expiry fails closed",()=>check({readiness:{...readiness,ExpiresAt:null}},"WAIT_DEPENDENCY"));
test("safety uncertainty blocks recommendation",()=>check({order:{...order,SafetyReviewRequired:null}},"HUMAN_REVIEW"));
test("no materials ready",()=>check({readiness:{...readiness,MaterialsReady:false}},"WAIT_DEPENDENCY"));
const externalOrder={...order,ReviewDecision:"PROCUREMENT",RouteType:"PROCUREMENT",ExecutionType:"CONTRACTOR",ProcurementOutcomeId:"outcome",OutcomeHandoffStatus:"COMPLETED",OutcomeExecutionType:"CONTRACTOR",OutcomeParty:"Fixture contractor",OutcomeLeadName:"Fixture external lead",OutcomeLeadEmail:"fixture@example.invalid"};
const external={ProcurementOutcomeId:"outcome",WorkOrderUpdatedAt:now,ExpiresAt:end,CoordinatorActive:true,CoordinatorRole:"MAINTENANCE_STAFF",CoordinatorUserId:"coord",DeliveryChannel:"EMAIL",EvidenceReference:"fixture"};
test("name-only external party from approved outcome",()=>{const v=check({order:externalOrder,external},"RECOMMEND_EXTERNAL");assert.equal(v.party,"Fixture contractor");assert.equal(v.leadUserId,null);assert.equal(v.coordinatorUserId,"coord");});
test("external cannot invent a coordinator",()=>check({order:externalOrder,external:null},"WAIT_DEPENDENCY"));
test("external incomplete outcome blocked",()=>check({order:{...externalOrder,OutcomeHandoffStatus:"OPEN"},external},"HUMAN_REVIEW"));
test("external registered lead and coordinator remain distinct",()=>{const r=check({order:{...externalOrder,OutcomeLeadUserId:"other",OutcomeLeadRole:"WORKER",OutcomeLeadActive:true},external},"RECOMMEND_EXTERNAL");assert.equal(r.leadUserId,"other");assert.equal(r.coordinatorUserId,"coord");});
test("unsupported hybrid does not silently map to external",()=>check({order:{...externalOrder,ExecutionType:"HYBRID"},external},"HUMAN_REVIEW"));

test("administrative internal scope requires independent current site clearance",()=>{
 const scoped={...order,Instructions:"Verified scope fixture",UpdatedAt:new Date("2027-01-01T00:00:00.123Z")};
 const ready={...readiness,WorkOrderUpdatedAt:new Date("2027-01-01T00:00:00.123Z"),VerifiedScopeOfWork:scoped.Instructions,SafetyClearanceReference:"Qualified site authorization fixture"};
 assert.equal(validAdministrativeClearance(scoped,ready,now),true);
 for(const patch of [{SafetyClearanceReference:null},{SafetyClearanceReference:"SIMULATED clearance"},{VerifiedScopeOfWork:"Different scope"},{AccessReady:false},{AuthorizationReady:false},{ExpiresAt:now},{WorkOrderUpdatedAt:new Date("2027-01-01T00:00:00.124Z")}])assert.equal(validAdministrativeClearance(scoped,{...ready,...patch},now),false);
});
test("one qualified lead covering structural and electrical trades is eligible when readiness is verified",()=>{
 assert.equal(check({requirements:[req("structural",true),req("electrical",true)],workers:[worker("a",["structural","electrical"])]},"RECOMMEND_INTERNAL").leadUserId,"a");
});
