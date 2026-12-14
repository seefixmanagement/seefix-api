import { administrativeInternal } from "./administrative-internal-readiness.js";
import { ApiError } from "../errors.js";
import { notifyReporterForWorkOrder, notifyResponsibleLeadForWorkOrder } from "./notifications.js";

// Shared assignment transaction for human and explicit Automation system actors.
export async function assignWorkOrder(client,{id,body={},actorId,allowReassign=true}) {
  await client.query("SELECT pg_advisory_xact_lock(83731006)");
  const current = await client.query(
    `SELECT *
     FROM "dbo"."WorkOrders"
     WHERE "Id"=$1
     FOR UPDATE`,
    [id],
  );

  const row = current.rows[0];

  if (!row) {
    throw new ApiError(
      404,
      "Work Order was not found.",
      "WORK_ORDER_NOT_FOUND",
    );
  }

  if (!(allowReassign ? ["PENDING_ASSIGNMENT", "ASSIGNED"] : ["PENDING_ASSIGNMENT"]).includes(row.Status)) {
    throw new ApiError(
      409,
      `Work Order cannot be assigned from ${row.Status}.`,
      "INVALID_WORK_ORDER_STATE",
    );
  }

  if(allowReassign&&row.RouteType==="PROCUREMENT"&&["AGENCY","CONTRACTOR","INDIVIDUAL","GROUP"].includes(row.ExecutionType)&&row.ProcurementOutcomeId)throw new ApiError(409,"Use the external coordinator assignment workflow; the approved provider and physical lead are retained.","AUTOMATION_EXTERNAL_OVERRIDE_REQUIRED");

  if(allowReassign&&await administrativeInternal(client,row.MaintenanceReviewId)){
    throw new ApiError(409,"Coordination-only order requires verified dispatch readiness and qualified automatic crew matching before assignment.","ADMINISTRATIVE_DISPATCH_REQUIRED");
  }

  const assignedPartyName = String(
    Object.prototype.hasOwnProperty.call(
      body || {},
      "assignedPartyName",
    )
      ? body.assignedPartyName || ""
      : row.AssignedPartyName || "",
  ).trim();

  const responsibleLeadUserId =
    Object.prototype.hasOwnProperty.call(
      body || {},
      "responsibleLeadUserId",
    )
      ? body.responsibleLeadUserId || null
      : row.ResponsibleLeadUserId || null;

  let responsibleLeadName = String(
    Object.prototype.hasOwnProperty.call(
      body || {},
      "responsibleLeadName",
    )
      ? body.responsibleLeadName || ""
      : row.ResponsibleLeadName || "",
  ).trim() || null;

  const responsibleLeadContact =
    Object.prototype.hasOwnProperty.call(
      body || {},
      "responsibleLeadContact",
    )
      ? body.responsibleLeadContact || null
      : row.ResponsibleLeadContact || null;

  const responsibleLeadEmail =
    Object.prototype.hasOwnProperty.call(
      body || {},
      "responsibleLeadEmail",
    )
      ? body.responsibleLeadEmail || null
      : row.ResponsibleLeadEmail || null;

  if (!assignedPartyName) {
    throw new ApiError(
      400,
      "assignedPartyName is required before dispatch.",
      "VALIDATION_ERROR",
    );
  }

  if (!responsibleLeadUserId && !responsibleLeadName) {
    throw new ApiError(
      400,
      "A responsible lead user or responsibleLeadName is required before dispatch.",
      "VALIDATION_ERROR",
    );
  }

  if (responsibleLeadUserId) {
    const lead = await client.query(
      `SELECT "Id","FullName","Role","IsActive"
       FROM "dbo"."Users"
       WHERE "Id"=$1`,
      [responsibleLeadUserId],
    );

    if (!lead.rows[0]?.IsActive) {
      throw new ApiError(
        400,
        "responsibleLeadUserId must reference an active user.",
        "INVALID_RESPONSIBLE_LEAD",
      );
    }

    if (
      ![
        "WORKER",
        "MAINTENANCE_STAFF",
        "MAINTENANCE_SUPERVISOR",
        "ADMIN",
      ].includes(lead.rows[0].Role)
    ) {
      throw new ApiError(
        400,
        "responsibleLeadUserId must reference a maintenance-capable user.",
        "INVALID_RESPONSIBLE_LEAD",
      );
    }

    if (!responsibleLeadName) {
      responsibleLeadName = lead.rows[0].FullName;
    }
  }

  // The V2 manual path still works before the final Automation schema is installed.
  // An assigned automated crew cannot be silently replaced by the old form.
  if (row.Status === "ASSIGNED" && allowReassign) {
    const externalReady=(await client.query(`SELECT to_regclass('dbo."ExternalDispatches"') IS NOT NULL AS ready`)).rows[0]?.ready;
    if(externalReady&&(await client.query(`SELECT 1 FROM dbo."ExternalDispatches" d JOIN dbo."WorkOrders" w ON w."Id"=d."WorkOrderId" AND w."AssignedAt"=d."AssignedAt" WHERE w."Id"=$1`,[row.Id])).rowCount)throw new ApiError(409,"Automated external assignment requires Procurement outcome correction before reassignment.","AUTOMATION_EXTERNAL_OVERRIDE_REQUIRED");
    const available = (await client.query(`SELECT to_regclass('dbo."DispatchReservations"') IS NOT NULL AS ready`)).rows[0]?.ready;
    if (available) {
      const reservations = (await client.query(`SELECT * FROM dbo."DispatchReservations" WHERE "WorkOrderId"=$1 AND "ReleasedAt" IS NULL ORDER BY "UserId" FOR UPDATE`,[row.Id])).rows;
      if (reservations.length) {
        const reason = typeof body.reason === "string" ? body.reason.trim() : "";
        if (body.overrideAutomation !== true || reason.length < 3 || reason.length > 500)
          throw new ApiError(409,"Explicit automation override and a reason (3–500 characters) are required to replace a reserved crew.","AUTOMATION_OVERRIDE_REQUIRED");
        if (typeof body.expectedAssignedAt !== "string" || !Number.isFinite(Date.parse(body.expectedAssignedAt)) ||
            Date.parse(body.expectedAssignedAt) !== new Date(row.AssignedAt).getTime())
          throw new ApiError(409,"Assignment changed. Refresh before overriding the automated crew.","AUTOMATION_ASSIGNMENT_CHANGED");
        const actor = (await client.query(`SELECT "Role","IsActive" FROM dbo."Users" WHERE "Id"=$1 FOR SHARE`,[actorId])).rows[0];
        if (!actor?.IsActive || !["ADMIN","MAINTENANCE_SUPERVISOR"].includes(actor.Role))
          throw new ApiError(403,"Only a Maintenance Supervisor or Admin can override automated crew reservations.","FORBIDDEN");
        const ids=reservations.map(r=>r.UserId);
        // The complete original crew is retained in the SYSTEM assignment audit
        // and in the override audit. Remove only machine-created active roster rows.
        const removed=(await client.query(`DELETE FROM dbo."WorkOrderPeople" WHERE "WorkOrderId"=$1 AND "UserId"=ANY($2::uuid[]) AND "Notes"='Assigned by SEEFIX automation' RETURNING *`,[row.Id,ids])).rows;
        await client.query(`UPDATE dbo."DispatchReservations" SET "ReleasedAt"=clock_timestamp() WHERE "WorkOrderId"=$1 AND "ReleasedAt" IS NULL`,[row.Id]);
        await client.query(`INSERT INTO dbo."AuditLogs" ("ActorUserId","ActorType","Action","EntityType","EntityId","OldData","NewData","Metadata")
          VALUES ($1,'USER','AUTOMATION_DISPATCH_OVERRIDE','WORK_ORDER',$2,$3::jsonb,$4::jsonb,$5::jsonb)`,[actorId,row.Id,
          JSON.stringify({responsibleLeadUserId:row.ResponsibleLeadUserId,reservations,removedCrew:removed}),
          JSON.stringify({responsibleLeadUserId,assignedPartyName}),
          JSON.stringify({reason,scope:"REPLACE_AUTOMATED_CREW_WITH_MANUAL_ASSIGNMENT"})]);
      }
    }
  }

  const updated = await client.query(
    `UPDATE "dbo"."WorkOrders"
     SET
       "AssignedPartyName"=$2,
       "ResponsibleLeadUserId"=$3,
       "ResponsibleLeadName"=$4,
       "ResponsibleLeadContact"=$5,
       "ResponsibleLeadEmail"=$6,
       "AssignedBy"=$7,
       "AssignedAt"=NOW(),
       "Status"='ASSIGNED',
       "UpdatedAt"=NOW()
     WHERE "Id"=$1
     RETURNING *`,
    [
      row.Id,
      assignedPartyName,
      responsibleLeadUserId,
      responsibleLeadName,
      responsibleLeadContact,
      responsibleLeadEmail,
      actorId,
    ],
  );

  const assigned = updated.rows[0];

  await client.query(
    `INSERT INTO "dbo"."WorkOrderAssignments"
       ("WorkOrderId","AssignedPartyName",
        "ResponsibleLeadUserId","ResponsibleLeadName",
        "ResponsibleLeadContact","ResponsibleLeadEmail",
        "AssignedBy","AssignedAt","Reason")
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
    [
      assigned.Id,
      assigned.AssignedPartyName,
      assigned.ResponsibleLeadUserId,
      assigned.ResponsibleLeadName,
      assigned.ResponsibleLeadContact,
      assigned.ResponsibleLeadEmail,
      actorId,
      assigned.AssignedAt,
      String(
        body?.reason ||
          (row.Status === "ASSIGNED"
            ? "Work Order reassigned."
            : "Initial Work Order assignment."),
      ).trim(),
    ],
  );

  await client.query(
    `UPDATE "dbo"."WorkflowActionItems"
     SET
       "Status"='COMPLETED',
       "CompletedBy"=$2,
       "CompletedAt"=NOW(),
       "UpdatedAt"=NOW()
     WHERE "EntityType"='WORK_ORDER'
       AND "EntityId"=$1
       AND "ActionType"='ASSIGN_WORK_ORDER'
       AND "Status"='OPEN'`,
    [row.Id, actorId],
  );

  await notifyReporterForWorkOrder(client, row.Id, {
    type: "WORK_ORDER_ASSIGNED",
    title: "Maintenance work assigned",
    message:
      `${assigned.WorkOrderNo} was assigned to ${assigned.AssignedPartyName}.`,
    deduplicationKey:
      `report:${assigned.ReportId}:work-order-assigned:${assigned.Id}:${assigned.AssignedAt?.toISOString?.() || assigned.AssignedAt}`,
    createdAt: assigned.AssignedAt,
    payload: { status: "ASSIGNED" },
  });

  if (assigned.ResponsibleLeadUserId) {
    await notifyResponsibleLeadForWorkOrder(
      client,
      assigned.Id,
      {
        type: "WORK_ORDER_ASSIGNED",
        title: "Work Order assigned",
        message:
          `${assigned.WorkOrderNo} was assigned to you. Confirm work readiness before starting.`,
        deduplicationKey:
          `work-order:${assigned.Id}:assigned:${assigned.AssignedAt?.toISOString?.() || assigned.AssignedAt}`,
        createdAt: assigned.AssignedAt,
        payload: { status: "ASSIGNED" },
      },
    );
  }

  return assigned;
}
