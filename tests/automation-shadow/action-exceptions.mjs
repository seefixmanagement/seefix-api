// Disposable PostgreSQL HTTP acceptance for the current-revision exception feed.
import assert from "node:assert/strict";
import express from "express";
import {once} from "node:events";
if(process.env.PGDATABASE!=="seefix_shadow_test"||process.env.PGHOST!=="localhost")throw Error("Not a disposable database");
process.env.DATABASE_URL="postgresql://test:fixture-only@localhost:5432/seefix_shadow_test";
process.env.DATABASE_SSLMODE="disable";process.env.JWT_SECRET="fixture-only-jwt-secret-not-production-1234567890";
const {query,pool}=await import("../../src/database.js");
const {default:router}=await import("../../src/routes/maintenance.js");
const {signAccessToken}=await import("../../src/middleware/auth.js");
const {errorHandler}=await import("../../src/middleware/errors.js");
const app=express();app.use("/maintenance",router);app.use(errorHandler);
const server=app.listen(0,"127.0.0.1");await once(server,"listening");
const sup="10000000-0000-0000-0000-000000000002",worker="10000000-0000-0000-0000-000000000001",staff="98000000-0000-4000-8000-000000000001";
const url="http://127.0.0.1:"+server.address().port+"/maintenance/automation/action-exceptions";
const call=async(id,role)=>{const r=await fetch(url,{headers:{Authorization:"Bearer "+signAccessToken({id,role,email:"fixture@example.invalid"},0)}});return {status:r.status,body:await r.json()};};
try{
 await query('INSERT INTO dbo."Users" ("Id","Role","IsActive","FullName","Email") VALUES ($1,\'MAINTENANCE_STAFF\',true,\'Fixture staff\',\'exception-staff@example.invalid\')',[staff]);
 // Test-only Action Center view mirrors the archived production view columns.
 await query(`CREATE TABLE dbo."FixtureExceptionTasks" ("EntityType" text,"EntityId" uuid,"ActionType" text,"AssignedRole" text,"PriorityScore" integer,"ActionCreatedAt" timestamptz);
 CREATE VIEW dbo."v_MaintenanceActionCenter" AS SELECT * FROM dbo."FixtureExceptionTasks"`);
 const candidates=(await query('SELECT task,entity,revision FROM dbo."AutomationWorkflowCandidates" ORDER BY entity LIMIT 2')).rows;
 assert.ok(candidates.length>=2,"Expected existing pending fixture cases");
 for(let i=0;i<candidates.length;i++){
  const c=candidates[i],type=c.task==="ROUTING"?"REPORT":"WORK_ORDER",action=c.task==="ROUTING"?"REVIEW_REPORT":c.task==="DISPATCH"?"ASSIGN_WORK_ORDER":"REVIEW_COMPLETION";
  await query(`INSERT INTO dbo."FixtureExceptionTasks" VALUES ($1,$2,$3,$4,$5,now()),($1,$2,'MANUAL_ONLY',$4,$5,now())`,[type,c.entity,action,i===0?"MAINTENANCE_STAFF":"MAINTENANCE_SUPERVISOR",100-i]);
  await query(`INSERT INTO dbo."AutomationWorkflowJobs" ("TaskType","EntityId","RevisionKey","Priority","Status","LastReason") VALUES ($1,$2,$3,100,'HUMAN_REVIEW_REQUIRED','Fixture current exception')
   ON CONFLICT ("TaskType","EntityId","RevisionKey") DO UPDATE SET "Status"='HUMAN_REVIEW_REQUIRED',"LastReason"='Fixture current exception',"LeaseOwner"=NULL,"LeaseUntil"=NULL`,[c.task,c.entity,c.revision]);
  await query(`INSERT INTO dbo."AutomationWorkflowJobs" ("TaskType","EntityId","RevisionKey","Priority","Status","LastReason") VALUES ($1,$2,'fixture-old-revision',100,'FAILED','Fixture obsolete exception') ON CONFLICT DO NOTHING`,[c.task,c.entity]);
 }
 assert.equal((await call(worker,"WORKER")).status,403);
 const s=await call(staff,"MAINTENANCE_STAFF");assert.equal(s.status,200,JSON.stringify(s.body));assert.equal(s.body.items.length,1);assert.equal(s.body.items[0].EntityId,candidates[0].entity);
 const a=await call(sup,"MAINTENANCE_SUPERVISOR");assert.equal(a.status,200,JSON.stringify(a.body));assert.equal(a.body.items.length,2);assert.ok(a.body.items.every(x=>x.LastReason==="Fixture current exception"&&x.ActionType!=="MANUAL_ONLY"));
 assert.equal(a.body.items[0].EntityId,candidates[0].entity);
 console.log("Current revision, role scope, priority and manual-only exclusion passed.");
}finally{await new Promise(r=>server.close(r));await pool.end();}
