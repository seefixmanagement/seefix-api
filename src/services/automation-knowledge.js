import {createHash} from "node:crypto";
import {ApiError} from "../errors.js";
const fail=(m,status=400,code="VALIDATION_ERROR")=>{throw new ApiError(status,m,code);};
const clean=(v,n)=>{if(typeof v!=="string"||!v.trim()||v.trim().length>n)fail("Missing or oversized knowledge field.");return v.trim();};
const idOk=v=>typeof v==="string"&&/^[1-9][0-9]{0,18}$/.test(v)&&BigInt(v)<=9223372036854775807n;
const uuid=v=>typeof v==="string"&&/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);
export async function knowledgeReady(c){return (await c.query(`SELECT to_regclass('dbo."AutomationKnowledgeDocuments"') IS NOT NULL AND to_regclass('dbo."AutomationHistoricalKnowledge"') IS NOT NULL AS ready`)).rows[0]?.ready===true;}
async function supervisor(c,actor){
 await c.query("SELECT pg_advisory_xact_lock(83731007)");
 if(!await knowledgeReady(c))fail("Knowledge schema not installed.",503,"AUTOMATION_SCHEMA_NOT_READY");
 const u=(await c.query('SELECT "Id" FROM dbo."Users" WHERE "Id"=$1 AND "IsActive" AND "Role" IN (\'ADMIN\',\'MAINTENANCE_SUPERVISOR\') FOR SHARE',[actor])).rows[0];
 if(!u)fail("Authorized supervisor required.",403,"FORBIDDEN");
}
async function audit(c,actor,action,metadata){
 await c.query(`INSERT INTO dbo."AuditLogs" ("ActorUserId","ActorType","Action","EntityType","Metadata") VALUES ($1,'USER',$2,'AUTOMATION',$3::jsonb)`,[actor,action,JSON.stringify(metadata)]);
}
export function chunkDocument(value){
 const body=clean(value,60000).replace(/\r\n/g,"\n");
 const chunks=[];let current="";
 for(const paragraph of body.split(/\n\s*\n/)){
  for(const piece of paragraph.match(/[\s\S]{1,1400}/g)??[]){
   if(current.length+piece.length+2>1600){if(current.trim())chunks.push(current.trim());current="";}
   current+=(current?"\n\n":"")+piece;
  }
 }
 if(current.trim())chunks.push(current.trim());
 return chunks;
}
export async function ingestKnowledge(c,actor,b){
 await supervisor(c,actor);
 const source=clean(b.sourceKey,150),version=clean(b.version,150),title=clean(b.title,300),publisher=clean(b.publisher,300),rights=clean(b.rightsReference,1000);
 const url=clean(b.sourceUrl,1000);
 try{const u=new URL(url);if(u.protocol!=="https:"||u.username||u.password)throw Error();}catch{fail("HTTPS source reference required.");}
 if(!["PUBLIC_SUMMARY","AUTHORIZED_DOCUMENT"].includes(b.contentKind)||b.confirmRights!==true||b.confirmNoPersonalData!==true)fail("Confirm lawful reuse and data minimization.");
 const chunks=chunkDocument(b.body);
 if(b.contentKind==="PUBLIC_SUMMARY"&&b.body.length>2000)fail("Public summaries must be brief and original.");
 const hash=createHash("sha256").update(JSON.stringify({title,publisher,url,rights,kind:b.contentKind,chunks})).digest("hex");
 const old=(await c.query('SELECT "Id","ContentHash","RevokedAt" FROM dbo."AutomationKnowledgeDocuments" WHERE "SourceKey"=$1 AND "Version"=$2',[source,version])).rows[0];
 if(old){if(old.ContentHash===hash&&!old.RevokedAt)return {id:String(old.Id),unchanged:true};fail("Source version already exists. Use a new version.",409,"AUTOMATION_KNOWLEDGE_CONFLICT");}
 const d=(await c.query(`INSERT INTO dbo."AutomationKnowledgeDocuments" ("SourceKey","Version","Title","Publisher","SourceUrl","RightsReference","ContentKind","ContentHash","RecordedBy") VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING "Id"`,[source,version,title,publisher,url,rights,b.contentKind,hash,actor])).rows[0];
 for(let i=0;i<chunks.length;i++)await c.query('INSERT INTO dbo."AutomationKnowledgeChunks" ("DocumentId","Ordinal","Body") VALUES ($1,$2,$3)',[d.Id,i,chunks[i]]);
 await audit(c,actor,"AUTOMATION_KNOWLEDGE_INGEST",{id:String(d.Id),source,version,hash});
 return {id:String(d.Id),unchanged:false};
}
export async function revokeKnowledge(c,actor,id,kind){
 await supervisor(c,actor);if(!idOk(id)||!["DOCUMENT","HISTORY"].includes(kind))fail("Invalid reference.");
 const table=kind==="DOCUMENT"?"AutomationKnowledgeDocuments":"AutomationHistoricalKnowledge";
 const r=await c.query(`UPDATE dbo."${table}" SET "RevokedAt"=clock_timestamp() WHERE "Id"=$1 AND "RevokedAt" IS NULL RETURNING "Id"`,[id]);
 if(!r.rowCount)fail("Reference missing or revoked.",409,"AUTOMATION_KNOWLEDGE_CONFLICT");
 await audit(c,actor,"AUTOMATION_KNOWLEDGE_REVOKE",{id,kind});return {id,revoked:true};
}
export async function recordHistoricalKnowledge(c,actor,b){
 await supervisor(c,actor);
 if(!uuid(b.workOrderId)||b.confirmIndependentVerification!==true||b.confirmNoPersonalData!==true)fail("Independently verified completed work and deidentified summary required.");
 const summary=clean(b.summary,1600),reference=clean(b.evidenceReference,500);
 const w=(await c.query(`SELECT w."Id",w."Status",w."RouteType",w."ResolvedAt",r."Status" AS "ReportStatus",m."EffectiveCategory",dbo."AutomationCompletionRevision"(w."Id") AS revision
 FROM dbo."WorkOrders" w JOIN dbo."Reports" r ON r."Id"=w."ReportId" JOIN dbo."MaintenanceRequests" m ON m."Id"=w."MaintenanceRequestId" WHERE w."Id"=$1 FOR SHARE OF w,r,m`,[b.workOrderId])).rows[0];
 if(!w||w.Status!=="COMPLETED"||w.ReportStatus!=="RESOLVED"||!w.ResolvedAt||!w.EffectiveCategory||!["INTERNAL","PROCUREMENT"].includes(w.RouteType)||!w.revision||w.revision!==b.expectedRevision)fail("Completed source is missing or changed.",409,"AUTOMATION_KNOWLEDGE_STALE");
 const row=(await c.query(`INSERT INTO dbo."AutomationHistoricalKnowledge" ("WorkOrderId","SourceRevision","Category","Route","Summary","EvidenceReference","VerifiedBy") VALUES ($1,$2,$3,$4,$5,$6,$7) ON CONFLICT DO NOTHING RETURNING "Id"`,[w.Id,w.revision,w.EffectiveCategory,w.RouteType,summary,reference,actor])).rows[0];
 if(!row)fail("This completed revision was already recorded.",409,"AUTOMATION_KNOWLEDGE_CONFLICT");
 await audit(c,actor,"AUTOMATION_HISTORICAL_KNOWLEDGE",{id:String(row.Id),workOrderId:w.Id,revision:w.revision});return {id:String(row.Id)};
}
export async function retrieveKnowledge(c,term,limit=6){
 if(!await knowledgeReady(c))return {available:false,advisoryOnly:true,documents:[],history:[]};
 term=clean(term,300);if(!Number.isInteger(limit)||limit<1||limit>10)fail("Limit must be 1–10.");
 const docs=(await c.query(`WITH q AS (SELECT plainto_tsquery('english',$1) AS term)
 SELECT d."Id"::text AS id,d."Title" AS title,d."Publisher" AS publisher,d."Version" AS version,d."SourceUrl" AS "sourceUrl",d."RightsReference" AS "rightsReference",k."Ordinal" AS ordinal,k."Body" AS excerpt,ts_rank_cd(k."SearchVector",q.term) AS rank
 FROM dbo."AutomationKnowledgeChunks" k JOIN dbo."AutomationKnowledgeDocuments" d ON d."Id"=k."DocumentId" CROSS JOIN q
 WHERE d."RevokedAt" IS NULL AND k."SearchVector" @@ q.term ORDER BY rank DESC,d."Id",k."Ordinal" LIMIT $2`,[term,limit])).rows;
 const history=(await c.query(`WITH q AS (SELECT plainto_tsquery('english',$1) AS term)
 SELECT h."Id"::text AS id,h."Category" AS category,h."Route" AS route,h."Summary" AS excerpt,h."VerifiedAt" AS "verifiedAt",ts_rank_cd(h."SearchVector",q.term) AS rank
 FROM dbo."AutomationHistoricalKnowledge" h JOIN dbo."WorkOrders" w ON w."Id"=h."WorkOrderId" AND w."Status"='COMPLETED'
 JOIN dbo."Reports" r ON r."Id"=w."ReportId" AND r."Status"='RESOLVED'
 JOIN dbo."Users" u ON u."Id"=h."VerifiedBy" AND u."IsActive" AND u."Role" IN ('ADMIN','MAINTENANCE_SUPERVISOR') CROSS JOIN q
 WHERE h."RevokedAt" IS NULL AND h."SourceRevision"=dbo."AutomationCompletionRevision"(w."Id") AND h."SearchVector" @@ q.term ORDER BY rank DESC,h."Id" LIMIT $2`,[term,limit])).rows;
 return {available:true,advisoryOnly:true,documents:docs,history};
}
