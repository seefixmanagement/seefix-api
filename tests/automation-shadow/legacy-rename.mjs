import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import pg from "pg";
import { applyAutomation, inspectAutomation, migrationBody } from "../../scripts/update-database.js";
import { legacyAutomationObjects } from "../../scripts/rename-automation-schema.js";

const database="seefix_automation_rename_test";
if(process.env.PGHOST!=="localhost"||process.env.PGDATABASE!==database)throw Error("Not the disposable rename fixture");
const release="cf53008128b7018798180dd2e9ae4538f568bf8b";
const oldTag="v"+3,oldPrefix=oldTag.toUpperCase(),oldPolicy="uclm-"+oldTag+"-draft-1";
const oldFile=path=>execFileSync("git",["show",release+":"+path],{encoding:"utf8",maxBuffer:8*1024*1024});
const q=name=>'dbo."'+name+'"';
const oldTable=suffix=>q(oldPrefix+suffix);
const c=new pg.Client();
await c.connect();
try{
 assert.equal((await c.query("SELECT current_database() AS db")).rows[0].db,database);
 const fixtures=["fixture.sql","operational-fixture.sql","operational-auth-fixture.sql"];
 for(const name of fixtures)await c.query(oldFile("tests/"+oldTag+"-shadow/"+name));
 const migrations=["shadow-policy","operational-facts","workflow-queue","workflow-discovery","internal-dispatch","external-dispatch","image-authenticity","policy-governance","decisions","hybrid-dispatch","observability","knowledge"];
 await c.query("BEGIN");
 try{
  for(const name of migrations)await c.query(migrationBody(oldFile("db/migrations/2026-12-06-"+oldTag+"-"+name+".sql")));
  await c.query("COMMIT");
 }catch(e){await c.query("ROLLBACK");throw e;}
 const actor="10000000-0000-0000-0000-000000000002";
 const report="00000000-0000-0000-0000-000000000001";
 const order="00000000-0000-0000-0000-000000000006";
 await c.query("SELECT "+oldTable("RunShadowOnce")+"()");
 await c.query("INSERT INTO "+oldTable("PolicyApprovals")+' ("Version","RulesSnapshot","ApprovalReference","ApprovedBy","ExpiresAt") SELECT "Version","Rules",$2,$3,clock_timestamp()+interval \'1 day\' FROM '+oldTable("PolicyVersions")+' WHERE "Version"=$1',[oldPolicy,"fixture approval",actor]);
 const job=(await c.query("INSERT INTO "+oldTable("WorkflowJobs")+' ("TaskType","EntityId","RevisionKey","Status","Attempts","LeaseOwner","LeaseUntil") VALUES (\'ROUTING\',$1,\'rename-fixture\',\'PROCESSING\',1,$2,clock_timestamp()+interval \'1 minute\') RETURNING "Id"',[report,oldTag+"-worker-fixture"])).rows[0].Id;
 await c.query("INSERT INTO "+oldTable("JobAdvice")+' ("JobId","Mode","Action","Reason","PolicyVersion") VALUES ($1,\'SHADOW\',\'HUMAN_REVIEW\',\'fixture\',$2)',[job,oldPolicy]);
 await c.query("INSERT INTO "+oldTable("WorkerHeartbeats")+' ("WorkerId","Lane","Status","Passes") VALUES ($1,\'WORKFLOW\',\'IDLE\',17)',[oldTag+"-worker-fixture"]);
 await c.query("UPDATE "+oldTable("AutomationControl")+' SET "Mode"=\'ASSISTED\' WHERE "Id"=1');
 await c.query('ALTER TABLE dbo."WorkOrderPeople" ADD COLUMN "Notes" text');
 await c.query('INSERT INTO dbo."WorkOrderPeople" ("WorkOrderId","UserId","Notes") VALUES ($1,$2,$3)',[order,actor,"Assigned by SEEFIX "+oldPrefix+" automation"]);
 await c.query('UPDATE dbo."WorkOrders" SET "CompletionAssessmentJson"=$2::jsonb WHERE "Id"=$1',[order,JSON.stringify({evidence_contract:{version:oldTag+"-visual-evidence-2"},untouched:"fixture"})]);
 await c.query('CREATE TABLE dbo."Notifications" ("Type" text,"Payload" jsonb);CREATE TABLE dbo."OutboxEvents" ("DeduplicationKey" text,"Payload" jsonb)');
 await c.query('INSERT INTO dbo."Notifications" VALUES ($1,$2::jsonb)',[oldPrefix+"_SAFETY_REVIEW",JSON.stringify({deduplicationKey:oldTag+"-safety:fixture",untouched:true})]);
 await c.query('INSERT INTO dbo."OutboxEvents" VALUES ($1,$2::jsonb)',[oldTag+"-job:fixture",JSON.stringify({type:oldPrefix+"_SAFETY_REVIEW"})]);
 const oldTables=(await c.query("SELECT cl.oid::text AS oid,cl.relname AS name FROM pg_class cl JOIN pg_namespace n ON n.oid=cl.relnamespace WHERE n.nspname='dbo' AND cl.relkind='r' AND left(cl.relname,length($1))=$1 ORDER BY cl.relname",[oldPrefix])).rows;
 assert.equal(oldTables.length,25);
 const counts=[];
 for(const row of oldTables)counts.push({oid:row.oid,name:row.name,count:(await c.query("SELECT count(*)::integer AS n FROM "+q(row.name))).rows[0].n});
 const preflight=await inspectAutomation(c);
 assert.ok(preflight.legacyObjects.length>25);
 const applied=await applyAutomation(c);
 assert.equal(applied.tables,25);assert.equal(applied.rules,16);assert.ok(applied.renamedObjects>25);
 for(const row of counts){
  const current=(await c.query("SELECT relname AS name FROM pg_class WHERE oid=$1::oid",[row.oid])).rows[0];
  assert.ok(current&&!current.name.includes(oldPrefix),"table OID must survive "+row.name);
  assert.equal((await c.query("SELECT count(*)::integer AS n FROM "+q(current.name))).rows[0].n,row.count,"row count "+row.name);
 }
 const postflight=await inspectAutomation(c);
 assert.deepEqual(postflight.missingAutomation,[]);assert.deepEqual(postflight.missingFunctions,[]);assert.deepEqual(postflight.legacyObjects,[]);
 assert.deepEqual(await legacyAutomationObjects(c),[]);
 assert.equal((await c.query('SELECT "Version" FROM dbo."PolicyApprovals"')).rows[0].Version,"uclm-maintenance-draft-1");
 assert.equal((await c.query('SELECT "PolicyVersion" FROM dbo."AutomationJobAdvice" WHERE "JobId"=$1',[job])).rows[0].PolicyVersion,"uclm-maintenance-draft-1");
 assert.equal((await c.query('SELECT "LeaseOwner" FROM dbo."AutomationWorkflowJobs" WHERE "Id"=$1',[job])).rows[0].LeaseOwner,"automation-worker-fixture");
 assert.equal((await c.query('SELECT "WorkerId" FROM dbo."AutomationWorkerHeartbeats"')).rows[0].WorkerId,"automation-worker-fixture");
 assert.equal((await c.query('SELECT "Mode" FROM dbo."AutomationControl" WHERE "Id"=1')).rows[0].Mode,"SHADOW");
 const principal=(await c.query('SELECT "Email","FullName","IsActive","PasswordHash" FROM dbo."Users" WHERE "Id"=\'f3000000-0000-4000-8000-000000000001\'')).rows[0];
 assert.deepEqual(principal,{Email:"seefix-automation-system@example.invalid",FullName:"SEEFIX Automation (system)",IsActive:false,PasswordHash:"!DISABLED-SYSTEM-PRINCIPAL!"});
 await assert.rejects(c.query('UPDATE dbo."Users" SET "IsActive"=true WHERE "Id"=\'f3000000-0000-4000-8000-000000000001\''),{code:"23514"});
 assert.equal((await c.query('SELECT "Notes" FROM dbo."WorkOrderPeople" WHERE "WorkOrderId"=$1',[order])).rows[0].Notes,"Assigned by SEEFIX automation");
 assert.deepEqual((await c.query('SELECT "CompletionAssessmentJson" FROM dbo."WorkOrders" WHERE "Id"=$1',[order])).rows[0].CompletionAssessmentJson,{evidence_contract:{version:"maintenance-visual-evidence-2"},untouched:"fixture"});
 assert.deepEqual((await c.query('SELECT * FROM dbo."Notifications"')).rows[0],{Type:"AUTOMATION_SAFETY_REVIEW",Payload:{deduplicationKey:"automation-safety:fixture",untouched:true}});
 assert.deepEqual((await c.query('SELECT * FROM dbo."OutboxEvents"')).rows[0],{DeduplicationKey:"automation-job:fixture",Payload:{type:"AUTOMATION_SAFETY_REVIEW"}});
 const replay=await applyAutomation(c);assert.equal(replay.renamedObjects,0);
 assert.equal((await c.query('SELECT dbo."AutomationRunShadowOnce"() AS n')).rows.length,1);
 console.log("In-place legacy rename, table OIDs, records, policy references, system-principal protection and replay passed.");
}finally{await c.end();}
