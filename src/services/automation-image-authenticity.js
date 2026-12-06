import { createHash } from "node:crypto";
import { ApiError } from "../errors.js";
import { query } from "../database.js";
import { config } from "../config.js";
const LIMIT=10*1024*1024;
const BATCH_BUDGET_MS=40000;
const BATCH_CONCURRENCY=3;
const sha=bytes=>createHash("sha256").update(bytes).digest("hex");
export function authenticityEnforced(env=process.env){
 const mode=env.IMAGE_AUTHENTICITY_ENABLED??"off";
 if(!["off","enforce"].includes(mode))throw new ApiError(503,"Invalid image screening configuration.","IMAGE_SCREENING_UNAVAILABLE");
 return mode==="enforce";
}
export function detectorSettings(env=process.env){
 if(!authenticityEnforced(env))return null;
 let url;
 try{url=new URL(env.IMAGE_DETECTOR_URL);}catch{throw new ApiError(503,"Image screening is not configured.","IMAGE_SCREENING_UNAVAILABLE");}
 const key=env.IMAGE_DETECTOR_KEY,version=env.IMAGE_DETECTOR_VERSION,timeout=Number(env.IMAGE_DETECTOR_TIMEOUT_MS||10000);
 if(url.protocol!=="https:"||url.username||url.password||url.hash||url.search||typeof key!=="string"||key.length<16||typeof version!=="string"||!version.trim()||version.length>150||!Number.isInteger(timeout)||timeout<1000||timeout>20000)throw new ApiError(503,"Image screening is not configured.","IMAGE_SCREENING_UNAVAILABLE");
 return {url:url.toString(),key,version,timeout};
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
export async function detectImage(bytes,settings,{fetcher=fetch,signal}={}){
 const digest=sha(bytes),mime=imageMime(bytes);
 if(bytes.length>LIMIT)throw new ApiError(413,"Image exceeds screening size limit.","FILE_TOO_LARGE");
 try{
  const response=await fetcher(settings.url,{method:"POST",redirect:"error",signal:signal?AbortSignal.any([signal,AbortSignal.timeout(settings.timeout)]):AbortSignal.timeout(settings.timeout),headers:{"Authorization":"Bearer "+settings.key,"Content-Type":mime,"X-Image-SHA256":digest,"X-Detector-Version":settings.version},body:bytes});
  if(!String(response.headers.get("content-type")||"").toLowerCase().includes("application/json"))throw Error("Invalid provider response");
  const data=JSON.parse((await readBounded(response,16384)).toString("utf8"));
  if(data.sha256!==digest||data.version!==settings.version||!["PASS","SUSPECTED_SYNTHETIC","INCONCLUSIVE"].includes(data.status)||!(data.score==null||typeof data.score==="number"&&Number.isFinite(data.score)&&data.score>=0&&data.score<=1))throw Error("Invalid provider verdict");
  return {sha256:digest,status:data.status,score:data.score??null,version:settings.version};
 }catch{return {sha256:digest,status:"UNAVAILABLE",score:null,version:settings.version};}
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
export async function screenUploads(user,purpose,resources,{env=process.env,fetcher=fetch,q=query,cloudName=config.cloudinaryCloudName,declaredDigests=null}={}){
 const settings=detectorSettings(env);
 if(!settings)return [];
 if(!["report-image","completion-image"].includes(purpose)||!Array.isArray(resources)||resources.length<1||resources.length>5)throw new ApiError(400,"Valid image evidence batch required.","VALIDATION_ERROR");
 if(declaredDigests&&(!Array.isArray(declaredDigests)||declaredDigests.length!==resources.length||declaredDigests.some(d=>typeof d!=="string"||!/^[0-9a-f]{64}$/.test(d))))throw new ApiError(400,"Invalid image digest list.","VALIDATION_ERROR");
 // Validate every reference before any external transfer.
 const urls=resources.map(r=>originalImageUrl(r,cloudName));
 const deadline=AbortSignal.timeout(BATCH_BUDGET_MS);
 const unavailable=()=>new ApiError(503,"Image screening unavailable. Retry later.","IMAGE_SCREENING_UNAVAILABLE");
 const checks=[];
 async function screen(i){
  const r=resources[i];let bytes;
  try{
   deadline.throwIfAborted();
   const response=await fetcher(urls[i],{method:"GET",redirect:"error",signal:AbortSignal.any([deadline,AbortSignal.timeout(settings.timeout)])});
   bytes=await readBounded(response,LIMIT);
   if(bytes.length!==Number(r.bytes))throw Error("Original size mismatch");
  }catch{throw new ApiError(503,"Original image could not be verified. Retry or replace it.","IMAGE_SCREENING_UNAVAILABLE");}
  if(declaredDigests&&sha(bytes)!==declaredDigests[i])throw new ApiError(409,"Uploaded original differs from the submitted image digest.","IMAGE_DIGEST_MISMATCH");
  deadline.throwIfAborted();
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
   const result=outcome.value;
  const row=(await q(`INSERT INTO dbo."ImageAuthenticityChecks" ("UserId","Purpose","AssetId","PublicId","AssetVersion","Sha256","ProviderVersion","Status","Score") VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING "Id"`,[user.id,purpose,r.asset_id,r.public_id,Number(r.version),result.sha256,result.version,result.status,result.score])).rows[0];
  if(!row?.Id)throw new ApiError(503,"Screening evidence could not be persisted.","IMAGE_SCREENING_UNAVAILABLE");
  if(result.status!=="PASS"){
   if(result.status==="UNAVAILABLE")throw new ApiError(503,"Image screening unavailable. Retry later.","IMAGE_SCREENING_UNAVAILABLE");
   if(result.status==="SUSPECTED_SYNTHETIC")throw new ApiError(422,"Image may be synthetic. Replace it with original photographic evidence.","IMAGE_SUSPECTED_SYNTHETIC");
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
