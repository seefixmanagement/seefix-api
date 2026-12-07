import test from "node:test";
import assert from "node:assert/strict";
import {inspectImageQuality,measureQuality,reviewRequested} from "../src/services/image-quality.js";
import {qualityFixture} from "./helpers/quality-fixture.js";
import {detectImage,detectorSettings,screenUploads} from "../src/services/automation-image-authenticity.js";
test("independent synthetic fixtures: JPEG PNG WebP detail passes; darkness and flat texture warn",async()=>{
 for(const format of ["jpeg","png","webp"]){
  const ok=await inspectImageQuality(await qualityFixture({format}));assert.equal(ok.status,"PASS",JSON.stringify(ok));
  const dark=await inspectImageQuality(await qualityFixture({format,dark:true}));assert.ok(dark.reasons.includes("TOO_DARK"));
  const flat=await inspectImageQuality(await qualityFixture({format,flat:true}));assert.ok(flat.reasons.includes("TOO_BLURRY"));
 }
 await assert.rejects(inspectImageQuality(Buffer.from([255,216,255])));
});
test("quality gate skips DeepAI; invalid encoded bytes fail; review does not create trusted records",async()=>{
 const env={IMAGE_AUTHENTICITY_ENABLED:"enforce",DEEPAI_IMAGE_SCREENING_APPROVED:"true"},bytes=await qualityFixture({dark:true});
 const settings=detectorSettings(env);let calls=0;const fetcher=async(_url,o)=>{if(o.method==="GET")return new Response(bytes);calls++;throw Error("unexpected");};
 const result=await detectImage(bytes,settings,{fetcher});assert.equal(result.status,"INCONCLUSIVE");assert.equal(result.quality.status,"REVIEW");assert.equal(calls,0);
 const resource={asset_id:"a",public_id:"fixture/a",version:1,format:"jpg",resource_type:"image",bytes:bytes.length};
 const q=async()=>({rows:[{Id:"1"}]});
 await assert.rejects(screenUploads({id:"u"},"report-image",[resource],{env,cloudName:"demo",fetcher,q}),{code:"IMAGE_QUALITY_REVIEW_REQUIRED"});
 assert.deepEqual(await screenUploads({id:"u"},"report-image",[resource],{env,cloudName:"demo",fetcher,reviewOnly:true,q:()=>{throw Error("must not create PASS evidence");}}),[]);
 assert.equal(calls,0);
 assert.equal(reviewRequested("true"),true);assert.equal(reviewRequested("false"),false);assert.throws(()=>reviewRequested("1"));
});
