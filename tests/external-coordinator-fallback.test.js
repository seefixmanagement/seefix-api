import test from "node:test";
import assert from "node:assert/strict";
import {rankCoordinators} from "../src/services/coordinator-matching.js";
const now=new Date("2026-12-15T04:00:00Z");
const candidate={Id:"staff",FullName:"Staff",Email:"staff@seefix.local",Role:"MAINTENANCE_STAFF",IsActive:true,Busy:false,ActiveCount:0,skills:[],availability:[],leave:[]};
test("manual fallback permits missing catalog skills and shift only with supervisor confirmation at endpoint",()=>{assert.equal(rankCoordinators([candidate],{now}).length,0);assert.equal(rankCoordinators([candidate],{now,manual:true}).length,1);});
test("manual fallback never permits inactive, busy, on-leave or test accounts",()=>{for(const patch of [{IsActive:false},{Busy:true},{leave:[{LeaveFrom:"2026-12-15T00:00:00Z",LeaveUntil:"2026-12-15T08:00:00Z"}]},{Email:"regression-x@seefix.local"}])assert.equal(rankCoordinators([{...candidate,...patch}],{now,manual:true}).length,0);});
