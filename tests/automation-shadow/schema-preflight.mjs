import assert from "node:assert/strict";
import pg from "pg";
import { inspectAutomation } from "../../scripts/update-database.js";
if(process.env.PGDATABASE!=="seefix_shadow_test"||process.env.PGHOST!=="localhost")throw Error("Not a disposable database");
const c=new pg.Client();await c.connect();
try{
 const counts=async()=> (await c.query(`SELECT count(*)::integer AS n FROM information_schema.columns WHERE table_schema='dbo'`)).rows[0].n;
 const before=await counts(),r=await inspectAutomation(c);
 assert.equal(r.baseCompatible,true,JSON.stringify(r.missingBase));
 assert.equal(r.manifestMigrations,12);
 if(process.argv[2]==="before"){assert.ok(r.missingAutomation.length>0);assert.ok(r.missingFunctions.length>0);}
 else if(process.argv[2]==="after"){assert.deepEqual(r.missingAutomation,[]);assert.deepEqual(r.missingFunctions,[]);}
 else throw Error("Expected before or after.");
 assert.equal(await counts(),before);
 assert.equal((await c.query("SELECT current_setting('transaction_read_only') AS mode")).rows[0].mode,"off");
 console.log("Read-only preflight "+process.argv[2]+" migration passed.");
}finally{await c.end();}
