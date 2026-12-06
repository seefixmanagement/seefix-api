// Run explicitly in disposable PostgreSQL CI.
import assert from "node:assert/strict";
import pg from "pg";
if(process.env.PGDATABASE!=="seefix_shadow_test"||process.env.PGHOST!=="localhost")throw Error("Not a disposable database");
const a=new pg.Client(),b=new pg.Client();await Promise.all([a.connect(),b.connect()]);
const entity1="91000000-0000-0000-0000-000000000001",entity2="91000000-0000-0000-0000-000000000002";
try {
 const insert=await a.query(`INSERT INTO dbo."AutomationWorkflowJobs" ("TaskType","EntityId","RevisionKey","Priority","MaxAttempts")
 VALUES ('DISPATCH',$1,'concurrency-test',2000,2),('DISPATCH',$2,'concurrency-test',1000,2) RETURNING "Id","EntityId"`,[entity1,entity2]);
 const high=insert.rows.find(r=>r.EntityId===entity1).Id,low=insert.rows.find(r=>r.EntityId===entity2).Id;
 await a.query("BEGIN");
 const first=(await a.query('SELECT * FROM dbo."AutomationClaimWorkflowJob"($1,60)',['concurrency-a'])).rows[0];
 assert.equal(first.Id,high);
 // Second connection must skip the locked high-priority job, not block or claim it twice.
 await b.query("SET statement_timeout='5s'");
 const second=(await b.query('SELECT * FROM dbo."AutomationClaimWorkflowJob"($1,60)',['concurrency-b'])).rows[0];
 assert.equal(second.Id,low);
 await a.query("COMMIT");
 const finish=async(c,id,owner,attempt,outcome)=> (await c.query('SELECT dbo."AutomationFinishWorkflowJob"($1,$2,$3,$4,$5) AS ok',[id,owner,attempt,outcome,'fixture'])).rows[0].ok;
 assert.equal(await finish(b,high,'concurrency-b',first.Attempts,'COMPLETED'),false);
 await finish(b,low,'concurrency-b',second.Attempts,'COMPLETED');
 await a.query('UPDATE dbo."AutomationWorkflowJobs" SET "LeaseUntil"=clock_timestamp()-interval \'1 second\' WHERE "Id"=$1',[high]);
 await b.query('SELECT * FROM dbo."AutomationClaimWorkflowJob"($1,60)',['concurrency-b']);
 await a.query('UPDATE dbo."AutomationWorkflowJobs" SET "AvailableAt"=clock_timestamp()-interval \'1 second\' WHERE "Id"=$1 AND "Status"=\'RETRY_SCHEDULED\'',[high]);
 const recovered=(await b.query('SELECT * FROM dbo."AutomationClaimWorkflowJob"($1,60)',['concurrency-b'])).rows[0];
 assert.equal(recovered.Id,high);assert.equal(recovered.Attempts,2);
 assert.equal(await finish(a,high,'concurrency-a',first.Attempts,'COMPLETED'),false);
 await b.query('UPDATE dbo."AutomationWorkflowJobs" SET "LeaseUntil"=clock_timestamp()-interval \'1 second\' WHERE "Id"=$1',[high]);
 await a.query('SELECT * FROM dbo."AutomationClaimWorkflowJob"($1,60)',['concurrency-a']);
 assert.equal((await a.query('SELECT "Status" FROM dbo."AutomationWorkflowJobs" WHERE "Id"=$1',[high])).rows[0].Status,"FAILED");
 console.log("Concurrent claim, stale fence, crash recovery and retry exhaustion passed.");
} finally {await a.query("ROLLBACK").catch(()=>{});await a.query('DELETE FROM dbo."AutomationWorkflowJobs" WHERE "EntityId" IN ($1,$2)',[entity1,entity2]).catch(()=>{});await Promise.all([a.end(),b.end()]);}
