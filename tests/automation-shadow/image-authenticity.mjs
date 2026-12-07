// Disposable real DB binding with mock HTTPS transport. No real photos/credentials.
import assert from "node:assert/strict";
import {createHash} from "node:crypto";
if(process.env.PGDATABASE!=="seefix_shadow_test"||process.env.PGHOST!=="localhost")throw Error("Not a disposable database");
process.env.DATABASE_URL="postgresql://test:fixture-only@localhost:5432/seefix_shadow_test";
process.env.DATABASE_SSLMODE="disable";
const {query,pool,withTransaction}=await import("../../src/database.js");
const {screenUploads,bindImageChecks,DEEPAI_UPLOAD,DEEPAI_SCREENING_VERSION}=await import("../../src/services/automation-image-authenticity.js");
const user={id:"10000000-0000-0000-0000-000000000001"},other={id:"10000000-0000-0000-0000-000000000002"},entity="50000000-0000-0000-0000-000000000001";
const env={IMAGE_AUTHENTICITY_ENABLED:"enforce",DEEPAI_IMAGE_SCREENING_APPROVED:"true"};
const {qualityFixture}=await import("../helpers/quality-fixture.js");
const bytes=await qualityFixture(),sha=createHash("sha256").update(bytes).digest("hex");
const resource={asset_id:"fixture-real-db",public_id:"seefix/fixture/real",version:123,format:"jpg",resource_type:"image",bytes:bytes.length};
const options={env,cloudName:"demo",declaredDigests:[sha],fetcher:async(url,opts)=>opts.method==="GET"?new Response(bytes):url===DEEPAI_UPLOAD?Response.json({id:"fixture-job"}):Response.json({id:"fixture-job",status:"done",result:10,result_details:{is_valid:true,final_result:"Real",final_label_confidence:90}})};
const bind=(u,p,checks,resources=[resource])=>withTransaction(u.id,c=>bindImageChecks(c,u,p,entity,resources,checks,{env}));
try{
 const checks=await screenUploads(user,"completion-image",[resource],options);
 const row=(await query('SELECT * FROM dbo."ImageAuthenticityChecks" WHERE "Id"=$1',[checks[0].id])).rows[0];
 assert.equal(row.Sha256,sha);assert.equal(row.Status,"PASS");assert.equal(row.EntityId,null);
 await assert.rejects(bind(other,"completion-image",checks),e=>e.code==="IMAGE_SCREENING_REQUIRED");
 await assert.rejects(bind(user,"report-image",checks),e=>e.code==="IMAGE_SCREENING_REQUIRED");
 await assert.rejects(bind(user,"completion-image",checks,[{...resource,version:124}]),e=>e.code==="IMAGE_SCREENING_REQUIRED");
 await assert.rejects(bind(user,"completion-image",[{...checks[0],sha256:"0".repeat(64)}]),e=>e.code==="IMAGE_SCREENING_REQUIRED");
 await assert.rejects(withTransaction(user.id,c=>bindImageChecks(c,user,"completion-image",entity,[resource],[{...checks[0],providerVersion:"retired-custom-v1"}],{env})),e=>e.code==="IMAGE_SCREENING_REQUIRED");
 await bind(user,"completion-image",checks);
 assert.equal((await query('SELECT "EntityId" FROM dbo."ImageAuthenticityChecks" WHERE "Id"=$1',[checks[0].id])).rows[0].EntityId,entity);
 await assert.rejects(bind(user,"completion-image",checks),e=>e.code==="IMAGE_SCREENING_REQUIRED");
 const bad={...resource,asset_id:"fixture-rejected",public_id:"seefix/fixture/rejected"};
 await assert.rejects(screenUploads(user,"report-image",[bad],{...options,fetcher:async(url,opts)=>opts.method==="GET"?new Response(bytes):url===DEEPAI_UPLOAD?Response.json({id:"fixture-job"}):Response.json({id:"fixture-job",status:"done",result_details:{is_valid:false}})}),e=>e.code==="IMAGE_SCREENING_INCONCLUSIVE");
 const rejected=(await query('SELECT * FROM dbo."ImageAuthenticityChecks" WHERE "AssetId"=$1',[bad.asset_id])).rows[0];
 assert.equal(rejected.Status,"INCONCLUSIVE");assert.equal(rejected.EntityId,null);
 await assert.rejects(bind(user,"report-image",[{id:rejected.Id,assetId:bad.asset_id,publicId:bad.public_id,version:123}],[bad]),e=>e.code==="IMAGE_SCREENING_REQUIRED");
 console.log("Real DB evidence binding, cross-user/purpose rejection, one-time use and non-pass rejection passed.");
}finally{await pool.end();}
