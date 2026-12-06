// Actual Rust process + production API client, with intentionally unavailable DB
// and a local Ollama tag fixture. Never uses live credentials or external models.
import assert from "node:assert/strict";
import {spawn} from "node:child_process";
import {createServer} from "node:http";
import {once} from "node:events";
import {setTimeout as delay} from "node:timers/promises";
import {resolve} from "node:path";
const key="release-contract-fixture-only";
const model="release-fixture-model";
const listener=createServer((req,res)=>{
 if(req.url==="/api/tags"){
  res.writeHead(200,{"Content-Type":"application/json"});
  res.end(JSON.stringify({models:[{name:model}]}));
 }else{res.writeHead(404);res.end();}
});
listener.listen(0,"127.0.0.1");
await once(listener,"listening");
const reservation=createServer();
reservation.listen(0,"127.0.0.1");
await once(reservation,"listening");
const port=reservation.address().port;
await new Promise((ok,fail)=>reservation.close(e=>e?fail(e):ok()));
const base="http://127.0.0.1:"+port;
const agent=spawn(resolve(process.argv[2]??".ci-rust/target/debug/seefix-agents-rust"),[],{
 env:{...process.env,SEEFIX_RUST_DEVELOPMENT_ONLY:"1",SEEFIX_REQUIRE_API_KEY:"true",SEEFIX_AGENT_API_KEY:key,
 SEEFIX_RUST_PORT:String(port),DATABASE_URL:"postgresql://127.0.0.1:1/seefix_test?sslmode=disable",
 SEEFIX_DATABASE_CONNECT_TIMEOUT_SECONDS:"1",SEEFIX_OLLAMA_BASE_URL:"http://127.0.0.1:"+listener.address().port,
 SEEFIX_OLLAMA_MODEL:model,SEEFIX_RUST_ALLOW_WORKFLOW_WRITES:"0",SEEFIX_WORKFLOW_MONITOR_ENABLED:"false",
 SEEFIX_RUST_ENABLE_COMPLETION_WORKER:"0",SEEFIX_RUST_ENABLE_REPORT_WORKERS:"0"},
 stdio:["ignore","ignore","inherit"]
});
const ended=new Promise(ok=>{agent.once("exit",ok);agent.once("error",ok);});
try{
 let ready=false;
 for(let i=0;i<80;i++){
  if(agent.exitCode!==null)throw Error("Rust exited before health check");
  try{const r=await fetch(base+"/",{signal:AbortSignal.timeout(500)});if(r.ok){ready=true;break;}}catch{}
  await delay(250);
 }
 assert.ok(ready,"Rust loopback listener unavailable");
 process.env.LOCAL_AGENT_URL=base;
 process.env.LOCAL_AGENT_SECRET=key;
 process.env.AGENT_HEALTH_TIMEOUT_MS="15000";
 process.env.AGENT_TIMEOUT_MS="10000";
 const {agentClient}=await import("../src/agent-client.js");
 const health=await agentClient.health();
 assert.equal(health.status,"degraded");
 assert.equal(health.components.database.reachable,false);
 assert.equal(health.components.ollama.reachable,true);
 assert.equal(health.components.ollama.modelAvailable,true);
 assert.equal(health.components.reportWorker.running,false);
 const unauthorized=await fetch(base+"/api/maintenance-reviews/invalid/work-order/preview",{method:"POST",headers:{"X-SEEFIX-AGENT-KEY":"incorrect-fixture-key"}});
 assert.equal(unauthorized.status,401);
 await assert.rejects(agentClient.previewInternalWorkOrder("invalid"),e=>e.status===422);
 await assert.rejects(agentClient.previewInternalWorkOrder("00000000-0000-4000-8000-000000000000"),e=>e.status===503);
 console.log("Actual Rust service + API client: health, auth, input validation and unavailable DB verified.");
}finally{
 agent.kill();
 await ended;
 listener.closeAllConnections();
 await new Promise(ok=>listener.close(ok));
}
