import { executionAuthority } from "../services/work-execution-authority.js";
import { assertAdministrativeStartClearance } from "../services/administrative-internal-readiness.js";
import { getHybridPlan,saveHybridPlan,resetExternalDispatch } from "../services/automation-hybrid-dispatch.js";
import { screenUploads, bindImageChecks, previewImage, approvedDetectorSettings } from "../services/automation-image-authenticity.js";
import { hitSharedBucket } from "../security/rate-limit.js";
import { reviewRequested, reviewNotes } from "../services/image-quality.js";
import { createHash } from "node:crypto";
import { Router } from "express";
import { dispatchPreview } from "../services/automation-dispatch-preview.js";
import { assignWorkOrder } from "../services/work-order-assignment.js";
import { currentExternalDispatch, externalDispatchSchemaReady, recordExternalDelivery, externalCoordinatorOptions, assignExternalCoordinatorManually } from "../services/automation-external-dispatch.js";
import { workOrderAccess, reservationSchemaReady } from "../services/work-order-access.js";
import { config } from "../config.js";
import { query, withTransaction } from "../database.js";
import { ApiError } from "../errors.js";
import { cachedGet } from "../cache/response-cache.js";
import { pageParams, pageResult } from "../utils/pagination.js";
import { requireAuth, requireRoles } from "../middleware/auth.js";
import { imageUpload, requireImageFiles } from "../uploads.js";
import { claimUploads, lockUnusedUploads } from "../direct-uploads.js";
import {
  uploadBuffer,
  destroyAsset,
  reportImageRecord,
} from "../cloudinary.js";
import {
  notifyRole,
  notifyReporterForWorkOrder,
  notifyResponsibleLeadForWorkOrder,
} from "../services/notifications.js";
import { normalizeMaterialItem, parseActualMaterials } from "../utils/materials.js";
const router = Router();
router.use(requireAuth);
const WORK_ROLES = requireRoles(
  "MAINTENANCE_STAFF",
  "MAINTENANCE_SUPERVISOR",
  "WORKER",
  "ADMIN",
);
const ASSIGN_ROLES = requireRoles(
  "MAINTENANCE_STAFF",
  "MAINTENANCE_SUPERVISOR",
  "ADMIN",
);
export async function assertWorkAccess(id,user) {
  return (await workOrderAccess(id,user)).workOrder;
}
async function executionPermissions(db,order,user,{checkStart=false}={}){
 const external=await currentExternalDispatch(db,order.Id);
 const authority=executionAuthority(order,user,external);
 const active=(await db.query('SELECT "IsActive","Role" FROM dbo."Users" WHERE "Id"=$1',[user.id])).rows[0];
 const allowed=authority.allowed&&active?.IsActive===true&&active.Role===user.role;
 const coordinator=external?(await db.query('SELECT "FullName" FROM dbo."Users" WHERE "Id"=$1',[external.CoordinatorUserId])).rows[0]:null;
 let reason=allowed?null:authority.reason??"Active assigned account required.";
 const canOperate=allowed;
 if(!reason&&order.Status!=="ASSIGNED")reason="Only assigned work orders can be started.";
 if(!reason&&checkStart&&(!external||external.InternalLeadUserId)){
  try{await assertAdministrativeStartClearance(db,order.Id,{order});}catch(e){if(e?.code!=="ADMINISTRATIVE_WORK_NOT_READY")throw e;reason=e.message;}
 }
 return {canOperate,canStart:!reason,reason,actorType:authority.actorType,coordinatorName:coordinator?.FullName??null,coordinatorUserId:external?.CoordinatorUserId??null};
}
async function assertExecutionAuthority(db,order,user){
 const p=await executionPermissions(db,order,user);
 if(!p.canOperate)throw new ApiError(403,p.reason??"Only the assigned work operator may record execution.","WORK_EXECUTION_FORBIDDEN");
 return p;
}

// WORKER results depend on who asks (responsible lead), so entries are per user.
router.get("/", WORK_ROLES, cachedGet({ domains: ["work_orders", "reports"], scope: "user" }), async (req, res, next) => {
  try {
    const paging = pageParams(req.query);
    const crewAccess = req.user.role==="WORKER"&&await reservationSchemaReady();
    const crewScope=crewAccess?` OR EXISTS (SELECT 1 FROM dbo."DispatchReservations" rr WHERE rr."WorkOrderId"=wo."Id" AND rr."UserId"=$2 AND rr."ReleasedAt" IS NULL AND wo."Status" NOT IN (\'COMPLETED\',\'CANCELLED\'))`:"";
    const externalScope=req.user.role==="WORKER"&&await externalDispatchSchemaReady({query})?` OR EXISTS (SELECT 1 FROM dbo."ExternalDispatches" ed WHERE ed."WorkOrderId"=wo."Id" AND ed."AssignedAt"=wo."AssignedAt" AND ed."ProcurementOutcomeId"=wo."ProcurementOutcomeId" AND ed."CoordinatorUserId"=$2 AND wo."Status" NOT IN (\'COMPLETED\',\'CANCELLED\'))`:"";
    const r = await query(
      `SELECT wo."Id" AS id,wo."WorkOrderNo" AS "workOrderNo",wo."Status" AS status,wo."AssignedPartyName" AS "assignedPartyName",wo."ResponsibleLeadName" AS "responsibleLeadName",wo."PlannedStartAt" AS "plannedStartAt",wo."Deadline" AS deadline,wo."CompletionAgentStatus" AS "completionAgentStatus",wo."CreatedAt" AS "createdAt",r."ReportNo" AS "reportNo",mr."RequestNo" AS "requestNo" FROM "dbo"."WorkOrders" wo JOIN "dbo"."Reports" r ON r."Id"=wo."ReportId" JOIN "dbo"."MaintenanceRequests" mr ON mr."Id"=wo."MaintenanceRequestId" WHERE ($1::text IS NULL OR wo."Status"=$1) AND ($2::uuid IS NULL OR wo."ResponsibleLeadUserId"=$2${crewScope}${externalScope}) ORDER BY wo."CreatedAt" DESC, wo."Id" DESC LIMIT $3 OFFSET $4`,
      [
        req.query.status || null,
        req.user.role === "WORKER" ? req.user.id : null,
        paging?.limit ?? 200, // legacy (no paging) keeps its 200-row cap
        paging?.offset ?? 0,
      ],
    );
    res.json(paging ? pageResult(r.rows, paging) : { items: r.rows });
  } catch (e) {
    next(e);
  }
});
// Registered before "/:id". Staff cannot use the ADMIN-only user list to pick a lead.
router.get("/assignable-users", ASSIGN_ROLES, cachedGet({ domains: ["users"] }), async (_req, res, next) => {
  try {
    const r = await query(
      `SELECT "Id" AS id,"FullName" AS "fullName","Email" AS email,"Role" AS role,"JobTitle" AS "jobTitle","DepartmentOrTrade" AS "departmentOrTrade","Phone" AS phone FROM "dbo"."Users" WHERE "IsActive"=TRUE AND "Role" IN ('WORKER','MAINTENANCE_STAFF','MAINTENANCE_SUPERVISOR','ADMIN') ORDER BY ("Role"='WORKER') DESC,"FullName"`,
    );
    res.json({ items: r.rows });
  } catch (e) {
    next(e);
  }
});
router.get("/:id/dispatch-preview", ASSIGN_ROLES, async (req,res,next)=>{
  try {
    res.set("Cache-Control","no-store");
    const preview=await withTransaction(req.user.id,async c=>{
      return dispatchPreview(c,req.params.id,{assignmentOnly:true});
    });
    res.json({preview});
  } catch(e){next(e);}
});
router.get("/:id/hybrid-plan",ASSIGN_ROLES,async(req,res,next)=>{try{
 const order=(await query('SELECT "Id","Status","UpdatedAt"::text AS "ExactRevision" FROM dbo."WorkOrders" WHERE "Id"=$1',[req.params.id])).rows[0];
 res.set("Cache-Control","no-store");res.json({order,plan:await getHybridPlan({query},req.params.id)});
}catch(e){next(e);}});
router.put("/:id/hybrid-plan",requireRoles("ADMIN","MAINTENANCE_SUPERVISOR"),async(req,res,next)=>{try{
 res.json({plan:await withTransaction(req.user.id,c=>saveHybridPlan(c,req.user.id,req.params.id,req.body??{}))});
}catch(e){next(e);}});
router.get("/:id/external-coordinator-options",requireRoles("ADMIN","MAINTENANCE_SUPERVISOR"),async(req,res,next)=>{try{
 const {automatic,manual,hybrid}=await withTransaction(req.user.id,c=>externalCoordinatorOptions(c,req.params.id));
 res.set("Cache-Control","no-store");res.json({automatic,manual,hybrid});
}catch(e){next(e);}});
router.post("/:id/external-coordinator",requireRoles("ADMIN","MAINTENANCE_SUPERVISOR"),async(req,res,next)=>{try{
 res.json({workOrder:await withTransaction(req.user.id,c=>assignExternalCoordinatorManually(c,req.params.id,req.user.id,req.body??{}))});
}catch(e){next(e);}});
router.post("/:id/external-reset",requireRoles("ADMIN","MAINTENANCE_SUPERVISOR"),async(req,res,next)=>{try{
 res.json({workOrder:await withTransaction(req.user.id,c=>resetExternalDispatch(c,req.user.id,req.params.id,req.body??{}))});
}catch(e){next(e);}});
router.get("/:id/external-delivery",WORK_ROLES,async(req,res,next)=>{try{
 await workOrderAccess(req.params.id,req.user,{readOnly:true});
 const delivery=await currentExternalDispatch({query},req.params.id);
 res.set("Cache-Control","no-store");res.json({delivery,canRecord:!!delivery&&(delivery.CoordinatorUserId===req.user.id||["ADMIN","MAINTENANCE_SUPERVISOR"].includes(req.user.role))});
}catch(e){next(e);}});
router.put("/:id/external-delivery",WORK_ROLES,async(req,res,next)=>{try{
 const delivery=await withTransaction(req.user.id,c=>recordExternalDelivery(c,{id:req.params.id,user:req.user,step:req.body?.step,reference:req.body?.reference}));
 res.json({delivery});
}catch(e){next(e);}});
router.get("/:id", WORK_ROLES, async (req, res, next) => {
  try {
    const {workOrder:wo,accessMode}=await workOrderAccess(req.params.id,req.user,{readOnly:true});
    const [assignments, people, materials, images, updates] = await Promise.all([
      query(
        `SELECT * FROM "dbo"."WorkOrderAssignments" WHERE "WorkOrderId"=$1 ORDER BY "AssignedAt" DESC`,
        [wo.Id],
      ),
      query(
        `SELECT * FROM "dbo"."WorkOrderPeople" WHERE "WorkOrderId"=$1 ORDER BY "IsLead" DESC,"CreatedAt"`,
        [wo.Id],
      ),
      query(
        `SELECT * FROM "dbo"."WorkOrderMaterials" WHERE "WorkOrderId"=$1 ORDER BY "Stage","CreatedAt"`,
        [wo.Id],
      ),
      query(
        `SELECT * FROM "dbo"."WorkOrderImages" WHERE "WorkOrderId"=$1 ORDER BY "CreatedAt"`,
        [wo.Id],
      ),
      query(
        `SELECT * FROM "dbo"."WorkOrderUpdates" WHERE "WorkOrderId"=$1 ORDER BY "CreatedAt" DESC`,
        [wo.Id],
      ),
    ]);
    res.json({
      workOrder: wo,
      accessMode,
      executionPermissions:await executionPermissions({query},wo,req.user,{checkStart:true}),
      assignments: assignments.rows,
      people: people.rows,
      materials: materials.rows,
      images: images.rows,
      updates: updates.rows,
    });
  } catch (e) {
    next(e);
  }
});

router.post("/:id/assign", ASSIGN_ROLES, async (req, res, next) => {
  try {
    const workOrder = await withTransaction(req.user.id, client => assignWorkOrder(client,{id:req.params.id,body:req.body,actorId:req.user.id}));
    res.json({workOrder});
  } catch(error){next(error);}
});

router.post("/:id/start", WORK_ROLES, async (req, res, next) => {
  try {
    await assertWorkAccess(req.params.id, req.user);
    const r = await withTransaction(req.user.id, async (c) => {
      await c.query("SELECT pg_advisory_xact_lock(83731006)");
      const {workOrder:order}=await workOrderAccess(req.params.id,req.user,{db:c});
      const permission=await assertExecutionAuthority(c,order,req.user);
      const external=await currentExternalDispatch(c,req.params.id);
      if(!external||external.InternalLeadUserId)await assertAdministrativeStartClearance(c,req.params.id);
      const reference=typeof req.body?.startReference==="string"?req.body.startReference.trim():"";
      if(permission.actorType==="EXTERNAL_COORDINATOR"&&(!reference||reference.length>500||req.body?.confirmSafeStart!==true))throw new ApiError(400,"Confirm actual contractor commencement, approved scope and qualified safety authorization with a reference (1–500 characters).","EXTERNAL_START_REFERENCE_REQUIRED");
      if(external)await c.query("SELECT set_config('app.external_start_work_order',$1,true),set_config('app.external_start_reference',$2,true)",[order.Id,reference]);
      const result = await c.query(
        `UPDATE "dbo"."WorkOrders" SET "Status"='IN_PROGRESS',"StartedBy"=COALESCE("StartedBy",$2),"StartedAt"=COALESCE("StartedAt",NOW()),"UpdatedAt"=NOW() WHERE "Id"=$1 AND "Status"='ASSIGNED' RETURNING *`,
        [req.params.id, req.user.id],
      );
      const started = result.rows[0];
      if (started) {
        if(permission.actorType==="EXTERNAL_COORDINATOR"){
          await c.query(`INSERT INTO dbo."AuditLogs" ("ActorUserId","ActorType","Action","EntityType","EntityId","Metadata") VALUES ($1,'USER','EXTERNAL_WORK_START_RECORDED','WORK_ORDER',$2,$3::jsonb)`,[req.user.id,started.Id,JSON.stringify({provider:started.AssignedPartyName,externalLead:started.ResponsibleLeadName,coordinatorUserId:req.user.id,startReference:reference,confirmedSafeStart:true,recordedAt:started.StartedAt})]);
          await c.query(`INSERT INTO dbo."WorkOrderUpdates" ("WorkOrderId","UpdateType","StatusSnapshot","Message","CreatedBy") VALUES ($1,'STATUS','IN_PROGRESS',$2,$3)`,[started.Id,"Contractor start recorded by assigned coordinator. Reference: "+reference,req.user.id]);
        }
        await notifyReporterForWorkOrder(c, started.Id, {
          type: "WORK_STARTED",
          title: "Maintenance work started",
          message: `Maintenance work for ${started.WorkOrderNo} has started.`,
          deduplicationKey: `report:${started.ReportId}:work-started:${started.Id}`,
          createdAt: started.StartedAt,
          payload: { status: "IN_PROGRESS" },
        });
      }
      return result;
    });
    if (!r.rows[0])
      throw new ApiError(
        409,
        "Only ASSIGNED Work Orders can be started.",
        "INVALID_WORK_ORDER_STATE",
      );
    res.json({ workOrder: r.rows[0] });
  } catch (e) {
    next(e);
  }
});
router.post("/:id/status", WORK_ROLES, async (req, res, next) => {
  try {
    await assertWorkAccess(req.params.id, req.user);
    const target = String(req.body?.status || "").toUpperCase();
    const allowed = new Set(["IN_PROGRESS", "PENDING_PARTS", "ON_HOLD"]);
    if (!allowed.has(target))
      throw new ApiError(
        400,
        "status must be IN_PROGRESS, PENDING_PARTS, or ON_HOLD.",
        "INVALID_STATUS",
      );
    const message =
      String(req.body?.message || "").trim() || `Status changed to ${target}.`;
    const row = await withTransaction(req.user.id, async (c) => {
      const current = await c.query(
        `SELECT * FROM "dbo"."WorkOrders" WHERE "Id"=$1 FOR UPDATE`,
        [req.params.id],
      );
      const wo = current.rows[0];
      if (!wo)
        throw new ApiError(
          404,
          "Work Order was not found.",
          "WORK_ORDER_NOT_FOUND",
        );
      await assertExecutionAuthority(c,wo,req.user);
      const transitions = {
        IN_PROGRESS: new Set(["PENDING_PARTS", "ON_HOLD", "REWORK_REQUIRED"]),
        PENDING_PARTS: new Set(["IN_PROGRESS"]),
        ON_HOLD: new Set(["IN_PROGRESS"]),
        REWORK_REQUIRED: new Set(["IN_PROGRESS"]),
      };
      if (!transitions[wo.Status]?.has(target))
        throw new ApiError(
          409,
          `Cannot change Work Order from ${wo.Status} to ${target}.`,
          "INVALID_WORK_ORDER_STATE",
        );
      await c.query(
        `UPDATE "dbo"."WorkOrders" SET "Status"=$2,"UpdatedAt"=NOW() WHERE "Id"=$1`,
        [wo.Id, target],
      );
      await c.query(
        `INSERT INTO "dbo"."WorkOrderUpdates" ("WorkOrderId","UpdateType","StatusSnapshot","Message","ProgressPercent","CreatedBy") VALUES ($1,'STATUS',$2,$3,$4,$5)`,
        [
          wo.Id,
          target,
          message,
          req.body?.progressPercent ?? null,
          req.user.id,
        ],
      );
      return { ...wo, Status: target };
    });
    res.json({ workOrder: row });
  } catch (e) {
    next(e);
  }
});
router.post("/:id/updates", WORK_ROLES, async (req, res, next) => {
  try {
    await assertWorkAccess(req.params.id, req.user);
    const message = String(req.body?.message || "").trim();
    if (!message)
      throw new ApiError(400, "message is required.", "VALIDATION_ERROR");
    const type = String(req.body?.updateType || "PROGRESS").toUpperCase();
    if (
      ![
        "NOTE",
        "PROGRESS",
        "STATUS",
        "PARTS",
        "HOLD",
        "COMPLETION",
        "OTHER",
      ].includes(type)
    )
      throw new ApiError(400, "updateType is invalid.", "VALIDATION_ERROR");
    const r = await withTransaction(req.user.id, (c) =>
      c.query(
        `INSERT INTO "dbo"."WorkOrderUpdates" ("WorkOrderId","UpdateType","StatusSnapshot","Message","ProgressPercent","CreatedBy") SELECT "Id",$2,"Status",$3,$4,$5 FROM "dbo"."WorkOrders" WHERE "Id"=$1 RETURNING *`,
        [
          req.params.id,
          type,
          message,
          req.body?.progressPercent ?? null,
          req.user.id,
        ],
      ),
    );
    res.status(201).json({ update: r.rows[0] });
  } catch (e) {
    next(e);
  }
});
router.post("/:id/people", WORK_ROLES, async (req, res, next) => {
  try {
    await assertWorkAccess(req.params.id, req.user);
    const name = String(req.body?.fullName || "").trim();
    if (!name)
      throw new ApiError(400, "fullName is required.", "VALIDATION_ERROR");
    const r = await withTransaction(req.user.id, async (c) => {
      await c.query("SELECT pg_advisory_xact_lock(83731006)");
      return c.query(
        `INSERT INTO "dbo"."WorkOrderPeople" ("WorkOrderId","UserId","FullName","RoleOrTrade","Contact","IsLead","Notes") VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *`,
        [
          req.params.id,
          req.body?.userId || null,
          name,
          req.body?.roleOrTrade || null,
          req.body?.contact || null,
          Boolean(req.body?.isLead),
          req.body?.notes || null,
        ],
      );
    });
    res.status(201).json({ person: r.rows[0] });
  } catch (e) {
    next(e);
  }
});
router.post("/:id/materials", WORK_ROLES, async (req, res, next) => {
  try {
    const wo = await assertWorkAccess(req.params.id, req.user);
    const material = normalizeMaterialItem(req.body || {}, "material");
    const stage = String(req.body?.stage || "ACTUAL").toUpperCase();
    if (!["PLANNED", "ACTUAL"].includes(stage))
      throw new ApiError(
        400,
        "stage must be PLANNED or ACTUAL.",
        "VALIDATION_ERROR",
      );
    if (["COMPLETED", "CANCELLED"].includes(wo.Status))
      throw new ApiError(
        409,
        "Materials cannot be changed after the Work Order is closed.",
        "INVALID_WORK_ORDER_STATE",
      );
    if (
      stage === "ACTUAL" &&
      ![
        "IN_PROGRESS",
        "PENDING_PARTS",
        "ON_HOLD",
        "REWORK_REQUIRED",
        "COMPLETION_SUBMITTED",
      ].includes(wo.Status)
    )
      throw new ApiError(
        409,
        "ACTUAL materials can only be recorded during or after execution begins.",
        "INVALID_WORK_ORDER_STATE",
      );
    const r = await withTransaction(req.user.id, (c) =>
      c.query(
        `INSERT INTO "dbo"."WorkOrderMaterials" ("WorkOrderId","Stage","MaterialId","MaterialName","Unit","Quantity","Notes","RecordedBy") VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`,
        [
          req.params.id,
          stage,
          material.materialId,
          material.materialName,
          material.unit,
          material.quantity,
          material.notes,
          req.user.id,
        ],
      ),
    );
    res.status(201).json({ material: r.rows[0] });
  } catch (e) {
    next(e);
  }
});
// Same authorization and state as completion. JSON references avoid the platform body limit.
router.post("/:id/completion-screening", WORK_ROLES, async(req,res,next)=>{
 try{
  res.set("Cache-Control","no-store");
  const wo=await assertWorkAccess(req.params.id,req.user);
  await assertExecutionAuthority({query},wo,req.user);
  if(wo.Status!=="IN_PROGRESS")throw new ApiError(409,"Completion screening requires an IN_PROGRESS Work Order.","INVALID_WORK_ORDER_STATE");
  const {publicId,sha256,approvedImageTransfer}=req.body??{};
  if(approvedImageTransfer!==true)throw new ApiError(400,"Explicit third-party image transfer approval is required.","IMAGE_TRANSFER_APPROVAL_REQUIRED");
  if(typeof publicId!=="string"||!publicId.trim()||publicId.length>255||typeof sha256!=="string"||!/^[0-9a-f]{64}$/.test(sha256))throw new ApiError(400,"Valid upload reference and SHA-256 digest required.","VALIDATION_ERROR");
  approvedDetectorSettings();
  // Shared limits across API instances; fail closed if the counter cannot be recorded.
  for(const [key,max] of [["completion-screening:user:"+req.user.id,20],["completion-screening:global",120]]){
   const bucket=await hitSharedBucket(key,600);
   if(bucket.count>max){const e=new ApiError(429,"Too many screening requests. Retry later.","RATE_LIMITED");e.retryAfter=Math.max(1,Math.ceil(bucket.resetIn));throw e;}
  }
  const [resource]=await claimUploads(req.user,"completion-image",[publicId],{max:1});
  const controller=new AbortController(),cancel=()=>{if(!res.writableEnded)controller.abort();};
  res.once("close",cancel);
  try{
   const result=await previewImage(resource,sha256,{signal:controller.signal});
   if(!controller.signal.aborted)res.json({screening:result,advisoryOnly:true});
  }finally{res.removeListener("close",cancel);}
 }catch(e){next(e);}
});
router.post(
  "/:id/completion",
  WORK_ROLES,
  imageUpload.array("images"),
  async (req, res, next) => {
    const uploaded = [];
    try {
      const wo = await assertWorkAccess(req.params.id, req.user);
      if (wo.Status !== "IN_PROGRESS")
        throw new ApiError(
          409,
          "Completion can only be submitted from IN_PROGRESS.",
          "INVALID_WORK_ORDER_STATE",
        );
      // Direct uploads send JSON imagePublicIds; older clients send multipart `images`.
      const imagePublicIds = req.body?.imagePublicIds;
      if (imagePublicIds != null && req.files?.length)
        throw new ApiError(400, "Send either images or imagePublicIds, not both.", "VALIDATION_ERROR");
      const files = imagePublicIds == null ? requireImageFiles(req.files, { min: 1 }) : [];
      const repairNotes = String(req.body?.repairNotes || "").trim();
      if (!repairNotes)
        throw new ApiError(400, "repairNotes is required.", "VALIDATION_ERROR");
      let reviewOnly;try{reviewOnly=reviewRequested(req.body?.evidenceReviewRequested);}catch{throw new ApiError(400,"evidenceReviewRequested must be a boolean.","VALIDATION_ERROR");}
      const actualMaterials = parseActualMaterials(req.body?.actualMaterials);
      const images = imagePublicIds != null
        ? await claimUploads(req.user, "completion-image", imagePublicIds)
        : uploaded; // `uploaded` holds only this request's own uploads (deleted on failure)
      for (const file of files)
        uploaded.push(
          await uploadBuffer(file.buffer, {
            folder: config.cloudinaryWorkOrderFolder,
            resourceType: "image",
          }),
        );
      const screening=await screenUploads(req.user,"completion-image",images,{declaredDigests:imagePublicIds==null?files.map(f=>createHash("sha256").update(f.buffer).digest("hex")):req.body?.imageDigests??null,reviewOnly});
      const row = await withTransaction(req.user.id, async (c) => {
        await c.query("SELECT pg_advisory_xact_lock(83731006)");
        const current=(await c.query('SELECT * FROM "dbo"."WorkOrders" WHERE "Id"=$1 FOR UPDATE',[wo.Id])).rows[0];
        const {workOrder:currentOrder}=await workOrderAccess(wo.Id,req.user,{db:c});
        await assertExecutionAuthority(c,currentOrder,req.user);
        if(current?.Status!=="IN_PROGRESS")throw new ApiError(409,"Completion can only be submitted from IN_PROGRESS.","INVALID_WORK_ORDER_STATE");
        if (imagePublicIds != null) await lockUnusedUploads(c, images.map((i) => i.public_id));
        if(!reviewOnly)await bindImageChecks(c,req.user,"completion-image",wo.Id,images,screening);
        for (const result of images) {
          const img = reportImageRecord(result, false);
          await c.query(
            `INSERT INTO "dbo"."WorkOrderImages" ("WorkOrderId","ImageType","CloudinaryAssetId","PublicId","SecureUrl","Version","Format","Width","Height","Bytes","ResourceType","CreatedBy") VALUES ($1,'COMPLETION',$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
            [
              wo.Id,
              img.cloudinaryAssetId,
              img.publicId,
              img.secureUrl,
              img.version,
              img.format,
              img.width,
              img.height,
              img.bytes,
              img.resourceType,
              req.user.id,
            ],
          );
        }
        const insertedMaterials = [];
        for (const material of actualMaterials) {
          const inserted = await c.query(
            `INSERT INTO "dbo"."WorkOrderMaterials"
             ("WorkOrderId","Stage","MaterialId","MaterialName","Unit","Quantity","Notes","RecordedBy")
             VALUES ($1,'ACTUAL',$2,$3,$4,$5,$6,$7)
             RETURNING *`,
            [
              wo.Id,
              material.materialId,
              material.materialName,
              material.unit,
              material.quantity,
              material.notes,
              req.user.id,
            ],
          );
          insertedMaterials.push(inserted.rows[0]);
        }

        const u = await c.query(
          `UPDATE "dbo"."WorkOrders" SET "Status"='COMPLETION_SUBMITTED',"CompletionSubmittedBy"=$2,"CompletionSubmittedAt"=NOW(),"RepairNotes"=$3,"ActualLaborHours"=$4,"ActualCrewSize"=$5,"ActualDurationDays"=$6,"ActualMaterialsNotes"=$7,"CompletionAgentStatus"='PENDING',"CompletionAgentLastError"=NULL,"CompletionAgentCompletedAt"=NULL,"CompletionAgentClaimedAt"=NULL,"CompletionAgentClaimedBy"=NULL,"CompletionAgentStartedAt"=NULL,"CompletionVisualResult"=NULL,"CompletionAssessmentJson"=NULL,"UpdatedAt"=NOW() WHERE "Id"=$1 RETURNING *`,
          [
            wo.Id,
            req.user.id,
            reviewOnly?reviewNotes(repairNotes):repairNotes,
            req.body?.actualLaborHours ?? null,
            req.body?.actualCrewSize ?? null,
            req.body?.actualDurationDays ?? null,
            req.body?.actualMaterialsNotes || null,
          ],
        );
        const submitted = u.rows[0];
        await notifyRole(c, "MAINTENANCE_SUPERVISOR", {
          type: "WORK_ORDER_COMPLETION_SUBMITTED",
          title: "Completion submitted",
          message: reviewOnly?`${submitted.WorkOrderNo} includes unverified completion evidence. Independent human review is required.`:`${submitted.WorkOrderNo} requires completion review.`,
          entityType: "WORK_ORDER",
          entityId: wo.Id,
          payload: { workOrderNo: submitted.WorkOrderNo, ...(reviewOnly?{evidenceReviewRequested:true}:{}) },
          deduplicationKey: `work-order:${wo.Id}:completion-submitted:${submitted.CompletionSubmittedAt?.toISOString?.() || submitted.CompletionSubmittedAt}`,
        });
        await notifyReporterForWorkOrder(c, wo.Id, {
          type: "COMPLETION_SUBMITTED",
          title: "Completion submitted",
          message: `Completion evidence for ${submitted.WorkOrderNo} was submitted for Maintenance Supervisor review.`,
          deduplicationKey: `report:${submitted.ReportId}:completion-submitted:${submitted.Id}`,
          createdAt: submitted.CompletionSubmittedAt,
          payload: { status: "COMPLETION_SUBMITTED" },
        });
        return { workOrder: submitted, actualMaterials: insertedMaterials };
      });
      // CompletionAgentStatus PENDING: the Agent claims it from the database queue (no direct call).
      res.json({
        workOrder: row.workOrder,
        actualMaterials: row.actualMaterials,
      });
    } catch (e) {
      for (const item of uploaded)
        await destroyAsset(item.public_id, item.resource_type || "image");
      next(e);
    }
  },
);
// Retry a completed/failed visual assessment without changing the work order or its evidence.
router.post("/:id/completion-recheck",requireRoles("ADMIN","MAINTENANCE_SUPERVISOR"),async(req,res,next)=>{try{
 const reason=typeof req.body?.reason==="string"?req.body.reason.trim():"";
 if(reason.length<3||reason.length>500)throw new ApiError(400,"Recheck reason required (3–500 characters).","VALIDATION_ERROR");
 const workOrder=await withTransaction(req.user.id,async c=>{
  await c.query("SELECT pg_advisory_xact_lock(83731006)");
  const w=(await c.query('SELECT * FROM dbo."WorkOrders" WHERE "Id"=$1 FOR UPDATE',[req.params.id])).rows[0];
  if(!w)throw new ApiError(404,"Work Order was not found.","WORK_ORDER_NOT_FOUND");
  if(w.Status!=="COMPLETION_SUBMITTED"||!["COMPLETED","FAILED"].includes(w.CompletionAgentStatus))
   throw new ApiError(409,"Only submitted work with a completed or failed assessment can be rechecked.","INVALID_WORK_ORDER_STATE");
  await c.query(`INSERT INTO dbo."AuditLogs" ("ActorUserId","ActorType","Action","EntityType","EntityId","OldData","Metadata") VALUES ($1,'USER','COMPLETION_ASSESSMENT_RECHECK','WORK_ORDER',$2,$3::jsonb,$4::jsonb)`,
   [req.user.id,w.Id,JSON.stringify({assessment:w.CompletionAssessmentJson,visualResult:w.CompletionVisualResult,attempt:w.CompletionAgentAttemptCount,agentStatus:w.CompletionAgentStatus,promptVersion:w.CompletionAiPromptVersion,lastError:w.CompletionAgentLastError}),JSON.stringify({reason})]);
  return (await c.query(`UPDATE dbo."WorkOrders" SET "CompletionAgentStatus"='PENDING',"CompletionAgentClaimedAt"=NULL,"CompletionAgentClaimedBy"=NULL,"CompletionAgentStartedAt"=NULL,"CompletionAgentCompletedAt"=NULL,"CompletionAgentLastError"=NULL,"CompletionVisualResult"=NULL,"CompletionAssessmentJson"=NULL,"CompletionAiProvider"=NULL,"CompletionAiModelId"=NULL,"CompletionAiPromptVersion"=NULL,"CompletionAiProcessingTimeMs"=NULL,"UpdatedAt"=now() WHERE "Id"=$1 RETURNING *`,[w.Id])).rows[0];
 });
 res.status(202).json({workOrder});
}catch(e){next(e);}});
router.get("/:id/completion-status", WORK_ROLES, async (req, res, next) => {
  try {
    await workOrderAccess(req.params.id,req.user,{readOnly:true});
    // The database is the source of truth: the Agent writes its progress there.
    const r = await query(
      `SELECT "Id" AS "workOrderId","WorkOrderNo" AS "workOrderNo","Status" AS "workOrderStatus","CompletionAgentStatus" AS "completionAgentStatus","CompletionAgentAttemptCount" AS "attemptCount","CompletionAgentStartedAt" AS "startedAt","CompletionAgentCompletedAt" AS "completedAt","CompletionVisualResult" AS "visualResult","CompletionAssessmentJson" AS "assessment","CompletionAgentLastError" AS "lastError" FROM "dbo"."WorkOrders" WHERE "Id"=$1`,
      [req.params.id],
    );
    res.json({ ...r.rows[0], source: "database" });
  } catch (e) {
    next(e);
  }
});
export default router;
