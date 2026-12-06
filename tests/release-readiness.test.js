import test from "node:test";
import assert from "node:assert/strict";
import {summarizeControl} from "../scripts/verify-release-readiness.js";
const off={Mode:"SHADOW",InternalDispatchEnabled:false,ExternalDispatchEnabled:false,HybridDispatchEnabled:false,RoutingEnabled:false,CompletionEnabled:false};
test("release inventory never describes a missing flag or autonomous mode as off",()=>{
 assert.deepEqual(summarizeControl(off),{mode:"SHADOW",enabledPaths:[],autonomousOff:true});
 assert.equal(summarizeControl({...off,Mode:"AUTONOMOUS"}).autonomousOff,false);
 assert.deepEqual(summarizeControl({...off,RoutingEnabled:true}).enabledPaths,["RoutingEnabled"]);
 assert.throws(()=>summarizeControl({Mode:"SHADOW"}));
});
