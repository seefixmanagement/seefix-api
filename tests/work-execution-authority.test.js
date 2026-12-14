import test from "node:test";
import assert from "node:assert/strict";
import { executionAuthority } from "../src/services/work-execution-authority.js";
const user=(id,role="WORKER")=>({id,role});
test("internal work start is restricted to the designated lead",()=>{
 const order={RouteType:"INTERNAL",ExecutionType:"INTERNAL",ResponsibleLeadUserId:"lead"};
 assert.equal(executionAuthority(order,user("lead")).allowed,true);
 for(const role of ["ADMIN","MAINTENANCE_SUPERVISOR","MAINTENANCE_STAFF","WORKER"])assert.equal(executionAuthority(order,user("other",role)).allowed,false);
 assert.equal(executionAuthority({...order,ResponsibleLeadUserId:null},user("")).allowed,false);
});
test("external provider need not have an account; only current coordinator records work",()=>{
 const order={RouteType:"PROCUREMENT",ExecutionType:"CONTRACTOR",ResponsibleLeadUserId:null,ResponsibleLeadName:"External provider"};
 const external={CoordinatorUserId:"coord",Status:"ACKNOWLEDGED"};
 assert.equal(executionAuthority(order,user("coord","MAINTENANCE_SUPERVISOR"),external).allowed,true);
 assert.equal(executionAuthority(order,user("admin","ADMIN"),external).allowed,false);
 assert.equal(executionAuthority(order,user("coord","MAINTENANCE_SUPERVISOR"),null).allowed,false);
 assert.equal(executionAuthority({...order,ResponsibleLeadUserId:"external"},user("external"),external).allowed,false);
});
test("procurement materials supplied for internal execution use the assigned internal lead",()=>{
 const order={RouteType:"PROCUREMENT",ExecutionType:"INTERNAL",ResponsibleLeadUserId:"lead"};
 assert.equal(executionAuthority(order,user("lead")).allowed,true);
 assert.equal(executionAuthority(order,user("other","ADMIN")).allowed,false);
});
