import { createHash } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { ApiError } from "../errors.js";
import { query } from "../database.js";
import { config } from "../config.js";
import { inspectImageQuality } from "./image-quality.js";
const LIMIT=10*1024*1024;
const BATCH_BUDGET_MS=40000;
const BATCH_CONCURRENCY=3;
const sha=bytes=>createHash("sha256").update(bytes).digest("hex");
export function authenticityEnforced(env=process.env){
 const mode=env.IMAGE_AUTHENTICITY_ENABLED??"off";
 if(!["off","enforce"].includes(mode))throw new ApiError(503,"Invalid image screening configuration.","IMAGE_SCREENING_UNAVAILABLE");
 return mode==="enforce";
}
// Adapter revision, NOT a claimed DeepAI model release. Old custom-provider PASS records are not current evidence.
export const DEEPAI_SCREENING_VERSION="deepai-upload-query-v2-quality";
export const DEEPAI_UPLOAD="https://api.deepai.org/ai-image-detector-upload";
export const DEEPAI_QUERY="https://api.deepai.org/ai-image-detector-query";
const DEEPAI_TIMEOUT_MS=30000;
const POLL_MS=1000;
let retryAt=0;
export function detectorSettings(env=process.env){
 if(!authenticityEnforced(env))return null;
 return approvedDetectorSettings(env);
}
// Advisory screening is separately authorized; enforcement OFF does not grant provider access.
export function approvedDetectorSettings(env=process.env){
 if(env.DEEPAI_IMAGE_SCREENING_APPROVED!=="true")throw new ApiError(503,"DeepAI screening is not approved/configured.","IMAGE_SCREENING_UNAVAILABLE");
 const key=env.DEEPAI_API_KEY??"";
 if(typeof key!=="string"||key.length>512||/[\r\n]/.test(key))throw new ApiError(503,"Invalid DeepAI configuration.","IMAGE_SCREENING_UNAVAILABLE");
 return {key,version:DEEPAI_SCREENING_VERSION,timeout:DEEPAI_TIMEOUT_MS};
}
async function readBounded(response,max){
 if(!response.ok||!response.body)throw Error("Invalid response");
 const length=Number(response.headers.get("content-length")||0);
 if(length>max)throw Error("Response too large");
 const reader=response.body.getReader(),parts=[];let n=0;
 try{for(;;){const {done,value}=await reader.read();if(done)break;n+=value.byteLength;if(n>max)throw Error("Response too large");parts.push(Buffer.from(value));}}finally{await reader.cancel().catch(()=>{});}
 return Buffer.concat(parts);
}
function imageMime(bytes){
 if(bytes.length>=3&&bytes[0]===255&&bytes[1]===216&&bytes[2]===255)return "image/jpeg";
 if(bytes.length>=8&&bytes.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10])))return "image/png";
 if(bytes.length>=12&&bytes.toString("ascii",0,4)==="RIFF"&&bytes.toString("ascii",8,12)==="WEBP")return "image/webp";
 throw new ApiError(415,"Image bytes are not a supported JPEG, PNG or WebP.","UNSUPPORTED_IMAGE_TYPE");
}
const obj=v=>v!==null&&typeof v==="object"&&!Array.isArray(v)?v:{};
const percent=v=>typeof v==="number"&&Number.isFinite(v)&&v>=0&&v<=100?v:null;
export function interpretDeepAI(body){
 const response=obj(body),details=obj(response.result_details),status=String(response.status??"").toLowerCase();
 if(details.is_valid===false)return {status:"INCONCLUSIVE",score:null};
 if(["pending","analyzing","queued","processing","running"].includes(status))return null;
 if(status!=="done")return {status:"UNAVAILABLE",score:null};
 const label=typeof details.final_result==="string"?details.final_result.trim().toLowerCase().replace(/[_-]/g," ").replace(/\s+/g," "):"";
 const ai=percent(response.result),confidence=percent(details.final_label_confidence),valid=details.is_valid===true&&!details.error_message;
 return {status:valid&&label==="real"&&ai!==null&&confidence!==null?"PASS":valid&&["ai","ai generated","fake","synthetic","ai generated image"].includes(label)?"SUSPECTED_SYNTHETIC":"INCONCLUSIVE",score:ai===null?null:ai/100};
}
function retryTime(value){
 const seconds=value==null||value===""?NaN:Number(value);
 const time=Number.isFinite(seconds)?Date.now()+Math.max(0,seconds)*1000:Date.parse(value??"");
 return Math.max(Date.now()+1000,Number.isFinite(time)?time:Date.now()+30000);
}
export async function detectImage(bytes,settings,{fetcher=fetch,signal,wait=(ms,s)=>sleep(ms,undefined,{signal:s})}={}){
 const digest=sha(bytes),mime=imageMime(bytes);
 if(bytes.length>LIMIT)throw new ApiError(413,"Image exceeds screening size limit.","FILE_TOO_LARGE");
 const unavailable={sha256:digest,status:"UNAVAILABLE",score:null,version:DEEPAI_SCREENING_VERSION};
 if(settings?.version!==DEEPAI_SCREENING_VERSION)return unavailable;
 let quality;try{quality=await inspectImageQuality(bytes);}catch{throw new ApiError(415,"Image cannot be decoded safely. Choose a different original photo.","INVALID_IMAGE_QUALITY");}
 if(quality.status!=="PASS")return {...unavailable,status:"INCONCLUSIVE",quality};
 const active=signal?AbortSignal.any([signal,AbortSignal.timeout(settings.timeout)]):AbortSignal.timeout(settings.timeout);
 async function request(url,body,json=false){
  active.throwIfAborted();
  if(Date.now()<retryAt)throw Error("DeepAI rate limited");
  const response=await fetcher(url,{method:"POST",redirect:"error",signal:active,headers:{Accept:"application/json",...(json?{"Content-Type":"application/json"}:{}),...(settings.key?{"api-key":settings.key}:{})},body});
  if(response.status===429){retryAt=Math.max(retryAt,retryTime(response.headers.get("Retry-After")));throw Error("DeepAI rate limited");}
  if(!String(response.headers.get("content-type")||"").toLowerCase().includes("application/json"))throw Error("Invalid provider response");
  return obj(JSON.parse((await readBounded(response,16384)).toString("utf8")));
 }
 try{
  const form=new FormData();
  form.append("image",new Blob([bytes],{type:mime}),"evidence."+(mime==="image/png"?"png":mime==="image/webp"?"webp":"jpg"));
  for(const flag of ["generate_preview","generate_analysis_details","generate_heatmap"])form.append(flag,"false");
  const uploaded=await request(DEEPAI_UPLOAD,form),id=uploaded.id;
  if(typeof id!=="string"||!id.trim()||id.length>256)throw Error("Missing DeepAI job ID");
  while(!active.aborted){
   const result=await request(DEEPAI_QUERY,JSON.stringify({id}),true);
   if(result.id!==id)throw Error("Unexpected DeepAI job ID");
   const verdict=interpretDeepAI(result);
   if(verdict)return {...verdict,sha256:digest,version:DEEPAI_SCREENING_VERSION,quality};
   await wait(POLL_MS,active);
  }
 }catch{}
 return {...unavailable,quality};
}
// Only the versioned original from our configured Cloudinary account can be fetched.
// No caller-supplied URL, transforms, redirects, or unversioned assets are accepted.
export function originalImageUrl(resource,cloudName=config.cloudinaryCloudName){
 const {asset_id,public_id,version,format,resource_type,bytes}=resource??{};
 if(typeof asset_id!=="string"||!asset_id||typeof public_id!=="string"||!public_id||!Number.isSafeInteger(Number(version))||Number(version)<=0||resource_type!=="image"||!["jpg","png","webp"].includes(format)||!Number.isSafeInteger(Number(bytes))||Number(bytes)<=0||Number(bytes)>LIMIT||!cloudName)throw new ApiError(409,"Versioned original image metadata is required.","IMAGE_SCREENING_UNAVAILABLE");
 const segments=public_id.split("/");
 if(segments.some(s=>!s||s==="."||s===".."))throw new ApiError(400,"Invalid image reference.","VALIDATION_ERROR");
 return "https://res.cloudinary.com/"+encodeURIComponent(cloudName)+"/image/upload/v"+Number(version)+"/"+segments.map(encodeURIComponent).join("/")+"."+format;
}
async function readOriginal(resource,url,digest,fetcher,deadline){
 let bytes;
 try{
  deadline.throwIfAborted();
  const response=await fetcher(url,{method:"GET",redirect:"error",signal:AbortSignal.any([deadline,AbortSignal.timeout(10000)])});
  bytes=await readBounded(response,LIMIT);
  if(bytes.length!==Number(resource.bytes))throw Error("Original size mismatch");
 }catch{throw new ApiError(503,"Original image could not be verified. Retry or replace it.","IMAGE_SCREENING_UNAVAILABLE");}
 if(digest&&sha(bytes)!==digest)throw new ApiError(409,"Uploaded original differs from the submitted image digest.","IMAGE_DIGEST_MISMATCH");
 deadline.throwIfAborted();
 return bytes;
}
// One owned, pending original; advisory verdict only. Never creates or binds an authenticity check.
export async function previewImage(resource,digest,{env=process.env,fetcher=fetch,cloudName=config.cloudinaryCloudName,signal}={}){
 if(typeof digest!=="string"||!/^[0-9a-f]{64}$/.test(digest))throw new ApiError(400,"Valid SHA-256 image digest required.","VALIDATION_ERROR");
 const settings=approvedDetectorSettings(env);
 const deadline=signal?AbortSignal.any([signal,AbortSignal.timeout(BATCH_BUDGET_MS)]):AbortSignal.timeout(BATCH_BUDGET_MS);
 const bytes=await readOriginal(resource,originalImageUrl(resource,cloudName),digest,fetcher,deadline);
 return detectImage(bytes,settings,{fetcher,signal:deadline});
}
export async function screenUploads(user,purpose,resources,{env=process.env,fetcher=fetch,q=query,cloudName=config.cloudinaryCloudName,declaredDigests=null,reviewOnly=false}={}){
 // Explicit human-review submissions never produce a trusted PASS record, even if the detector would pass.
 const settings=reviewOnly?null:detectorSettings(env);
 if(!settings&&!reviewOnly)return [];
 if(!["report-image","completion-image"].includes(purpose)||!Array.isArray(resources)||resources.length<1||resources.length>5)throw new ApiError(400,"Valid image evidence batch required.","VALIDATION_ERROR");
 if(declaredDigests&&(!Array.isArray(declaredDigests)||declaredDigests.length!==resources.length||declaredDigests.some(d=>typeof d!=="string"||!/^[0-9a-f]{64}$/.test(d))))throw new ApiError(400,"Invalid image digest list.","VALIDATION_ERROR");
 // Validate every reference before any external transfer.
 const urls=resources.map(r=>originalImageUrl(r,cloudName));
 const deadline=AbortSignal.timeout(BATCH_BUDGET_MS);
 const unavailable=()=>new ApiError(503,"Image screening unavailable. Retry later.","IMAGE_SCREENING_UNAVAILABLE");
 const checks=[];
 async function screen(i){
  const bytes=await readOriginal(resources[i],urls[i],declaredDigests?.[i],fetcher,deadline);
  if(reviewOnly){imageMime(bytes);try{await inspectImageQuality(bytes);}catch{throw new ApiError(415,"Image cannot be decoded safely. Choose a different original photo.","INVALID_IMAGE_QUALITY");}return null;}
  return detectImage(bytes,settings,{fetcher,signal:deadline});
 }
 for(let offset=0;offset<resources.length;offset+=BATCH_CONCURRENCY){
  if(deadline.aborted)throw unavailable();
  const indices=Array.from({length:Math.min(BATCH_CONCURRENCY,resources.length-offset)},(_,i)=>offset+i);
  const outcomes=await Promise.allSettled(indices.map(screen));
  // Preserve original ordering and persist verdicts before allowing a bind.
  // No later wave starts after a rejection; never automatically retry a provider.
  for(let j=0;j<indices.length;j++){
   const r=resources[indices[j]],outcome=outcomes[j];
   if(outcome.status==="rejected")throw outcome.reason instanceof ApiError?outcome.reason:unavailable();
   if(reviewOnly)continue;
   const result=outcome.value;
  const row=(await q(`INSERT INTO dbo."ImageAuthenticityChecks" ("UserId","Purpose","AssetId","PublicId","AssetVersion","Sha256","ProviderVersion","Status","Score") VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING "Id"`,[user.id,purpose,r.asset_id,r.public_id,Number(r.version),result.sha256,result.version,result.status,result.score])).rows[0];
  if(!row?.Id)throw new ApiError(503,"Screening evidence could not be persisted.","IMAGE_SCREENING_UNAVAILABLE");
  if(result.status!=="PASS"){
   if(result.quality?.status==="REVIEW")throw new ApiError(422,"Photo is too dark or blurry. Retake it or explicitly request human evidence review.","IMAGE_QUALITY_REVIEW_REQUIRED");
   if(result.status==="UNAVAILABLE")throw new ApiError(503,"Image screening unavailable. Retry later.","IMAGE_SCREENING_UNAVAILABLE");
   if(result.status==="SUSPECTED_SYNTHETIC")throw new ApiError(422,"Image may be synthetic. Replace it or explicitly request human evidence review.","IMAGE_SUSPECTED_SYNTHETIC");
   throw new ApiError(422,"Image screening inconclusive. Replace the image or seek review.","IMAGE_SCREENING_INCONCLUSIVE");
  }
  checks.push({id:row.Id,assetId:r.asset_id,publicId:r.public_id,version:Number(r.version),sha256:result.sha256,providerVersion:result.version});
  }
 }
 if(deadline.aborted)throw unavailable();
 return checks;
}
export async function bindImageChecks(c,user,purpose,entityId,resources,checks,{env=process.env}={}){
 const settings=detectorSettings(env);
 if(!settings)return;
 if(!resources.length||checks.length!==resources.length)throw new ApiError(409,"Every image requires a server screening record.","IMAGE_SCREENING_REQUIRED");
 for(let i=0;i<resources.length;i++){
  const r=resources[i],k=checks[i];
  if(!k||k.assetId!==r.asset_id||k.publicId!==r.public_id||k.version!==Number(r.version)||k.providerVersion!==settings.version||typeof k.sha256!=="string"||!/^[0-9a-f]{64}$/.test(k.sha256))throw new ApiError(409,"Screening asset changed.","IMAGE_SCREENING_REQUIRED");
  const result=await c.query(`UPDATE dbo."ImageAuthenticityChecks" SET "EntityId"=$1,"BoundAt"=clock_timestamp() WHERE "Id"=$2 AND "UserId"=$3 AND "Purpose"=$4 AND "AssetId"=$5 AND "PublicId"=$6 AND "AssetVersion"=$7 AND "Status"='PASS' AND "EntityId" IS NULL AND "Sha256"=$8 AND "ProviderVersion"=$9`,[entityId,k.id,user.id,purpose,k.assetId,k.publicId,k.version,k.sha256,settings.version]);
  if(result.rowCount!==1)throw new ApiError(409,"Screening record missing or already used.","IMAGE_SCREENING_REQUIRED");
 }
}
