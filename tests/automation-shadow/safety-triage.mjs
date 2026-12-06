// Isolated CI database; actual safety API and persisted notification/outbox.
import assert from "node:assert/strict";
import express from "express";
import {once} from "node:events";
if(process.env.PGDATABASE!=="seefix_shadow_test"||process.env.PGHOST!=="localhost")throw Error("Not a disposable database");
process.env.DATABASE_URL="postgresql://test:fixture-only@localhost:5432/seefix_shadow_test";
process.env.DATABASE_SSLMODE="disable";
process.env.AUTOMATION_EXECUTION_ENABLED="on";
process.env.AUTOMATION_EXECUTION_KEY="safety-fixture-machine-key-not-production-1234";
const {query,pool}=await import("../../src/database.js");
const {default:router}=await import("../../src/routes/automation-workflow.js");
const {errorHandler}=await import("../../src/middleware/errors.js");
const app=express();app.use(express.json());app.use("/workflow",router);app.use(errorHandler);
const server=app.listen(0,"127.0.0.1");await once(server,"listening");
const url="http://127.0.0.1:"+server.address().port+"/workflow/safety";
const call=async(key=process.env.AUTOMATION_EXECUTION_KEY)=>{
 const r=await fetch(url,{method:"POST",headers:{"Content-Type":"application/json","x-seefix-automation-key":key},body:"{}"});
 return {status:r.status,body:await r.json()};
};
const ids=["97000000-0000-4000-8000-000000000001","97000000-0000-4000-8000-000000000002","97000000-0000-4000-8000-000000000003"];
try{
 // Save baseline counts; other fixture jobs may exist. Drain existing signals first.
 for(let i=0;i<30;i++){const x=await call();assert.equal(x.status,200,JSON.stringify(x.body));if(x.body.status==="IDLE")break;}
 await query(`INSERT INTO dbo."Reports" ("Id","ReportNo","Status","AgentStatus","Description","AgentAttemptCount","CreatedAt") VALUES
 ($1,'RPT-SAFETY-TEXT','SUBMITTED','PENDING','blocked exit',0,now()-interval '3 minutes'),
 ($2,'RPT-SAFETY-AI','PENDING_REVIEW','COMPLETED','routine',1,now()),
 ($3,'RPT-SAFETY-UNTRUSTED','SUBMITTED','PENDING','Paint chip. Supplemental AI image descriptions (DeepAI; unverified, not reporter statements): smoke',0,now())`,ids);
 await query('UPDATE dbo."Reports" SET "RiskElectricalExposure"=true WHERE "Id"=$1',[ids[1]]);
 assert.equal((await call("wrong")).status,403);
 const first=await call();assert.equal(first.status,200,JSON.stringify(first.body));assert.equal(first.body.status,"COMPLETED");
 assert.equal((await query('SELECT "Signal" FROM dbo."SafetyEscalations" WHERE "ReportId"=$1',[ids[0]])).rows[0]?.Signal,"REPORTER_TEXT");
 const second=await call();assert.equal(second.status,200);assert.equal(second.body.status,"COMPLETED");
 assert.equal((await query('SELECT "Signal" FROM dbo."SafetyEscalations" WHERE "ReportId"=$1',[ids[1]])).rows[0]?.Signal,"ASSESSMENT_CRITICAL");
 await query('UPDATE dbo."Reports" SET "AgentAttemptCount"=1 WHERE "Id"=$1',[ids[0]]);
 assert.equal((await call()).body.status,"IDLE");
 const events=await query('SELECT "EntityId","Message","Payload" FROM dbo."Notifications" WHERE "Type"=\'SAFETY_TRIAGE_REVIEW\' AND "EntityId"=ANY($1::uuid[])', [ids]);
 assert.ok(events.rows.some(x=>x.EntityId===ids[0]&&x.Message.includes("Unverified")));
 assert.ok(events.rows.some(x=>x.EntityId===ids[1]));
 assert.ok(!events.rows.some(x=>x.EntityId===ids[2]));
 assert.equal((await query('SELECT count(*)::int AS n FROM dbo."SafetyEscalations" WHERE "ReportId"=ANY($1::uuid[])',[ids])).rows[0].n,2);
 const reports=await query('SELECT "Id","Status","AgentStatus" FROM dbo."Reports" WHERE "Id"=ANY($1::uuid[])',[ids]);
 assert.equal(reports.rows.find(x=>x.Id===ids[0]).Status,"SUBMITTED");
 assert.equal(reports.rows.find(x=>x.Id===ids[1]).Status,"PENDING_REVIEW");
 assert.ok((await query(`SELECT count(*)::int AS n FROM dbo."OutboxEvents" o JOIN dbo."Notifications" n ON n."Id"=o."AggregateId" WHERE n."EntityId"=ANY($1::uuid[]) AND n."Type"='SAFETY_TRIAGE_REVIEW'`,[ids])).rows[0].n>=2);
 console.log("Safety API: old signal first, untrusted AI text excluded, stable dedupe, real notifications/outbox and no business mutation passed.");
}finally{
 // These fixtures run last; the CI database is destroyed after the job.
 await new Promise(r=>server.close(r));await pool.end();
}
