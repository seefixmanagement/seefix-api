import { ApiError } from "../errors.js";
import { notifyReporterForWorkOrder, notifyResponsibleLeadForWorkOrder } from "./notifications.js";

// Shared assignment transaction for human and explicit V3 system actors.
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
          `${assigned.WorkOrderNo} was assigned to you and is ready to start.`,
        deduplicationKey:
          `work-order:${assigned.Id}:assigned:${assigned.AssignedAt?.toISOString?.() || assigned.AssignedAt}`,
        createdAt: assigned.AssignedAt,
        payload: { status: "ASSIGNED" },
      },
    );
  }

  return assigned;
}
