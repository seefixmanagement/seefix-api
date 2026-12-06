// The reservation is authoritative for crew read access, not a user-editable roster.
import { query } from "../database.js";
import { ApiError } from "../errors.js";
import { currentExternalDispatch } from "./automation-external-dispatch.js";
export async function reservationSchemaReady(db={query}){
 return (await db.query(`SELECT to_regclass('dbo."DispatchReservations"') IS NOT NULL AS ready`)).rows[0]?.ready===true;
}
export async function workOrderAccess(id,user,{readOnly=false,db={query}}={}){
 const wo=(await db.query('SELECT * FROM "dbo"."WorkOrders" WHERE "Id"=$1',[id])).rows[0];
 if(!wo)throw new ApiError(404,"Work Order was not found.","WORK_ORDER_NOT_FOUND");
 if(user.role!=="WORKER"||String(wo.ResponsibleLeadUserId||"")===String(user.id))return {workOrder:wo,accessMode:"OPERATE"};
 const external=await currentExternalDispatch(db,id);
 if(external?.CoordinatorUserId===user.id&&!["COMPLETED","CANCELLED"].includes(wo.Status)){
  if(external.Status==="ACKNOWLEDGED"||readOnly)return {workOrder:wo,accessMode:external.Status==="ACKNOWLEDGED"?"OPERATE":"COORDINATE"};
 }
 if(readOnly&&await reservationSchemaReady(db)){
  const active=(await db.query(`SELECT 1 FROM dbo."DispatchReservations" r JOIN dbo."WorkOrders" w ON w."Id"=r."WorkOrderId"
   WHERE r."WorkOrderId"=$1 AND r."UserId"=$2 AND r."ReleasedAt" IS NULL AND w."Status" NOT IN ('COMPLETED','CANCELLED')`,[id,user.id])).rows[0];
  if(active)return {workOrder:wo,accessMode:"READ_ONLY"};
 }
 throw new ApiError(403,"This Work Order is not assigned to you as the responsible lead.","FORBIDDEN");
}
