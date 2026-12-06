import {Router} from "express";
import {readFile} from "node:fs/promises";
import {query,withTransaction} from "../database.js";
import {requireAuth,requireRoles} from "../middleware/auth.js";
import {ApiError} from "../errors.js";
import {knowledgeReady,ingestKnowledge,revokeKnowledge,recordHistoricalKnowledge,retrieveKnowledge} from "../services/automation-knowledge.js";
const router=Router();
router.use(requireAuth,requireRoles("ADMIN","MAINTENANCE_SUPERVISOR","MAINTENANCE_STAFF"));
const supervisor=requireRoles("ADMIN","MAINTENANCE_SUPERVISOR");
router.get("/catalog",async(req,res,next)=>{try{
 const q=typeof req.query.q==="string"?req.query.q.trim().toLowerCase():null;
 if(q===null||q.length>200)throw new ApiError(400,"Search term must be at most 200 characters.","VALIDATION_ERROR");
 const catalog=JSON.parse(await readFile(new URL("../../docs/automation-defect-catalog-draft-v2.json",import.meta.url),"utf8"));
 const items=catalog.items.filter(x=>!q||[x.defectCode.replaceAll("_"," "),x.category,x.observation,x.conditions,x.reviewFocus,x.capability].filter(Boolean).join(" ").toLowerCase().includes(q));
 res.set("Cache-Control","no-store");res.json({version:catalog.version,status:catalog.status,advisoryOnly:true,total:items.length,items:items.slice(0,25)});
}catch(e){next(e);}});
router.get("/search",async(req,res,next)=>{try{
 res.set("Cache-Control","no-store");res.json(await retrieveKnowledge({query},req.query.q,req.query.limit===undefined?6:Number(req.query.limit)));
}catch(e){next(e);}});
router.get("/manage",supervisor,async(_req,res,next)=>{try{
 res.set("Cache-Control","no-store");if(!await knowledgeReady({query}))return res.json({available:false,documents:[],history:[],candidates:[]});
 const [documents,history,candidates]=await Promise.all([
 query('SELECT "Id"::text AS id,"Title","Publisher","Version","SourceUrl","RevokedAt" FROM dbo."AutomationKnowledgeDocuments" ORDER BY "Id" DESC LIMIT 100'),
 query('SELECT "Id"::text AS id,"Category","Route","Summary","VerifiedAt","RevokedAt" FROM dbo."AutomationHistoricalKnowledge" ORDER BY "Id" DESC LIMIT 100'),
 query(`SELECT w."Id" AS id,w."WorkOrderNo" AS reference,m."EffectiveCategory" AS category,w."RouteType" AS route,dbo."AutomationCompletionRevision"(w."Id") AS revision
 FROM dbo."WorkOrders" w JOIN dbo."Reports" r ON r."Id"=w."ReportId" AND r."Status"='RESOLVED'
 JOIN dbo."MaintenanceRequests" m ON m."Id"=w."MaintenanceRequestId"
 WHERE w."Status"='COMPLETED' AND w."ResolvedAt" IS NOT NULL AND m."EffectiveCategory" IS NOT NULL
 AND NOT EXISTS(SELECT 1 FROM dbo."AutomationHistoricalKnowledge" h WHERE h."WorkOrderId"=w."Id" AND h."SourceRevision"=dbo."AutomationCompletionRevision"(w."Id"))
 ORDER BY w."ResolvedAt" DESC LIMIT 100`)]);
 res.json({available:true,documents:documents.rows,history:history.rows,candidates:candidates.rows});
}catch(e){next(e);}});
router.post("/documents",supervisor,async(req,res,next)=>{try{
 res.status(201).json(await withTransaction(req.user.id,c=>ingestKnowledge(c,req.user.id,req.body??{})));
}catch(e){next(e);}});
router.post("/public-references",supervisor,async(req,res,next)=>{try{
 if(req.body?.confirmRights!==true||req.body?.confirmNoPersonalData!==true)throw new ApiError(400,"Confirm reference summary reuse and data minimization.","VALIDATION_ERROR");
 const registry=JSON.parse(await readFile(new URL("../../docs/automation-public-knowledge-sources.json",import.meta.url),"utf8"));
 const sources=registry.sources.filter(s=>["procedure_reference","competency_reference","technical_reference"].includes(s.kind));
 const items=await withTransaction(req.user.id,async c=>{
 const result=[];for(const s of sources)result.push(await ingestKnowledge(c,req.user.id,{sourceKey:s.id,version:s.version,title:s.title,publisher:s.publisher,sourceUrl:s.url,rightsReference:s.rights,contentKind:"PUBLIC_SUMMARY",body:s.title+". "+s.use,confirmRights:true,confirmNoPersonalData:true}));return result;
 });res.json({items,advisoryOnly:true});
}catch(e){next(e);}});
router.post("/history",supervisor,async(req,res,next)=>{try{
 res.status(201).json(await withTransaction(req.user.id,c=>recordHistoricalKnowledge(c,req.user.id,req.body??{})));
}catch(e){next(e);}});
router.delete("/:kind/:id",supervisor,async(req,res,next)=>{try{
 res.json(await withTransaction(req.user.id,c=>revokeKnowledge(c,req.user.id,req.params.id,req.params.kind)));
}catch(e){next(e);}});
export default router;
