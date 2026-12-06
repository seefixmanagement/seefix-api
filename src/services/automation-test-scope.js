// Explicitly scoped regression grants. Global execution remains SHADOW/off.
export function isTestApproval(reference){return typeof reference==="string"&&reference.startsWith("REGRESSION TEST:");}

export function isTestAccount(email){return typeof email==="string"&&/^regression-[a-z0-9._-]{1,70}@seefix\.local$/i.test(email);}

export function isTestReport(row){
 const id=row?.clientReportId;
 return row?.role==="REPORTER"&&row?.active===true&&isTestAccount(row.email)&&typeof id==="string"&&/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(id)&&typeof row.description==="string"&&row.description.startsWith("REGRESSION TEST "+id+" | ");
}

export function validateTestGrant(input,now=Date.now()){
 if(!input||typeof input!=="object"||Array.isArray(input)||input.confirmTestOnly!==true||!isTestApproval(input.approvalReference)||input.approvalReference.length>500)throw Error("Explicit regression-only approval required.");
 const ids=input.reportIds;
 if(!Array.isArray(ids)||ids.length<1||ids.length>10||ids.some(id=>typeof id!=="string"||!/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(id))||new Set(ids.map(id=>id.toLowerCase())).size!==ids.length)throw Error("Provide 1–10 distinct test report UUIDs.");
 const paths=input.paths;
 if(!Array.isArray(paths)||!paths.length||new Set(paths).size!==paths.length||paths.some(p=>!["ROUTING","DISPATCH","COMPLETION"].includes(p)))throw Error("Only routing, internal dispatch and completion test paths allowed.");
 const expiry=Date.parse(input.expiresAt);
 if(typeof input.expiresAt!=="string"||!Number.isFinite(expiry)||expiry<=now||expiry>now+3600000)throw Error("Test grant must expire within one hour.");
 const grantId=input.grantId;
 if(grantId!==undefined&&(typeof grantId!=="string"||!/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(grantId)))throw Error("Invalid regression grant identity.");
 return {reportIds:ids.map(id=>id.toLowerCase()),paths:[...paths],approvalReference:input.approvalReference,expiresAt:new Date(expiry).toISOString(),...(grantId?{grantId:grantId.toLowerCase()}:{})};
}

export function grantAllows(grant,task,reportId,now=Date.now()){
 return !!grant&&isTestApproval(grant.approvalReference)&&Array.isArray(grant.reportIds)&&grant.reportIds.includes(String(reportId).toLowerCase())&&Array.isArray(grant.paths)&&grant.paths.includes(task)&&Date.parse(grant.expiresAt)>now;
}
export async function testReportIdentity(c,id){
 return (await c.query(`SELECT r."Id" AS id,to_jsonb(r)->>'Description' AS description,to_jsonb(r)->>'ClientReportId' AS "clientReportId",u."Role" AS role,u."Email" AS email,u."IsActive" AS active
 FROM dbo."Reports" r JOIN dbo."Users" u ON u."Id"::text=to_jsonb(r)->>'ReporterId' WHERE r."Id"=$1 FOR SHARE OF r,u`,[id])).rows[0];
}
export async function effectiveTestControl(c,control,job,matrix){
 const grant=control?.TestExecution;
 if(control?.Mode!=="SHADOW"||["RoutingEnabled","InternalDispatchEnabled","ExternalDispatchEnabled","HybridDispatchEnabled","CompletionEnabled"].some(k=>control[k]!==false)||!grant||!matrix||String(matrix.Id)!==grant.approvalId||matrix.ApprovalReference!==grant.approvalReference||Date.parse(matrix.ExpiresAt)<Date.parse(grant.expiresAt))return null;
 if(!["ROUTING","DISPATCH","COMPLETION"].includes(job.TaskType))return null;
 const reportId=job.TaskType==="ROUTING"?job.EntityId:(await c.query('SELECT "ReportId" FROM dbo."WorkOrders" WHERE "Id"=$1',[job.EntityId])).rows[0]?.ReportId;
 if(!grantAllows(grant,job.TaskType,reportId)||!isTestReport(await testReportIdentity(c,reportId)))return null;
 const actor=(await c.query('SELECT "Role","IsActive","Email" FROM dbo."Users" WHERE "Id"=$1 FOR SHARE',[grant.approvedBy])).rows[0];
 if(!actor?.IsActive||actor.Role!=="ADMIN"||String(actor.Email).toLowerCase()!=="admin.test@seefix.local")return null;
 return {...control,Mode:"AUTONOMOUS",active:true,role:"ADMIN",ApprovedBy:grant.approvedBy,ApprovalReference:grant.approvalReference,ExpiresAt:grant.expiresAt,RoutingEnabled:grant.paths.includes("ROUTING"),InternalDispatchEnabled:grant.paths.includes("DISPATCH"),CompletionEnabled:grant.paths.includes("COMPLETION"),ExternalDispatchEnabled:false,HybridDispatchEnabled:false,TestOnly:true};
}
