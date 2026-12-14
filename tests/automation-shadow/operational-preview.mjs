// Run explicitly against the disposable CI fixture (not production).
import assert from "node:assert/strict";
import pg from "pg";
import { dispatchPreview } from "../../src/services/automation-dispatch-preview.js";
if(process.env.PGDATABASE!=="seefix_shadow_test"||process.env.PGHOST!=="localhost") throw Error("Refusing non-fixture database");
const c=new pg.Client();
const internal="50000000-0000-0000-0000-000000000001",external="50000000-0000-0000-0000-000000000002";
const worker="10000000-0000-0000-0000-000000000001",supervisor="10000000-0000-0000-0000-000000000002",skill="20000000-0000-0000-0000-000000000001";
await c.connect();
try {
 await c.query("BEGIN");
 const expect=async (id,action)=>{const r=await dispatchPreview(c,id);assert.equal(r.action,action,r.reason);assert.equal(r.executionAllowed,false);return r;};
 await expect(internal,"WAIT_DEPENDENCY");
 await c.query(`INSERT INTO dbo."DispatchReadiness" ("WorkOrderId","WorkOrderUpdatedAt","MaterialsReady","EquipmentReady","AccessReady","AuthorizationReady","EvidenceReference","VerifiedBy","ExpiresAt")
 SELECT "Id","UpdatedAt",true,true,true,true,'fixture',$1,now()+interval '5 hours' FROM dbo."WorkOrders" WHERE "Id" IN ($2,$3)`,[supervisor,internal,external]);
 await expect(internal,"WAIT_DEPENDENCY");
 await c.query(`INSERT INTO dbo."WorkerQualifications" ("UserId","SkillId","Proficiency","EvidenceReference","VerifiedBy","ExpiresAt") VALUES ($1,$2,3,'fixture',$3,now()+interval '5 hours')`,[worker,skill,supervisor]);
 await c.query(`INSERT INTO dbo."WorkerAvailability" ("UserId","AvailableFrom","AvailableUntil","RecordedBy") VALUES ($1,now(),now()+interval '5 hours',$2)`,[worker,supervisor]);
 assert.equal((await expect(internal,"RECOMMEND_INTERNAL")).leadUserId,worker);
 // Each verified resource is independently required. No external inventory
 // connector is necessary for a supervisor's evidence-backed readiness.
 for(const field of ["MaterialsReady","EquipmentReady","AccessReady","AuthorizationReady"]){
  await c.query(`UPDATE dbo."DispatchReadiness" SET "${field}"=false WHERE "WorkOrderId"=$1`,[internal]);
  await expect(internal,"WAIT_DEPENDENCY");
  await c.query(`UPDATE dbo."DispatchReadiness" SET "${field}"=true WHERE "WorkOrderId"=$1`,[internal]);
  await expect(internal,"RECOMMEND_INTERNAL");
 }
 await c.query(`UPDATE dbo."DispatchReadiness" SET "VerifiedAt"=now()-interval '1 hour',"ExpiresAt"=now()-interval '1 second' WHERE "WorkOrderId"=$1`,[internal]);
 await expect(internal,"WAIT_DEPENDENCY");
 await c.query(`UPDATE dbo."DispatchReadiness" SET "VerifiedAt"=now(),"ExpiresAt"=now()+interval '5 hours' WHERE "WorkOrderId"=$1`,[internal]);
 await expect(internal,"RECOMMEND_INTERNAL");
 const leave=(await c.query(`INSERT INTO dbo."WorkerLeave" ("UserId","LeaveFrom","LeaveUntil","EvidenceReference","RecordedBy") VALUES ($1,now()+interval '90 minutes',now()+interval '120 minutes','approved fixture leave',$2) RETURNING "Id"`,[worker,supervisor])).rows[0];
 await expect(internal,"WAIT_DEPENDENCY");
 await c.query('UPDATE dbo."WorkerLeave" SET "RevokedAt"=now() WHERE "Id"=$1',[leave.Id]);
 assert.equal((await expect(internal,"RECOMMEND_INTERNAL")).leadUserId,worker);
 await expect(external,"WAIT_DEPENDENCY");
 await c.query(`INSERT INTO dbo."WorkerQualifications" ("UserId","SkillId","Proficiency","EvidenceReference","VerifiedBy","ExpiresAt") SELECT $1,"Id",3,'Verified fixture coordination',$2,now()+interval '5 hours' FROM dbo."Skills" WHERE "Code" IN ('COORD_EXTERNAL_MAINTENANCE','COORD_WORK_ORDER_MANAGEMENT')`,[worker,supervisor]);
 const externalMatch=await expect(external,"RECOMMEND_EXTERNAL");
 assert.equal(externalMatch.party,"Fixture Contractor");assert.equal(externalMatch.coordinatorUserId,worker);
 await c.query(`UPDATE dbo."WorkOrders" SET "UpdatedAt"="UpdatedAt"+interval '1 second' WHERE "Id"=$1`,[internal]);
 await expect(internal,"WAIT_DEPENDENCY");
 assert.equal((await c.query(`SELECT count(*)::int AS n FROM dbo."WorkOrders" WHERE "Id" IN ($1,$2) AND "Status"='PENDING_ASSIGNMENT'`,[internal,external])).rows[0].n,2);
 console.log("Operational migration + actual database preview checks passed; business status unchanged.");
} finally {await c.query("ROLLBACK");await c.end();}
