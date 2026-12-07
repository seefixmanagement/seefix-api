import assert from "node:assert/strict";
import pg from "pg";
import { inspectAutomation } from "../../scripts/update-database.js";
import { collectReadiness } from "../../scripts/verify-release-readiness.js";
if(process.env.PGDATABASE!=="seefix_shadow_test"||process.env.PGHOST!=="localhost")throw Error("Not a disposable database");
const c=new pg.Client();await c.connect();
try{
 const counts=async()=> (await c.query(`SELECT count(*)::integer AS n FROM information_schema.columns WHERE table_schema='dbo'`)).rows[0].n;
 const before=await counts(),r=await inspectAutomation(c);
 assert.equal(r.baseCompatible,true,JSON.stringify(r.missingBase));
 assert.equal(r.manifestMigrations,15);
 if(process.argv[2]==="before"){assert.ok(r.missingAutomation.length>0);assert.ok(r.missingFunctions.length>0);}
 else if(process.argv[2]==="after"){
  assert.deepEqual(r.missingAutomation,[]);assert.deepEqual(r.missingFunctions,[]);
  const inventory=await collectReadiness(c);
  assert.equal(inventory.inventoryAvailable,true);
  assert.equal(inventory.control.autonomousOff,true);
  assert.equal(inventory.exactCurrentPolicyApproved,false);
  assert.equal(inventory.capabilities,0);
  assert.ok(Array.isArray(inventory.lanes));
  assert.ok(Array.isArray(inventory.safetyLast7Days));
  assert.equal(inventory.observedEvidence.setup.activeBuildings,0);
  assert.equal(inventory.observedEvidence.setup.activeLocations,0);
  assert.equal(inventory.observedEvidence.reviewerAgreement.categoryComparable,0);
  assert.equal(inventory.observedEvidence.independentAccuracyVerified,false);
  assert.equal(inventory.observedEvidence.autonomousLifecycleVerified,false);
  // Exercise actual aggregate latency with a synthetic fixture row only.
  const inserted=(await c.query(`INSERT INTO dbo."SafetyEscalations"("ReportId","Signal","Fingerprint","CreatedAt")
   SELECT "Id",'REPORTER_TEXT','release-inventory-fixture',clock_timestamp() FROM dbo."Reports"
   WHERE "CreatedAt">clock_timestamp()-interval '1 day' ORDER BY "CreatedAt" DESC LIMIT 1 RETURNING "Id"`)).rows[0];
  if(inserted){
   try{
    const measured=await collectReadiness(c);
    const lane=measured.safetyLast7Days.find(x=>x.Signal==="REPORTER_TEXT");
    assert.ok(lane.count>=1);assert.ok(Number(lane.p95ReportAgeMs)>=0);
   }finally{await c.query('DELETE FROM dbo."SafetyEscalations" WHERE "Id"=$1',[inserted.Id]);}
  }
  console.log("Read-only release inventory and safety aggregate verified in disposable PostgreSQL.");
 }
 else throw Error("Expected before or after.");
 assert.equal(await counts(),before);
 assert.equal((await c.query("SELECT current_setting('transaction_read_only') AS mode")).rows[0].mode,"off");
 console.log("Read-only preflight "+process.argv[2]+" migration passed.");
}finally{await c.end();}
