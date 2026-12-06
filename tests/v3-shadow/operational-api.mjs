// Explicitly invoked by disposable PostgreSQL CI. No production target accepted.
import assert from "node:assert/strict";
import express from "express";
import { once } from "node:events";
if(process.env.PGDATABASE!=="seefix_shadow_test"||process.env.PGHOST!=="localhost")throw Error("Not a disposable database");
process.env.DATABASE_URL="postgresql://test:fixture-only@localhost:5432/seefix_shadow_test";
process.env.DATABASE_SSLMODE="disable";
process.env.JWT_SECRET="fixture-only-test-secret-not-production-12345678";
const { default: router }=await import("../../src/routes/v3-operational.js");
const { signAccessToken }=await import("../../src/middleware/auth.js");
const { errorHandler }=await import("../../src/middleware/errors.js");
const { pool,query }=await import("../../src/database.js");
const app=express();app.use(express.json());app.use("/ops",router);app.use(errorHandler);
const server=app.listen(0,"127.0.0.1");await once(server,"listening");
const worker="10000000-0000-0000-0000-000000000001",supervisor="10000000-0000-0000-0000-000000000002",skill="20000000-0000-0000-0000-000000000001";
const token=(id,role)=>signAccessToken({id,role,email:"fixture@example.invalid"},0);
const base="http://127.0.0.1:"+server.address().port+"/ops/workers/"+worker;
const send=async(method,suffix,body,auth=token(supervisor,"MAINTENANCE_SUPERVISOR"))=>{
 const res=await fetch(base+suffix,{method,headers:{Authorization:"Bearer "+auth,"Content-Type":"application/json"},...(body===undefined?{}:{body:JSON.stringify(body)})});
 return {status:res.status,body:await res.json()};
};
try{
 const qpath="/qualifications/"+skill,expiry=new Date(Date.now()+86400000).toISOString();
 const fields={proficiency:3,evidenceReference:"Verified fixture",expiresAt:expiry};
 assert.equal((await send("GET","",undefined,token(worker,"WORKER"))).status,403);
 assert.equal((await send("PUT",qpath,fields,token(worker,"WORKER"))).status,403);
 assert.equal((await send("PUT",qpath,{...fields,proficiency:6})).status,400);
 assert.equal((await send("PUT",qpath,{...fields,expiresAt:"2020-01-01T00:00:00Z"})).status,400);
 const created=await send("PUT",qpath,fields);assert.equal(created.status,200,JSON.stringify(created.body));
 assert.equal(created.body.qualification.Proficiency,3);
 assert.equal((await send("PUT",qpath,{...fields,proficiency:4})).body.qualification.Proficiency,4);
 assert.ok((await send("PUT",qpath,{revoked:true})).body.qualification.RevokedAt);
 assert.equal((await send("PUT",qpath,fields)).body.qualification.RevokedAt,null);
 const availability={availableFrom:new Date(Date.now()+3600000).toISOString(),availableUntil:new Date(Date.now()+7200000).toISOString()};
 const added=await send("POST","/availability",availability);assert.equal(added.status,201,JSON.stringify(added.body));
 assert.equal((await send("POST","/availability",availability)).status,409);
 assert.equal((await send("POST","/availability",{availableFrom:availability.availableUntil,availableUntil:availability.availableFrom})).status,400);
 const id=added.body.availability.Id;
 assert.ok((await send("DELETE","/availability/"+id)).body.availability.RevokedAt);
 const read=await send("GET","");assert.equal(read.status,200);assert.equal(read.body.qualifications.length,1);assert.equal(read.body.availability.length,1);
 const audit=await query('SELECT count(*)::integer AS n FROM dbo."AuditLogs" WHERE "ActorUserId"=$1',[supervisor]);
 assert.equal(audit.rows[0].n,6);
 console.log("Operational CRUD, RBAC, validation, revocation and audit passed.");
}finally{await new Promise(resolve=>server.close(resolve));await pool.end();}
