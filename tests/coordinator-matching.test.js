import test from "node:test";
import assert from "node:assert/strict";
import {rankCoordinators,REQUIRED_COORDINATION_SKILLS} from "../src/services/coordinator-matching.js";
const now=new Date("2026-12-15T04:00:00Z"),past="2026-12-15T00:00:00Z",future="2026-12-15T08:00:00Z";
const skill=(Code,extra={})=>({Code,Proficiency:3,ExpiresAt:future,RevokedAt:null,EvidenceReference:"Verified fixture",...extra});
const user=(Id,extra={})=>({Id,FullName:Id,Email:Id+"@example.invalid",Role:"MAINTENANCE_STAFF",IsActive:true,Busy:false,ActiveCount:0,skills:REQUIRED_COORDINATION_SKILLS.map(c=>skill(c)),availability:[{AvailableFrom:past,AvailableUntil:future}],leave:[],...extra});
const rank=(users,options={})=>rankCoordinators(users,{now,...options}).map(x=>x.id);
test("both core coordination skills must be current and verified",()=>{
 const [a,b]=REQUIRED_COORDINATION_SKILLS;
 for(const q of [[skill(a)],[skill(a),skill(b,{Proficiency:1})],[skill(a),skill(b,{RevokedAt:past})],[skill(a),skill(b,{ExpiresAt:now})],[skill(a),skill(b,{EvidenceReference:"DEMO ONLY"})],[skill(a),skill(b,{EvidenceReference:""})]])assert.deepEqual(rank([user("bad",{skills:q})]),[]);
 assert.deepEqual(rank([user("good")]),["good"]);
});
test("requires active account, shift and no conflicting repair or leave",()=>{
 for(const patch of [{IsActive:false},{Role:"ADMIN"},{Busy:true},{Busy:undefined},{availability:[]},{availability:[{AvailableFrom:future,AvailableUntil:"2026-12-16"}]},{leave:[{LeaveFrom:past,LeaveUntil:future}]},{Email:"regression-fixture@seefix.local"}])assert.deepEqual(rank([user("bad",patch)]),[]);
 assert.deepEqual(rank([user("worker",{Role:"WORKER"}),user("supervisor",{Role:"MAINTENANCE_SUPERVISOR"}),user("staff")]),["staff","worker","supervisor"]);
});
test("prioritize low load then additional skills, respect designated and excluded users",()=>{
 const staff=user("staff"),busy=user("busy",{ActiveCount:1}),extra=user("extra",{skills:[...staff.skills,skill("COORD_CONTRACTOR_MANAGEMENT")]});
 assert.deepEqual(rank([staff,busy,extra]),["extra","staff","busy"]);
 assert.deepEqual(rank([staff,busy,extra],{preferredId:"busy"}),["busy"]);
 assert.deepEqual(rank([staff,busy,extra],{preferredId:"busy",excludedIds:["busy"]}),[]);
 assert.deepEqual(rank([staff,extra],{excludedIds:["extra"]}),["staff"]);
});
