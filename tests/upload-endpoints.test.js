/**
 * HTTP contract for the three upload endpoints (issue #12), with an in-memory database and Cloudinary stand-in:
 * - every endpoint accepts the legacy multipart format AND the direct-upload JSON format;
 * - two concurrent requests attaching the same direct upload: exactly one succeeds, the other gets 409.
 * The fake database models what the fix relies on: advisory locks held until COMMIT/ROLLBACK, and rows visible to
 * other transactions only after COMMIT.
 */
import test from "node:test";
import assert from "node:assert/strict";
import {createHash} from "node:crypto";

Object.assign(process.env, {
  DATABASE_URL: "postgresql://u@db.invalid/seefixdb",
  JWT_SECRET: "x".repeat(40),
  CLOUDINARY_CLOUD_NAME: "demo",
  CLOUDINARY_API_KEY: "key",
  CLOUDINARY_API_SECRET: "secret",
  OUTBOX_DISPATCHER: "off",
  IMAGE_AUTHENTICITY_ENABLED: "off",
});
const { app } = await import("../src/app.js");
const { pool } = await import("../src/database.js");
const { signAccessToken } = await import("../src/middleware/auth.js");
const { v2: cloudinary } = await import("cloudinary");
const { ownerTag, purposeTag, PENDING_TAG } = await import("../src/direct-uploads.js");

const USERS = {
  otherWorker: { id: "66666666-6666-4666-8666-666666666666", role: "WORKER" },
  reporter: { id: "11111111-1111-4111-8111-111111111111", role: "REPORTER" },
  worker: { id: "22222222-2222-4222-8222-222222222222", role: "WORKER" },
  procurement: { id: "33333333-3333-4333-8333-333333333333", role: "PROCUREMENT" },
};
const WORK_ORDER = "44444444-4444-4444-8444-444444444444";
const HANDOFF = "55555555-5555-4555-8555-555555555555";

// --- in-memory database -------------------------------------------------------------------------------------
const {qualityFixture}=await import("./helpers/quality-fixture.js");
const fixturePhoto=await qualityFixture();
const db = { attached: new Set(), locks: new Map(), log: [], statements: [] };
const isAssetId = (v) => typeof v === "string" && v.startsWith("seefix/");

function lock(key) {
  const previous = db.locks.get(key) ?? Promise.resolve();
  let release;
  const held = new Promise((resolve) => (release = resolve));
  db.locks.set(key, previous.then(() => held));
  return previous.then(() => release);
}

async function run(sql, params = [], tx = null) {
  db.log.push(sql);db.statements.push({sql,params});
  const none = { rows: [], rowCount: 0 };
  if (/^(BEGIN|COMMIT|ROLLBACK)/.test(sql)) {
    if (sql === "COMMIT") tx.pending.forEach((id) => db.attached.add(id));
    if (sql !== "BEGIN") tx.releases.splice(0).forEach((release) => release());
    tx.pending = [];
    return none;
  }
  if (sql.includes("hashtextextended")) {
    tx.releases.push(await lock(params[0]));
    return none;
  }
  if (sql.includes('UNION ALL SELECT 1 FROM "dbo"."WorkOrderImages"')) {
    return db.attached.has(params[0]) ? { rows: [{}], rowCount: 1 } : none;
  }
  if(sql.includes('SELECT "IsActive","Role" FROM dbo."Users" WHERE "Id"=$1')){
    const user=Object.values(USERS).find(u=>u.id===params[0]);
    return user?{rows:[{IsActive:true,Role:user.role}],rowCount:1}:none;
  }
  if (/FROM "dbo"\."Users" WHERE "Id"=\$1/.test(sql)) {
    const user = Object.values(USERS).find((u) => u.id === params[0]);
    return { rows: [{ ...user, isActive: true, credentialsVersion: 0 }], rowCount: 1 };
  }
  if (/SELECT \* FROM "dbo"\."WorkOrders" WHERE "Id"=\$1/.test(sql)) {
    return { rows: [{ Id: WORK_ORDER, Status: "IN_PROGRESS", ResponsibleLeadUserId: USERS.worker.id }], rowCount: 1 };
  }
  if (/FROM "dbo"\."ProcurementHandoffs"\s+WHERE "Id"=\$1/.test(sql)) return { rows: [{ Id: HANDOFF }], rowCount: 1 };
  if (/^\s*INSERT INTO "dbo"\."(ReportImages|WorkOrderImages|ProcurementDocuments)"/.test(sql)) {
    await new Promise((resolve) => setTimeout(resolve, 30)); // keep the transaction open so requests overlap
    tx.pending.push(...params.filter(isAssetId));
    return { rows: [{ Id: "doc-row" }], rowCount: 1 };
  }
  if(sql.includes('INSERT INTO "dbo"."RateLimitBuckets"'))return {rows:[{Count:1,ResetIn:600}],rowCount:1};
  if(sql.includes('INSERT INTO dbo."ImageAuthenticityChecks"'))return {rows:[{Id:"1"}],rowCount:1};
  if (/^\s*(INSERT|UPDATE)/.test(sql)) {
    return {
      rows: [{ id: "r1", reportNo: "RPT-1", status: "SUBMITTED", createdAt: new Date(), Id: WORK_ORDER, WorkOrderNo: "WO-1", ReportId: "r1", CompletionSubmittedAt: new Date() }],
      rowCount: 1,
    };
  }
  return none; // other SELECTs: no active report, no recipients, ...
}

pool.query = (sql, params) => run(sql, params);
pool.connect = async () => {
  const tx = { pending: [], releases: [] };
  return { query: (sql, params) => run(sql, params, tx), release() {} };
};

// --- Cloudinary stand-in ----------------------------------------------------------------------------------------
const resources = new Map();
function directUpload(publicId, user, purpose, resourceType = "image") {
  resources.set(publicId, {
    public_id: publicId, resource_type: resourceType, format: resourceType === "image" ? "jpg" : undefined, bytes: fixturePhoto.length, version:123, asset_id:"asset:"+publicId,
    secure_url: `https://res.cloudinary.com/demo/${publicId}`, tags: [PENDING_TAG, ownerTag(user.id), purposeTag(purpose)],
  });
  return publicId;
}
cloudinary.api.resource = async (publicId) => {
  if (resources.has(publicId)) return resources.get(publicId);
  throw { error: { http_code: 404 } };
};
let legacySeq = 0;
cloudinary.uploader.upload_stream = (options, callback) => ({
  end(buffer) {
    legacySeq += 1;
    callback(null, { public_id: `seefix/legacy/${legacySeq}`, secure_url: "https://res.cloudinary.com/demo/legacy", resource_type: options.resource_type === "auto" ? "raw" : "image", bytes: buffer.length, asset_id:"legacy:"+legacySeq, version:123, format:"jpg" });
  },
});
cloudinary.uploader.destroy = async () => ({ result: "ok" });

// --- HTTP ----------------------------------------------------------------------------------------------------------
const server = app.listen(0);
const base = `http://127.0.0.1:${server.address().port}`;
test.after(() => {
  server.closeAllConnections();
  server.close();
});

const auth = (user) => ({ Authorization: `Bearer ${signAccessToken({ ...user, email: `${user.role}@test.invalid` }, 0)}` });
const postJson = (path, user, body) =>
  fetch(base + path, { method: "POST", headers: { ...auth(user), "Content-Type": "application/json" }, body: JSON.stringify(body) });
const postForm = (path, user, entries) => {
  const form = new FormData();
  for (const [key, value, name] of entries) name ? form.append(key, value, name) : form.append(key, value);
  return fetch(base + path, { method: "POST", headers: auth(user), body: form });
};
const jpeg = () => new Blob([fixturePhoto], { type: "image/jpeg" });

test("reports: legacy multipart and direct-upload JSON are both accepted", async () => {
  const legacy = await postForm("/api/reports", USERS.reporter, [["images", jpeg(), "a.jpg"], ["description", "Leak"]]);
  assert.equal(legacy.status, 201, await legacy.clone().text());

  const id = directUpload("seefix/reports/direct-1", USERS.reporter, "report-image");
  const direct = await postJson("/api/reports", USERS.reporter, { imagePublicIds: [id], description: "Leak" });
  assert.equal(direct.status, 201, await direct.clone().text());
  assert.ok(db.attached.has(id));

  const both = await postForm("/api/reports", USERS.reporter, [["images", jpeg(), "a.jpg"], ["imagePublicIds", "x"]]);
  assert.equal(both.status, 400);
  assert.equal((await postForm("/api/reports", USERS.reporter, [["description", "no photo"]])).status, 400);
});

test("completion: legacy multipart and direct-upload JSON are both accepted", async () => {
  const path = `/api/work-orders/${WORK_ORDER}/completion`;
  const legacy = await postForm(path, USERS.worker, [["images", jpeg(), "a.jpg"], ["repairNotes", "Fixed"]]);
  assert.equal(legacy.status, 200, await legacy.clone().text());

  const id = directUpload("seefix/work-orders/direct-1", USERS.worker, "completion-image");
  const direct = await postJson(path, USERS.worker, { imagePublicIds: [id], repairNotes: "Fixed" });
  assert.equal(direct.status, 200, await direct.clone().text());
  assert.ok(db.attached.has(id));
});

test("procurement documents: legacy multipart and direct-upload JSON are both accepted", async () => {
  const path = `/api/procurement/handoffs/${HANDOFF}/documents`;
  const pdf = new Blob(["%PDF-1.4"], { type: "application/pdf" });
  const legacy = await postForm(path, USERS.procurement, [["file", pdf, "po.pdf"], ["documentType", "OTHER"]]);
  assert.equal(legacy.status, 201, await legacy.clone().text());

  const id = directUpload("seefix/procurement/direct-1", USERS.procurement, "procurement-document", "raw");
  const direct = await postJson(path, USERS.procurement, { publicId: id, resourceType: "raw", fileName: "po.pdf", documentType: "OTHER" });
  assert.equal(direct.status, 201, await direct.clone().text());
  assert.ok(db.attached.has(id));

  assert.equal((await postJson(path, USERS.procurement, { documentType: "OTHER" })).status, 400);
});

test("concurrent requests attaching the same upload: exactly one succeeds, the other gets 409", async () => {
  // Same Cloudinary asset, tagged for the reporter: two report submissions race for it.
  const id = directUpload("seefix/reports/raced", USERS.reporter, "report-image");
  const responses = await Promise.all([
    postJson("/api/reports", USERS.reporter, { imagePublicIds: [id], description: "first" }),
    postJson("/api/reports", USERS.reporter, { imagePublicIds: [id], description: "second" }),
  ]);
  const statuses = responses.map((r) => r.status).sort();
  assert.deepEqual(statuses, [201, 409]);
  const conflict = await responses.find((r) => r.status === 409).json();
  assert.equal(conflict.error.code, "UPLOAD_ALREADY_USED");
});

test("concurrent requests attaching one upload to different record types: exactly one succeeds", async () => {
  // Tagged for both users and purposes, so only the database check (not the tag check) can stop the second attach.
  const id = directUpload("seefix/shared/cross", USERS.reporter, "report-image");
  resources.get(id).tags.push(ownerTag(USERS.worker.id), purposeTag("completion-image"));
  const [report, completion] = await Promise.all([
    postJson("/api/reports", USERS.reporter, { imagePublicIds: [id], description: "report" }),
    postJson(`/api/work-orders/${WORK_ORDER}/completion`, USERS.worker, { imagePublicIds: [id], repairNotes: "completion" }),
  ]);
  const outcomes = [report.status === 201, completion.status === 200];
  assert.equal(outcomes.filter(Boolean).length, 1, `statuses ${report.status}/${completion.status}`);
  assert.ok([report.status, completion.status].includes(409));
});

test("server authenticity gate rejects both upload paths and ignores client claims; valid provider evidence binds in transaction",async()=>{
 const oldFetch=globalThis.fetch, original=fixturePhoto,digest=createHash("sha256").update(original).digest("hex");
 Object.assign(process.env,{IMAGE_AUTHENTICITY_ENABLED:"enforce",DEEPAI_IMAGE_SCREENING_APPROVED:"true"});
 let verdict="SUSPECTED_SYNTHETIC",wrongJob=false;
 globalThis.fetch=async(url,options)=>{
  if(String(url).startsWith("https://res.cloudinary.com/demo/image/upload/v123/"))return new Response(original);
  if(url==="https://api.deepai.org/ai-image-detector-upload")return Response.json({id:"fixture-job"});
  if(url==="https://api.deepai.org/ai-image-detector-query")return Response.json({id:wrongJob?"wrong":"fixture-job",status:"done",result:50,result_details:{is_valid:true,final_result:verdict==="PASS"?"Real":"AI-generated",final_label_confidence:90}});
  return oldFetch(url,options);
 };
 try{
  const report=directUpload("seefix/reports/screen-rejected",USERS.reporter,"report-image");
  const completion=directUpload("seefix/work-orders/screen-rejected",USERS.worker,"completion-image");
  const workPath="/api/work-orders/"+WORK_ORDER+"/completion";
  const a=await postJson("/api/reports",USERS.reporter,{imagePublicIds:[report],authenticityPassed:true,description:"screening test"});
  assert.equal(a.status,422,await a.clone().text());assert.equal((await a.json()).error.code,"IMAGE_SUSPECTED_SYNTHETIC");
  const b=await postJson(workPath,USERS.worker,{imagePublicIds:[completion],authenticityPassed:true,repairNotes:"screening test"});
  assert.equal(b.status,422,await b.clone().text());assert.ok(!db.attached.has(report)&&!db.attached.has(completion));
  assert.equal((await postForm("/api/reports",USERS.reporter,[["images",jpeg(),"a.jpg"],["description","screen rejected"]])).status,422);
  assert.equal((await postForm(workPath,USERS.worker,[["images",jpeg(),"a.jpg"],["repairNotes","screen rejected"]])).status,422);
  verdict="PASS";wrongJob=true;
  const unavailable=await postJson("/api/reports",USERS.reporter,{imagePublicIds:[report],description:"digest mismatch"});
  assert.equal(unavailable.status,503);assert.ok(!db.attached.has(report));
  wrongJob=false;
  const accepted=await postJson("/api/reports",USERS.reporter,{imagePublicIds:[report],description:"screen accepted"});
  assert.equal(accepted.status,201,await accepted.clone().text());
  const mismatch=await postJson(workPath,USERS.worker,{imagePublicIds:[completion],imageDigests:["0".repeat(64)],repairNotes:"digest mismatch"});
  assert.equal(mismatch.status,409);assert.equal((await mismatch.json()).error.code,"IMAGE_DIGEST_MISMATCH");assert.ok(!db.attached.has(completion));
  const done=await postJson(workPath,USERS.worker,{imagePublicIds:[completion],imageDigests:[digest],repairNotes:"screen accepted"});
  assert.equal(done.status,200,await done.clone().text());
  assert.ok(db.attached.has(report)&&db.attached.has(completion));
  assert.ok(db.log.some(x=>x.includes('UPDATE dbo."ImageAuthenticityChecks" SET "EntityId"')));
 }finally{globalThis.fetch=oldFetch;process.env.IMAGE_AUTHENTICITY_ENABLED="off";delete process.env.DEEPAI_IMAGE_SCREENING_APPROVED;}
});

test("explicit human evidence review validates bytes, marks notes, and never binds PASS on either submission path",async()=>{
 const previous=globalThis.fetch;let providerCalls=0;
 Object.assign(process.env,{IMAGE_AUTHENTICITY_ENABLED:"enforce",DEEPAI_IMAGE_SCREENING_APPROVED:"true"});
 globalThis.fetch=async(url,opts)=>{if(String(url).startsWith("https://res.cloudinary.com/demo/image/upload/v123/"))return new Response(fixturePhoto);if(String(url).startsWith("https://api.deepai.org/")){providerCalls++;throw Error("review path must not transfer to detector");}return previous(url,opts);};
 try{
  const start=db.statements.length,report=directUpload("seefix/reports/review-only",USERS.reporter,"report-image"),completion=directUpload("seefix/work-orders/review-only",USERS.worker,"completion-image");
  const digest=createHash("sha256").update(fixturePhoto).digest("hex");
  const a=await postJson("/api/reports",USERS.reporter,{imagePublicIds:[report],description:"Review concern",evidenceReviewRequested:true});
  assert.equal(a.status,201,await a.clone().text());
  const b=await postJson("/api/work-orders/"+WORK_ORDER+"/completion",USERS.worker,{imagePublicIds:[completion],repairNotes:"Review repair",imageDigests:[digest],evidenceReviewRequested:true});
  assert.equal(b.status,200,await b.clone().text());
  const writes=db.statements.slice(start);
  assert.equal(providerCalls,0);assert.ok(!writes.some(x=>x.sql.includes('UPDATE dbo."ImageAuthenticityChecks" SET "EntityId"')));
  assert.ok(writes.some(x=>x.sql.includes('INSERT INTO "dbo"."Reports"')&&x.params.some(v=>typeof v==="string"&&v.startsWith("[EVIDENCE REVIEW REQUIRED"))));
  assert.ok(writes.some(x=>x.sql.includes('UPDATE "dbo"."WorkOrders" SET "Status"=')&&x.params.some(v=>typeof v==="string"&&v.startsWith("[EVIDENCE REVIEW REQUIRED"))));
  const invalid=await postJson("/api/reports",USERS.reporter,{imagePublicIds:[report],description:"Invalid flag",evidenceReviewRequested:"yes"});assert.equal(invalid.status,400);
 }finally{globalThis.fetch=previous;process.env.IMAGE_AUTHENTICITY_ENABLED="off";delete process.env.DEEPAI_IMAGE_SCREENING_APPROVED;}
});

test("work-order screening preview requires approval, correct role, assigned lead and exact original; never binds or changes work order",async()=>{
 const path="/api/work-orders/"+WORK_ORDER+"/completion-screening",digest=createHash("sha256").update(fixturePhoto).digest("hex");
 const id=directUpload("seefix/work-orders/preview",USERS.worker,"completion-image");
 const foreign=directUpload("seefix/work-orders/foreign-preview",USERS.otherWorker,"completion-image");
 const body={publicId:id,sha256:digest,approvedImageTransfer:true};
 const previous=globalThis.fetch;let providerCalls=0;let verdict="Real";
 globalThis.fetch=async(url,opts)=>{
  if(String(url).startsWith("https://res.cloudinary.com/demo/image/upload/v123/"))return new Response(fixturePhoto);
  if(url==="https://api.deepai.org/ai-image-detector-upload"){providerCalls++;return Response.json({id:"preview-job"});}
  if(url==="https://api.deepai.org/ai-image-detector-query")return Response.json({id:"preview-job",status:"done",result:10,result_details:{is_valid:true,final_result:verdict,final_label_confidence:90}});
  return previous(url,opts);
 };
 try{
  process.env.IMAGE_AUTHENTICITY_ENABLED="off";process.env.DEEPAI_IMAGE_SCREENING_APPROVED="false";
  assert.equal((await postJson(path,USERS.worker,body)).status,503);
  process.env.DEEPAI_IMAGE_SCREENING_APPROVED="true";
  assert.equal((await postJson(path,USERS.reporter,body)).status,403);
  assert.equal((await postJson(path,USERS.otherWorker,body)).status,403);
  assert.equal((await postJson(path,USERS.worker,{...body,approvedImageTransfer:false})).status,400);
  assert.equal((await postJson(path,USERS.worker,{...body,publicId:foreign})).status,403);
  assert.equal((await postJson(path,USERS.worker,{...body,sha256:"a".repeat(64)})).status,409);
  assert.equal(providerCalls,0);
  const start=db.statements.length;
  const good=await postJson(path,USERS.worker,body);
  assert.equal(good.status,200,await good.clone().text());
  const response=await good.json();assert.equal(response.advisoryOnly,true);assert.equal(response.screening.status,"PASS");assert.equal(response.screening.sha256,digest);
  verdict="AI-generated";
  const rejected=await postJson(path,USERS.worker,body);assert.equal(rejected.status,200);assert.equal((await rejected.json()).screening.status,"SUSPECTED_SYNTHETIC");
  assert.equal(providerCalls,2);assert.ok(!db.attached.has(id));
  assert.ok(!db.statements.slice(start).some(x=>/INSERT INTO dbo\."ImageAuthenticityChecks"|UPDATE "dbo"\."WorkOrders"|INSERT INTO "dbo"\."WorkOrderImages"/.test(x.sql)));
 }finally{globalThis.fetch=previous;process.env.IMAGE_AUTHENTICITY_ENABLED="off";delete process.env.DEEPAI_IMAGE_SCREENING_APPROVED;}
});
