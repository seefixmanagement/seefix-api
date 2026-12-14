// Disposable PostgreSQL: verify manual fallback and the actual-start database gate.
import assert from "node:assert/strict";
import pg from "pg";
import {externalCoordinatorOptions,assignExternalCoordinatorManually,currentExternalDispatch} from "../../src/services/automation-external-dispatch.js";
if(process.env.PGDATABASE!=="seefix_shadow_test"||process.env.PGHOST!=="localhost")throw Error("Not a disposable database");
const c=new pg.Client();await c.connect();
const id="50000000-0000-0000-0000-000000000002",sup="10000000-0000-0000-0000-000000000002",staff="10000000-0000-0000-0000-000000000099";
try{
 await c.query("BEGIN");
 await c.query('INSERT INTO dbo."Users" ("Id","FullName","Role","IsActive","Email") VALUES ($1,\'Fixture coordinator\',\'MAINTENANCE_STAFF\',true,\'fixture-coordinator@example.invalid\')',[staff]);
 const options=await externalCoordinatorOptions(c,id);
 assert.equal(options.automatic.length,0);assert.ok(options.manual.some(x=>x.id===staff));
 await assert.rejects(assignExternalCoordinatorManually(c,id,sup,{coordinatorUserId:staff,reason:"Fixture",confirmSuitable:false}),e=>e.code==="VALIDATION_ERROR");
 const w=await assignExternalCoordinatorManually(c,id,sup,{coordinatorUserId:staff,reason:"Supervisor confirms suitability and availability",confirmSuitable:true});
 assert.equal(w.Status,"ASSIGNED");assert.equal(w.AssignedPartyName,"Fixture Contractor");
 const d=await currentExternalDispatch(c,id);assert.equal(d.CoordinatorUserId,staff);assert.equal(d.JobId,null);
 await c.query("SAVEPOINT no_start");
 await assert.rejects(c.query('UPDATE dbo."WorkOrders" SET "Status"=\'IN_PROGRESS\' WHERE "Id"=$1',[id]),e=>e.code==="23514");
 await c.query("ROLLBACK TO SAVEPOINT no_start");
 await c.query("SELECT set_config('app.external_start_work_order',$1,true),set_config('app.external_start_reference','Fixture actual authorized commencement',true)",[id]);
 await c.query('UPDATE dbo."WorkOrders" SET "Status"=\'IN_PROGRESS\',"StartedBy"=$2,"StartedAt"=now() WHERE "Id"=$1',[id,staff]);
 assert.equal((await c.query('SELECT "Status" FROM dbo."WorkOrders" WHERE "Id"=$1',[id])).rows[0].Status,"IN_PROGRESS");
 console.log("Manual coordinator fallback, preserved provider and actual-start database gate passed.");
}finally{await c.query("ROLLBACK");await c.end();}
